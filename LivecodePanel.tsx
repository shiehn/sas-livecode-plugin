/**
 * LivecodePanel — the "Code" accordion panel.
 *
 * One CodeMirror document per scene (slots.beforeRows) whose named layer
 * statements bind to engine tracks (panel-core rows). Apply (⌘⏎) runs the
 * deterministic applyDoc pipeline; drum layers render as voice groups; the
 * whole panel gates on Surge XT + the drum library (PrereqGate).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  GeneratorPanelAdapter,
  GenerationServices,
  GeneratorTrackState,
  GroupRenderContext,
  PanelGroupExtension,
  PluginHost,
  PluginTrackHandle,
  PluginUIProps,
  ResolvedTrackGroup,
  SDKTrackRowProps,
  TrackCreatedContext,
} from '@signalsandsorcery/plugin-sdk';
import {
  ConfirmDialog,
  GeneratorPanelShell,
  createSurgeSoundAdapter,
  parseLLMNoteResponse,
  useGeneratorPanelCore,
  useTransportPlaying,
} from '@signalsandsorcery/plugin-sdk';

import { applyDoc } from './src/apply';
import type { ApplySummary } from './src/apply';
import { appendStatement, lintDoc, parseDoc, removeStatementLines } from './src/doc-model';
import type { LayerError } from './src/doc-model';
import { createKitResolver } from './src/kit-resolver';
import type { KitResolver } from './src/kit-resolver';
import { resolveAliasToRole } from './src/kit-map';
import {
  DOC_KEY,
  LAYER_META_SUFFIX,
  deleteMeta,
  loadLayerBindings,
  metaKey,
  writeMeta,
} from './src/livecode-meta';
import type { LayerMeta, LoadedBindings } from './src/livecode-meta';
import { CodeEditor } from './src/editor/CodeEditor';
import { ContractStrip } from './src/editor/ContractStrip';
import { CheatSheet } from './src/editor/CheatSheet';
import { PrereqGate, prereqsSatisfied, usePrereqs } from './src/prereq/PrereqGate';

export const LIVECODE_ACCENT_COLOR = '#A3E635';

const MAX_TRACKS = 16;
/** Deterministic pipeline — progress pacing only. */
const ESTIMATED_GENERATION_MS = 1200;

const STARTER_DOC = [
  '// CODE — each named line becomes a track. ⌘⏎ applies. 1 cycle = 1 bar.',
  '// d() picks chord degrees from the contract: 0=root 1=3rd 2=5th 3=7th',
  'kick:  s("bd*4")',
  'hats:  s("hh*8") .gain(0.7)',
  'bass:  d("0 ~ 0 <3 5>") .oct(2) .sound("deep rubbery sub bass")',
  'keys:  d("[0,1,2] ~ ~ [0,1,2]") .sound("dusty electric piano")',
  '',
].join('\n');

// ============================================================================
// Bridge — panel state reachable from the (referentially stable) adapter
// ============================================================================

interface PanelBridge {
  apply(only?: ReadonlySet<string>): Promise<ApplySummary>;
  nameForDbId(dbId: string): string | null;
  metaForDbId(dbId: string): LayerMeta | null;
  registerNewTrack(handle: PluginTrackHandle, ctx: TrackCreatedContext): Promise<void>;
  updateVoiceSample(dbId: string, samplePath: string): Promise<void>;
  deleteLayerTrack(track: GeneratorTrackState): Promise<void>;
  removeLayerFromDoc(name: string): void;
}

const isDrumVoiceMeta = (val: unknown): LayerMeta | null => {
  if (typeof val !== 'object' || val === null) return null;
  const v = val as LayerMeta;
  return v.kind === 'drum-voice' && typeof v.name === 'string' ? v : null;
};

// ============================================================================
// Adapter
// ============================================================================

