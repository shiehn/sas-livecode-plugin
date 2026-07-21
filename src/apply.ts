/**
 * Apply orchestration — the ONE path from doc text to engine state.
 *
 * Orphan-track safeguards (load-bearing — see README):
 * - Nothing is mutated for a layer until its statement parsed AND its events
 *   resolved; parse/resolve errors leave the layer's last-applied MIDI intact.
 * - Tracks are created LATE and their layer meta is stamped IMMEDIATELY after
 *   creation — an unstamped track can only exist inside the create call
 *   itself, and a layer failure rolls its creations back LIFO.
 * - Layer failures are contained: one broken layer never blocks siblings.
 * - Stale drum voices (names dropped from a pattern) are deleted at the END
 *   of a successful layer apply, never before, so a mid-layer failure cannot
 *   half-dismantle a group.
 * - Deleting a LINE never deletes a track (detach); track deletion happens
 *   only through the row's explicit delete.
 *
 * The caller (panel) serializes applies — one at a time.
 */

import type { MusicalContext, PluginHost, PluginMidiNote } from '@signalsandsorcery/plugin-sdk';
import { COMMENTED_HASH, parseDoc, planApply, rewriteAutoNames } from './doc-model';
import type { LayerError } from './doc-model';
import type { PatternProgram } from './pattern/types';
import { evaluateProgram } from './pattern/evaluate';
import { groupSampleEvents, inferSynthRole, resolveEvents } from './resolve';
import type { ResolveContext, ResolvedNote } from './resolve';
import { buildKitVoices } from './kit-map';
import type { KitResolver } from './kit-resolver';
import {
  anchorOf,
  deleteMeta,
  loadLayerBindings,
  writeMeta,
} from './livecode-meta';
import type { BoundTrack, LayerBinding, LayerMeta, UnboundTrack } from './livecode-meta';

export interface ApplyCallbacks {
  onLayerStart?(name: string): void;
  onLayerDone?(name: string, error?: string): void;
}

export interface ApplyInput {
  host: PluginHost;
  sceneId: string;
  docText: string;
  /** The panel's owned tracks (dbId + engine id). */
  tracks: ReadonlyArray<{ dbId: string; engineId: string }>;
  resolver: KitResolver;
  maxTracks: number;
  /** Restrict to these layer names (per-row Generate); undefined = whole doc. */
  onlyLayers?: ReadonlySet<string>;
  callbacks?: ApplyCallbacks;
}

export interface ApplySummary {
  applied: string[];
  skipped: string[];
  silenced: string[];
  detached: string[];
  renamed: Array<{ from: string; to: string }>;
  errors: LayerError[];
  warnings: string[];
  /** Doc rewritten with auto-names; null = unchanged. */
  newDocText: string | null;
  /** Panel-owned tracks with no layer meta — surfaced as unlinked rows. */
  unbound: UnboundTrack[];
  createdTrackIds: string[];
  deletedTrackIds: string[];
}

/** Contract identity — a change re-renders every layer. BPM is EXCLUDED
 *  (notes are stored in beats; the engine retimes). */
export function contractFingerprint(mc: MusicalContext): string {
  const chords = mc.chordProgression
    .map((c) => `${c.symbol}@${c.startQn}-${c.endQn}`)
    .join(',');
  return `${mc.key}|${mc.mode}|${mc.bars}|${chords}`;
}