function createLivecodeAdapter(
  host: PluginHost,
  resolver: KitResolver,
  bridgeRef: React.MutableRefObject<PanelBridge | null>,
): GeneratorPanelAdapter {
  const surgeSound = createSurgeSoundAdapter(host);

  const shuffleDrumVoice = async (
    track: GeneratorTrackState,
    meta: LayerMeta,
  ): Promise<{ appliedName: string }> => {
    const shortName = (meta.voiceKey ?? 'bd').split(':')[0];
    const discovered = await resolver.getDiscoveredRoles();
    const role = resolveAliasToRole(shortName, discovered);
    if (!role) throw new Error(`no samples available for "${shortName}"`);
    const exclude = new Set(meta.samplePath ? [meta.samplePath] : []);
    const pick = await resolver.pick(role, { excludePaths: exclude, query: shortName });
    if (!pick) throw new Error('no presets available');
    await host.setTrackDrumKit(track.handle.id, { samplePath: pick });
    await bridgeRef.current?.updateVoiceSample(track.handle.dbId, pick);
    const base = pick.split('/').pop() ?? pick;
    return { appliedName: base.replace(/\.wav$/i, '') };
  };

  return {
    identity: {
      familyKey: 'livecode',
      familyLabel: 'Code',
      trackNamePrefix: 'pattern',
      logTag: 'LivecodePanel',
      accentColor: LIVECODE_ACCENT_COLOR,
      transitionAccentColor: '#4D7C0F',
      placeholderAccentColor: '#D9F99D',
      maxTracks: MAX_TRACKS,
      estimatedGenerationMs: ESTIMATED_GENERATION_MS,
      addTrackLabel: 'Add Layer',
    },
    features: {
      instrumentPicker: true,
      bulkComposePlaceholders: false,
      exportMidi: true,
      transitionDesigner: false,
      importTracks: false,
    },
    createTrackOptions: () => ({ loadSynth: true, synthName: 'Surge XT' }),
    applyPortedTrackSound: async (handle: PluginTrackHandle) => {
      try {
        await host.shufflePreset(handle.id);
      } catch {
        /* non-fatal */
      }
    },
    // Add Layer: bind the newborn to a fresh doc line so code stays the truth.
    onTrackCreated: async (handle, ctx) => {
      await bridgeRef.current?.registerNewTrack(handle, ctx);
    },
    // No LLM in v1 — deterministic evaluation; sane stub for core machinery.
    buildSystemPrompt: () => 'livecode: deterministic pattern evaluation (no LLM)',
    parseNotesResponse: parseLLMNoteResponse,
    sound: surgeSound,
    shuffle: {
      shuffle: async (track, excludeNames) => {
        const meta = bridgeRef.current?.metaForDbId(track.handle.dbId) ?? null;
        if (meta?.kind === 'drum-voice') return shuffleDrumVoice(track, meta);
        const result = await host.shufflePreset(track.handle.id, excludeNames, {
          description: meta?.appliedSoundDesc ?? undefined,
        });
        return { appliedName: result.presetName };
      },
      isExhaustedError: (err) =>
        /no presets available/i.test(err instanceof Error ? err.message : String(err)),
    },
    generation: {
      // Per-row ⚡ re-applies THAT layer from the doc; the panel's Apply
      // button runs the whole doc through the same bridge.
      generate: async (track: GeneratorTrackState, _services: GenerationServices) => {
        const bridge = bridgeRef.current;
        if (!bridge) throw new Error('panel not ready');
        const name = bridge.nameForDbId(track.handle.dbId);
        const summary = await bridge.apply(name ? new Set([name]) : undefined);
        const layerError = summary.errors.find((e) => (name ? e.name === name : true));
        if (layerError) throw new Error(layerError.message);
      },
    },
    mapTrackRowProps: (track, props): SDKTrackRowProps => {
      const bridge = bridgeRef.current;
      const meta = bridge?.metaForDbId(track.handle.dbId) ?? null;
      return {
        ...props,
        contentSlot: (
          <LayerChip
            name={meta?.name ?? null}
            meta={meta}
            trackName={track.handle.name}
          />
        ),
        onPromptChange: undefined,
        onDelete: () => void bridge?.deleteLayerTrack(track),
        ...(meta?.kind === 'drum-voice' ? { currentInstrumentPluginId: null } : {}),
      };
    },
    groupExtensions: [voiceGroupExtension(bridgeRef)],
  };
}

// ============================================================================
// Row chip + drum voice group
// ============================================================================