export async function applyDoc(input: ApplyInput): Promise<ApplySummary> {
  const { host, sceneId, docText, tracks, resolver, maxTracks, onlyLayers, callbacks } = input;

  const mc = await host.getMusicalContext();
  const warnings: string[] = [];
  const bars = Number.isInteger(mc.bars) && mc.bars > 0 ? mc.bars : 4;
  if (bars !== mc.bars) warnings.push(`scene bars unavailable — assuming ${bars}`);
  const bpm = mc.bpm > 0 ? mc.bpm : 120;
  if (bpm !== mc.bpm) warnings.push('scene BPM unavailable — assuming 120');

  const doc = parseDoc(docText);
  const { bindings, unbound } = await loadLayerBindings(host, sceneId, tracks);
  const byName = new Map(bindings.map((b) => [b.name, b]));

  const plan = planApply({
    doc,
    existing: bindings.map((b) => ({
      dbId: anchorOf(b).dbId,
      name: b.name,
      appliedHash: b.appliedHash,
    })),
    contractFingerprint: contractFingerprint(mc),
    maxLayers: maxTracks,
  });

  const summary: ApplySummary = {
    applied: [],
    skipped: [],
    silenced: [],
    detached: [],
    renamed: [],
    errors: [...plan.errors, ...plan.issues.map((i) => ({ name: null, ...i }))],
    warnings,
    newDocText: plan.autoNames.length > 0 ? rewriteAutoNames(docText, plan.autoNames) : null,
    unbound,
    createdTrackIds: [],
    deletedTrackIds: [],
  };

  const resolveCtx: ResolveContext = {
    key: mc.key,
    mode: mc.mode,
    bars,
    chordTiming: mc.chordProgression,
  };

  const trackTotal = (): number =>
    tracks.length + summary.createdTrackIds.length - summary.deletedTrackIds.length;

  const actions = onlyLayers
    ? plan.actions.filter((a) => onlyLayers.has(a.kind === 'rename' ? a.to : a.name))
    : plan.actions;

  for (const action of actions) {
    const layerName = action.kind === 'rename' ? action.to : action.name;
    switch (action.kind) {
      case 'skip':
        summary.skipped.push(action.name);
        continue;
      case 'silence-skip':
        continue;
      case 'detach':
        summary.detached.push(action.name);
        continue;
      default:
        break;
    }

    callbacks?.onLayerStart?.(layerName);
    const createdThisLayer: Array<{ dbId: string; engineId: string }> = [];
    try {
      switch (action.kind) {
        case 'silence': {
          const binding = byName.get(action.name);
          if (binding) {
            for (const m of binding.members) {
              await host.clearMidi(m.engineId);
              await writeMeta(host, sceneId, m.dbId, { ...m.meta, appliedHash: COMMENTED_HASH });
            }
          }
          summary.silenced.push(action.name);
          break;
        }
        case 'rename': {
          const binding = byName.get(action.from);
          if (binding) {
            for (const m of binding.members) {
              await writeMeta(host, sceneId, m.dbId, { ...m.meta, name: action.to });
            }
            await host.setTrackName(anchorOf(binding).engineId, action.to).catch(() => {});
            byName.delete(action.from);
            byName.set(action.to, { ...binding, name: action.to });
          }
          summary.renamed.push({ from: action.from, to: action.to });
          break;
        }
        case 'create':
        case 'update': {
          const binding = byName.get(action.name) ?? null;
          if (action.program.source === 's') {
            await applyDrumLayer({
              host,
              sceneId,
              resolver,
              name: action.name,
              program: action.program,
              hash: action.hash,
              code: action.stmt.code,
              binding,
              bars,
              bpm,
              resolveCtx,
              maxTracks,
              trackTotal,
              summary,
              createdThisLayer,
            });
          } else {
            await applySynthLayer({
              host,
              sceneId,
              name: action.name,
              program: action.program,
              hash: action.hash,
              code: action.stmt.code,
              binding,
              bars,
              bpm,
              resolveCtx,
              maxTracks,
              trackTotal,
              summary,
              createdThisLayer,
            });
          }
          summary.applied.push(action.name);
          break;
        }
      }
      callbacks?.onLayerDone?.(layerName);
    } catch (err) {
      // LIFO rollback of anything this layer created — no unstamped/partial
      // tracks survive a failed layer.
      for (const created of [...createdThisLayer].reverse()) {
        await host.deleteTrack(created.engineId).catch(() => {});
        await deleteMeta(host, sceneId, created.dbId).catch(() => {});
        summary.createdTrackIds = summary.createdTrackIds.filter((id) => id !== created.engineId);
      }
      const message = err instanceof Error ? err.message : String(err);
      const stmt = action.kind === 'create' || action.kind === 'update' || action.kind === 'rename'
        ? action.stmt
        : undefined;
      summary.errors.push({
        name: layerName,
        message,
        line: stmt?.line ?? 0,
        col: stmt?.exprCol ?? 0,
      });
      callbacks?.onLayerDone?.(layerName, message);
    }
  }

  return summary;
}

// ============================================================================
// Layer executors
// ============================================================================

interface LayerExecBase {
  host: PluginHost;
  sceneId: string;
  name: string;
  program: PatternProgram;
  hash: string;
  /** The statement body text — persisted for the detached-row Restore. */
  code: string;
  binding: LayerBinding | null;
  bars: number;
  bpm: number;
  resolveCtx: ResolveContext;
  maxTracks: number;
  trackTotal: () => number;
  summary: ApplySummary;
  createdThisLayer: Array<{ dbId: string; engineId: string }>;
}

function toClip(
  notes: ResolvedNote[],
  bars: number,
  bpm: number,
): { startTime: number; endTime: number; tempo: number; notes: PluginMidiNote[] } {
  return {
    startTime: 0,
    endTime: (bars * 4 * 60) / bpm,
    tempo: bpm,
    notes: notes.map((n) => ({
      pitch: n.pitch,
      startBeat: n.startBeat,
      durationBeats: n.durationBeats,
      velocity: n.velocity,
    })),
  };
}

async function writeLayerMidi(
  host: PluginHost,
  engineId: string,
  notes: ResolvedNote[],
  bars: number,
  bpm: number,
): Promise<void> {
  if (notes.length === 0) {
    await host.clearMidi(engineId);
  } else {
    await host.writeMidiClip(engineId, toClip(notes, bars, bpm));
  }
}