function LayerChip(props: {
  name: string | null;
  meta: LayerMeta | null;
  trackName: string;
}): React.ReactElement {
  const label = props.name ?? props.trackName;
  return (
    <div className="flex min-w-0 items-center gap-1 text-[11px]" data-testid="livecode-layer-chip">
      <span className="truncate font-mono text-sas-text">{label}</span>
      {props.meta === null && (
        <span className="shrink-0 rounded-sm border border-amber-500/50 px-1 text-[9px] text-amber-400">
          unlinked
        </span>
      )}
    </div>
  );
}

function voiceGroupExtension(
  bridgeRef: React.MutableRefObject<PanelBridge | null>,
): PanelGroupExtension<LayerMeta> {
  return {
    metaKey: LAYER_META_SUFFIX,
    asMeta: isDrumVoiceMeta,
    groupIdOf: (meta) => meta.name,
    sortMembers: (a, b) => (a.meta.voiceIndex ?? 0) - (b.meta.voiceIndex ?? 0),
    isComplete: (group) => group.members.length > 0,
    renderGroup: (group, ctx) => (
      <VoiceGroupRow key={group.groupId} group={group} ctx={ctx} bridgeRef={bridgeRef} />
    ),
  };
}

function VoiceGroupRow(props: {
  group: ResolvedTrackGroup<LayerMeta, GeneratorTrackState>;
  ctx: GroupRenderContext;
  bridgeRef: React.MutableRefObject<PanelBridge | null>;
}): React.ReactElement {
  const { group, ctx, bridgeRef } = props;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const name = group.members[0]?.meta.name ?? group.groupId;
  const engineIds = group.members.map((m) => m.track.handle.id);
  const anyMuted = group.members.some(
    (m) => (m.track.runtimeState as { muted?: boolean }).muted === true,
  );
  const anySoloed = group.members.some(
    (m) => (m.track.runtimeState as { soloed?: boolean }).soloed === true,
  );

  return (
    <div
      className="rounded-sm border"
      style={{ borderColor: 'rgba(163,230,53,0.35)' }}
      data-testid={`livecode-voice-group-${name}`}
    >
      <div className="flex items-center justify-between px-2 py-1 text-[11px]">
        <span className="font-mono text-sas-text">
          {name} <span className="text-sas-muted">· {group.members.length} voices</span>
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => ctx.setGroupMute(engineIds, !anyMuted)}
            title="Mute group"
            className={`px-1.5 py-0.5 text-[10px] rounded-sm border transition-colors ${
              anyMuted
                ? 'border-red-500/60 text-red-400'
                : 'border-sas-border text-sas-muted hover:border-red-500/60'
            }`}
          >
            M
          </button>
          <button
            onClick={() => ctx.setGroupSolo(engineIds, !anySoloed)}
            title="Solo group"
            className={`px-1.5 py-0.5 text-[10px] rounded-sm border transition-colors ${
              anySoloed
                ? 'border-yellow-500/60 text-yellow-400'
                : 'border-sas-border text-sas-muted hover:border-yellow-500/60'
            }`}
          >
            S
          </button>
          <button
            onClick={() => setConfirmDelete(true)}
            title="Delete drum layer"
            className="px-1.5 py-0.5 text-[10px] rounded-sm border border-sas-border text-sas-muted hover:border-red-500/60 hover:text-red-400 transition-colors"
          >
            ✕
          </button>
        </div>
      </div>
      <div className="space-y-1 p-1">
        {group.members.map((m) =>
          ctx.renderDefaultTrackRow(m.track, {
            contentSlot: (
              <div className="flex min-w-0 items-center gap-1 text-[11px]">
                <span className="font-mono text-sas-text">{m.meta.voiceKey}</span>
                <span className="truncate text-[10px] text-sas-muted">
                  {(m.meta.samplePath ?? '').split('/').pop()?.replace(/\.wav$/i, '')}
                </span>
              </div>
            ),
            onPromptChange: undefined,
            onGenerate: undefined,
            onCopy: undefined,
            onDelete: undefined,
            currentInstrumentPluginId: null,
          }),
        )}
      </div>
      {confirmDelete && (
        <ConfirmDialog
          open={confirmDelete}
          title={`Delete layer "${name}"?`}
          message={`Removes all ${group.members.length} voice tracks AND the "${name}:" line from the code.`}
          confirmLabel="Delete"
          onConfirm={() => {
            setConfirmDelete(false);
            void ctx
              .deleteGroup(
                group.members.map((m) => ({ engineId: m.track.handle.id, dbId: m.dbId })),
                [LAYER_META_SUFFIX, 'prompt', 'soundHistory', 'role'],
              )
              .then(() => bridgeRef.current?.removeLayerFromDoc(name));
          }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}

// ============================================================================
// Panel
// ============================================================================

export function LivecodePanel(props: PluginUIProps): React.ReactElement {
  const { host, activeSceneId } = props;
  const prereq = usePrereqs(host);
  const playing = useTransportPlaying(host);

  const resolver = useMemo(
    () =>
      createKitResolver(host, async () => {
        const distributed = await host.getSamplePackRoot('sas-drum-pack').catch(() => null);
        const userRoots = (await host.getUserSampleRoots?.('drums')?.catch(() => [])) ?? [];
        return [distributed, ...userRoots].filter(
          (r): r is string => typeof r === 'string' && r.length > 0,
        );
      }),
    [host],
  );

  const [docText, setDocTextState] = useState('');
  const [appliedDoc, setAppliedDoc] = useState('');
  const [docLoaded, setDocLoaded] = useState(false);
  const [lintErrors, setLintErrors] = useState<LayerError[]>([]);
  const [bindings, setBindings] = useState<LoadedBindings | null>(null);
  const [drumNames, setDrumNames] = useState<string[]>([]);
  const [isApplying, setIsApplying] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState(false);

  const docRef = useRef(docText);
  const sceneRef = useRef<string | null>(activeSceneId);
  const bindingsRef = useRef<LoadedBindings | null>(null);
  const applyLatch = useRef(false);
  sceneRef.current = activeSceneId;
  bindingsRef.current = bindings;

  const setDocText = useCallback((next: string): void => {
    docRef.current = next;
    setDocTextState(next);
  }, []);

  // ── Adapter + core ─────────────────────────────────────────────────────────
  const bridgeRef = useRef<PanelBridge | null>(null);
  const adapter = useMemo(
    () => createLivecodeAdapter(host, resolver, bridgeRef),
    [host, resolver],
  );
  const core = useGeneratorPanelCore({ ui: props, adapter });
  const coreRef = useRef(core);
  coreRef.current = core;

  // ── Doc load / persist ─────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setDocLoaded(false);
    if (!activeSceneId) {
      setDocText('');
      setAppliedDoc('');
      return undefined;
    }
    void Promise.all([
      host.getSceneData<string>(activeSceneId, DOC_KEY),
      host.getSceneData<string>(activeSceneId, 'livecode:appliedDoc'),
    ])
      .then(([saved, applied]) => {
        if (cancelled) return;
        setDocText(typeof saved === 'string' ? saved : STARTER_DOC);
        setAppliedDoc(typeof applied === 'string' ? applied : '');
        setDocLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setDocText(STARTER_DOC);
          setAppliedDoc('');
          setDocLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [host, activeSceneId, setDocText]);

  useEffect(() => {
    if (!docLoaded || !activeSceneId) return undefined;
    const timer = setTimeout(() => {
      void host.setSceneData(activeSceneId, DOC_KEY, docText).catch(() => {});
    }, 500);
    return () => clearTimeout(timer);
  }, [host, activeSceneId, docText, docLoaded]);

  // ── Lint (display-only, debounced) ─────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => setLintErrors(lintDoc(docText)), 150);
    return () => clearTimeout(timer);
  }, [docText]);

  // ── Bindings (layer ↔ track) ───────────────────────────────────────────────
  const refreshBindings = useCallback(async (): Promise<void> => {
    const sceneId = sceneRef.current;
    if (!sceneId) {
      setBindings(null);
      return;
    }
    try {
      const handles = await host.getPluginTracks();
      const loaded = await loadLayerBindings(
        host,
        sceneId,
        handles.map((h) => ({ dbId: h.dbId, engineId: h.id })),
      );
      setBindings(loaded);
    } catch {
      /* keep previous */
    }
  }, [host]);

  useEffect(() => {
    void refreshBindings();
  }, [refreshBindings, activeSceneId, core.tracks.length]);

  // ── Drum-name autocomplete vocabulary ──────────────────────────────────────
  useEffect(() => {
    resolver.reset();
    void resolver
      .getDiscoveredRoles()
      .then(setDrumNames)
      .catch(() => {});
  }, [resolver, prereq.packStatus, prereq.userPackCount]);

  // ── Apply ──────────────────────────────────────────────────────────────────
  const apply = useCallback(
    async (only?: ReadonlySet<string>): Promise<ApplySummary> => {
      const sceneId = sceneRef.current;
      const empty: ApplySummary = {
        applied: [], skipped: [], silenced: [], detached: [], renamed: [],
        errors: [], warnings: [], newDocText: null, unbound: [],
        createdTrackIds: [], deletedTrackIds: [],
      };
      if (!sceneId || applyLatch.current) return empty;
      applyLatch.current = true;
      setIsApplying(true);
      setStatusNote(null);
      try {
        const handles = await host.getPluginTracks();
        const summary = await applyDoc({
          host,
          sceneId,
          docText: docRef.current,
          tracks: handles.map((h) => ({ dbId: h.dbId, engineId: h.id })),
          resolver,
          maxTracks: MAX_TRACKS,
          onlyLayers: only,
        });
        const finalDoc = summary.newDocText ?? docRef.current;
        if (summary.newDocText) setDocText(summary.newDocText);
        if (!only) {
          setAppliedDoc(finalDoc);
          void host.setSceneData(sceneId, 'livecode:appliedDoc', finalDoc).catch(() => {});
        }
        if (summary.errors.length > 0) {
          const first = summary.errors[0];
          host.showToast(
            'warning',
            `${summary.errors.length} layer error${summary.errors.length === 1 ? '' : 's'}`,
            `${first.name ? `${first.name}: ` : ''}${first.message}`,
          );
        } else if (summary.applied.length > 0) {
          host.showToast(
            'success',
            `Applied ${summary.applied.length} layer${summary.applied.length === 1 ? '' : 's'}`,
            summary.warnings[0],
          );
        }
        setStatusNote(buildStatusNote(summary));
        await coreRef.current.loadTracks(true);
        await refreshBindings();
        return summary;
      } finally {
        applyLatch.current = false;
        setIsApplying(false);
      }
    },
    [host, resolver, refreshBindings, setDocText],
  );

  // ── Bridge (adapter ↔ panel state) ─────────────────────────────────────────
  bridgeRef.current = {
    apply,
    nameForDbId: (dbId) => {
      const b = bindingsRef.current;
      if (!b) return null;
      for (const binding of b.bindings) {
        if (binding.members.some((m) => m.dbId === dbId)) return binding.name;
      }
      return null;
    },
    metaForDbId: (dbId) => {
      const b = bindingsRef.current;
      if (!b) return null;
      for (const binding of b.bindings) {
        const member = binding.members.find((m) => m.dbId === dbId);
        if (member) return member.meta;
      }
      return null;
    },
    registerNewTrack: async (handle, ctx) => {
      // Assign the next free pN name, bind the track, and append its line.
      const used = new Set<string>();
      for (const stmt of parseDoc(docRef.current).statements) {
        if (stmt.name) used.add(stmt.name);
      }
      for (const binding of bindingsRef.current?.bindings ?? []) used.add(binding.name);
      let n = 1;
      while (used.has(`p${n}`)) n++;
      const name = `p${n}`;
      const meta: LayerMeta = {
        name,
        kind: 'synth',
        appliedHash: 'unapplied',
        appliedSoundDesc: null,
      };
      await writeMeta(host, ctx.activeSceneId, handle.dbId, meta);
      const nextDoc = appendStatement(docRef.current, `${name}: d("0 2 4 2")`);
      setDocText(nextDoc);
      void host.setSceneData(ctx.activeSceneId, DOC_KEY, nextDoc).catch(() => {});
      await refreshBindings();
    },
    updateVoiceSample: async (dbId, samplePath) => {
      const sceneId = sceneRef.current;
      const b = bindingsRef.current;
      if (!sceneId || !b) return;
      for (const binding of b.bindings) {
        const member = binding.members.find((m) => m.dbId === dbId);
        if (!member || member.meta.kind !== 'drum-voice') continue;
        await writeMeta(host, sceneId, dbId, { ...member.meta, samplePath });
        const anchor = binding.members[0];
        if (anchor && member.meta.voiceKey) {
          await writeMeta(host, sceneId, anchor.dbId, {
            ...anchor.meta,
            ...(anchor.dbId === dbId ? { samplePath } : {}),
            kitAssignments: {
              ...(anchor.meta.kitAssignments ?? {}),
              [member.meta.voiceKey]: samplePath,
            },
          });
        }
        break;
      }
      await refreshBindings();
    },
    deleteLayerTrack: async (track) => {
      const sceneId = sceneRef.current;
      const dbId = track.handle.dbId;
      const name = bridgeRef.current?.nameForDbId(dbId) ?? null;
      await host.deleteTrack(track.handle.id).catch(() => {});
      if (sceneId) {
        await deleteMeta(host, sceneId, dbId).catch(() => {});
        await host.deleteSceneData(sceneId, `track:${dbId}:prompt`).catch(() => {});
      }
      if (name) bridgeRef.current?.removeLayerFromDoc(name);
      await coreRef.current.loadTracks(true);
      await refreshBindings();
    },
    removeLayerFromDoc: (name) => {
      const doc = parseDoc(docRef.current);
      const stmt = doc.statements.find((s) => s.name === name);
      if (!stmt) return;
      const nextDoc = removeStatementLines(docRef.current, stmt);
      setDocText(nextDoc);
      const sceneId = sceneRef.current;
      if (sceneId) void host.setSceneData(sceneId, DOC_KEY, nextDoc).catch(() => {});
    },
  };

  // ── Derived doc state ──────────────────────────────────────────────────────
  const docNames = useMemo(() => {
    const names = new Set<string>();
    for (const stmt of parseDoc(docText).statements) {
      if (stmt.name) names.add(stmt.name);
    }
    return names;
  }, [docText]);

  const detached = useMemo(
    () => (bindings?.bindings ?? []).filter((b) => !docNames.has(b.name)),
    [bindings, docNames],
  );

  const dirty = docLoaded && docText.trim() !== appliedDoc.trim();

  const insertTemplate = useCallback(
    (line: string): void => {
      setDocText(appendStatement(docRef.current, line));
    },
    [setDocText],
  );

  const restoreLayer = useCallback(
    (name: string): void => {
      const binding = bindings?.bindings.find((b) => b.name === name);
      const code = binding?.members[0]?.meta.appliedCode ?? 'd("0 2 4 2")';
      setDocText(appendStatement(docRef.current, `${name}: ${code}`));
    },
    [bindings, setDocText],
  );

  const cleanupDetached = useCallback(async (): Promise<void> => {
    const sceneId = sceneRef.current;
    if (!sceneId) return;
    for (const binding of detached) {
      for (const member of binding.members) {
        await host.deleteTrack(member.engineId).catch(() => {});
        await deleteMeta(host, sceneId, member.dbId).catch(() => {});
        await host.deleteSceneData(sceneId, `track:${member.dbId}:prompt`).catch(() => {});
      }
    }
    await coreRef.current.loadTracks(true);
    await refreshBindings();
  }, [host, detached, refreshBindings]);

  const handlePlayToggle = useCallback((): void => {
    if (playing) {
      void host.deckStop('loop-a').catch(() => {});
    } else {
      void host
        .deckPlay('loop-a')
        .then((result) => {
          if (!result.success && result.error) host.showToast('warning', 'Play failed', result.error);
        })
        .catch(() => {});
    }
  }, [host, playing]);

  // ── Render ─────────────────────────────────────────────────────────────────
  const gateNeeded =
    prereq.surge !== null && prereq.packStatus !== 'checking' && !prereqsSatisfied(prereq);
  if (gateNeeded) {
    return <PrereqGate host={host} state={prereq} />;
  }

  const contractStamp = JSON.stringify([
    props.sceneContext?.key,
    props.sceneContext?.chords,
    props.sceneContext?.bars,
    props.sceneContext?.bpm,
  ]);

  const beforeRows = (
    <div className="mb-2" data-testid="livecode-composer">
      <ContractStrip
        host={host}
        activeSceneId={activeSceneId}
        contractStamp={contractStamp}
        onOpenContract={props.onOpenContract}
      />
      <CodeEditor
        value={docText}
        onChange={setDocText}
        onApply={() => void apply()}
        errors={lintErrors}
        drumNames={drumNames}
        disabled={isApplying || !activeSceneId}
      />
      <div className="mt-1 flex items-center justify-between text-[10px]">
        <span
          className={
            lintErrors.length > 0 ? 'text-red-400' : dirty ? 'text-amber-400' : 'text-sas-muted'
          }
          data-testid="livecode-status"
        >
          {lintErrors.length > 0
            ? `✕ line ${lintErrors[0].line + 1}: ${lintErrors[0].message}`
            : dirty
              ? '● edited — ⌘⏎ to apply'
              : (statusNote ?? 'ok')}
        </span>
        <div className="flex items-center gap-1">
          {detached.length > 0 && (
            <button
              onClick={() => setConfirmCleanup(true)}
              className="rounded-sm border border-sas-border px-1.5 py-0.5 text-sas-muted hover:border-red-500/60 hover:text-red-400 transition-colors"
              data-testid="livecode-cleanup-detached"
            >
              Clean up {detached.length} detached
            </button>
          )}
          <button
            onClick={handlePlayToggle}
            className="rounded-sm border border-sas-border px-1.5 py-0.5 text-sas-muted hover:border-sas-accent hover:text-sas-accent transition-colors"
            data-testid="livecode-play-toggle"
          >
            {playing ? '■ Stop' : '▶ Play'}
          </button>
          <button
            onClick={() => void apply()}
            disabled={isApplying || !activeSceneId}
            className={`rounded-sm border px-2 py-0.5 transition-colors ${
              dirty
                ? 'border-amber-400 text-amber-400 animate-pulse'
                : 'border-sas-border text-sas-muted hover:border-sas-accent hover:text-sas-accent'
            } disabled:opacity-50`}
            data-testid="livecode-apply"
          >
            {isApplying ? 'Applying…' : 'Apply ⌘⏎'}
          </button>
        </div>
      </div>
      {detached.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-sas-muted">
          {detached.map((b) => (
            <span
              key={b.name}
              className="flex items-center gap-1 rounded-sm border border-sas-border px-1 py-0.5"
            >
              <span className="font-mono">{b.name}</span>
              <span className="opacity-70">not in code</span>
              <button
                onClick={() => restoreLayer(b.name)}
                className="underline underline-offset-2 hover:text-sas-accent transition-colors"
                data-testid={`livecode-restore-${b.name}`}
              >
                restore
              </button>
            </span>
          ))}
        </div>
      )}
      {confirmCleanup && (
        <ConfirmDialog
          open={confirmCleanup}
          title="Clean up detached layers?"
          message={`Deletes ${detached.length} layer${detached.length === 1 ? '' : 's'} (${detached
            .map((b) => b.name)
            .join(', ')}) and their tracks. Sounds and FX go with them.`}
          confirmLabel="Delete all"
          onConfirm={() => {
            setConfirmCleanup(false);
            void cleanupDetached();
          }}
          onCancel={() => setConfirmCleanup(false)}
        />
      )}
    </div>
  );

  return (
    <GeneratorPanelShell
      core={core}
      slots={{
        beforeRows,
        afterRows: <CheatSheet onInsert={insertTemplate} />,
      }}
    />
  );
}

function buildStatusNote(summary: ApplySummary): string {
  const parts: string[] = [];
  if (summary.applied.length > 0) parts.push(`applied ${summary.applied.length}`);
  if (summary.skipped.length > 0) parts.push(`${summary.skipped.length} unchanged`);
  if (summary.silenced.length > 0) parts.push(`${summary.silenced.length} silenced`);
  if (summary.renamed.length > 0)
    parts.push(...summary.renamed.map((r) => `${r.from}→${r.to}`));
  if (summary.warnings.length > 0) parts.push(summary.warnings[0]);
  return parts.length > 0 ? `ok · ${parts.join(' · ')}` : 'ok';
}

export default LivecodePanel;