async function applySynthLayer(exec: LayerExecBase): Promise<void> {
  const { host, sceneId, name, program, hash, binding, bars, bpm, resolveCtx } = exec;

  // Everything that can fail from CODE fails here — before any mutation.
  const events = evaluateProgram(program, bars);
  const { notes, warnings } = resolveEvents(program, events, resolveCtx);
  exec.summary.warnings.push(...warnings.map((w) => `${name}: ${w}`));

  let member: BoundTrack;
  let isNew = false;
  if (binding && binding.members.length > 0) {
    member = anchorOf(binding);
  } else {
    if (exec.trackTotal() + 1 > exec.maxTracks) {
      throw new Error(`track cap reached (${exec.maxTracks}) — "${name}" not created`);
    }
    const handle = await host.createTrack({ name, loadSynth: true, synthName: 'Surge XT' });
    isNew = true;
    exec.createdThisLayer.push({ dbId: handle.dbId, engineId: handle.id });
    exec.summary.createdTrackIds.push(handle.id);
    member = {
      dbId: handle.dbId,
      engineId: handle.id,
      meta: { name, kind: 'synth', appliedHash: hash, appliedSoundDesc: null },
    };
    // Stamp-early: the track is identifiable from this moment on.
    await writeMeta(host, sceneId, member.dbId, member.meta);
  }

  await writeLayerMidi(host, member.engineId, notes, bars, bpm);
  await host.setTrackRole(member.engineId, inferSynthRole(notes)).catch(() => {});

  // Sound: code proposes, row disposes — fire only on first apply or when
  // the .sound() directive TEXT changed. Non-fatal (a preset hiccup must not
  // fail the layer's MIDI).
  const desc = program.soundDesc;
  if (isNew || desc !== member.meta.appliedSoundDesc) {
    try {
      await host.shufflePreset(member.engineId, [], desc ? { description: desc } : undefined);
    } catch (err) {
      exec.summary.warnings.push(
        `${name}: preset pick failed (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  await writeMeta(host, sceneId, member.dbId, {
    ...member.meta,
    name,
    appliedHash: hash,
    appliedSoundDesc: desc,
    appliedCode: exec.code,
  });
}

interface DrumExec extends LayerExecBase {
  resolver: KitResolver;
}

async function applyDrumLayer(exec: DrumExec): Promise<void> {
  const { host, sceneId, name, program, hash, binding, bars, bpm, resolveCtx, resolver } = exec;

  const events = evaluateProgram(program, bars);
  const groups = groupSampleEvents(events);

  // Prior sample choices: the anchor's remembered kit + current member paths.
  const prior = new Map<string, string>();
  if (binding) {
    const anchorAssignments = anchorOf(binding).meta.kitAssignments ?? {};
    for (const [k, v] of Object.entries(anchorAssignments)) prior.set(k, v);
    for (const m of binding.members) {
      if (m.meta.voiceKey && m.meta.samplePath) prior.set(m.meta.voiceKey, m.meta.samplePath);
    }
  }

  const kitPlan = await buildKitVoices(groups, resolver, prior);
  if (kitPlan.errors.length > 0) {
    // Unknown names / missing pack are CODE-or-setup errors — fail the layer
    // before any mutation.
    throw new Error(kitPlan.errors.join('; '));
  }

  const membersByKey = new Map<string, BoundTrack>();
  for (const m of binding?.members ?? []) {
    if (m.meta.voiceKey) membersByKey.set(m.meta.voiceKey, m);
  }

  const kitAssignments: Record<string, string> = {
    ...(binding ? (anchorOf(binding).meta.kitAssignments ?? {}) : {}),
  };
  const liveMembers: BoundTrack[] = [];

  for (let i = 0; i < kitPlan.voices.length; i++) {
    const voice = kitPlan.voices[i];
    const { notes, warnings } = resolveEvents(program, voice.events, resolveCtx);
    exec.summary.warnings.push(...warnings.map((w) => `${name}: ${w}`));

    let member = membersByKey.get(voice.key);
    if (!member) {
      if (exec.trackTotal() + 1 > exec.maxTracks) {
        throw new Error(
          `track cap reached (${exec.maxTracks}) — "${name}" needs a track for "${voice.key}"`,
        );
      }
      const handle = await host.createTrack({ name: `${name}·${voice.key}`, loadSynth: false });
      exec.createdThisLayer.push({ dbId: handle.dbId, engineId: handle.id });
      exec.summary.createdTrackIds.push(handle.id);
      member = {
        dbId: handle.dbId,
        engineId: handle.id,
        meta: {
          name,
          kind: 'drum-voice',
          appliedHash: hash,
          appliedSoundDesc: null,
          voiceKey: voice.key,
          samplePath: voice.samplePath,
          voiceIndex: i,
        },
      };
      // Stamp-early, then load the sample.
      await writeMeta(host, sceneId, member.dbId, member.meta);
      await host.setTrackDrumKit(member.engineId, { samplePath: voice.samplePath });
      await host.setTrackRole(member.engineId, voice.trackRole).catch(() => {});
    } else if (member.meta.samplePath !== voice.samplePath) {
      await host.setTrackDrumKit(member.engineId, { samplePath: voice.samplePath });
    }

    await writeLayerMidi(host, member.engineId, notes, bars, bpm);

    const meta: LayerMeta = {
      ...member.meta,
      name,
      appliedHash: hash,
      voiceKey: voice.key,
      samplePath: voice.samplePath,
      voiceIndex: i,
    };
    delete meta.kitAssignments; // only the final anchor carries it (below)
    await writeMeta(host, sceneId, member.dbId, meta);
    liveMembers.push({ ...member, meta });
    kitAssignments[voice.key] = voice.samplePath;
  }

  // Anchor carries the layer's remembered kit (survives voice removal) and
  // the applied code (Restore affordance).
  const anchor = liveMembers[0];
  await writeMeta(host, sceneId, anchor.dbId, {
    ...anchor.meta,
    kitAssignments,
    appliedCode: exec.code,
  });

  // Stale voices (names dropped from the pattern) are removed LAST, only
  // after the rest of the layer landed — a failure above never dismantles
  // the existing group.
  const liveKeys = new Set(kitPlan.voices.map((v) => v.key));
  for (const m of binding?.members ?? []) {
    if (m.meta.voiceKey && !liveKeys.has(m.meta.voiceKey)) {
      await host.deleteTrack(m.engineId).catch(() => {});
      await deleteMeta(host, sceneId, m.dbId);
      exec.summary.deletedTrackIds.push(m.engineId);
    }
  }
}
