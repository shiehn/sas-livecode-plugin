/**
 * Layer metadata — the durable binding between doc layers and engine tracks.
 *
 * Every livecode-owned track carries `track:<dbId>:livecodeLayer` scene-data,
 * stamped IMMEDIATELY after creation (create-late/stamp-early): a track with
 * no meta is by definition an orphan, and the panel surfaces any such track
 * as a visible "unlinked" row rather than hiding it.
 *
 * A synth layer is one track. A drum layer (`s("bd sd hh")`) is a GROUP of
 * voice tracks sharing the layer name; voiceIndex 0 is the anchor and its
 * meta carries `kitAssignments` — the layer's remembered voiceKey→sample
 * choices, so removing and re-adding a name in the pattern brings back the
 * same sound.
 */

import type { PluginHost } from '@signalsandsorcery/plugin-sdk';

export const LAYER_META_SUFFIX = 'livecodeLayer';
export const DOC_KEY = 'livecode:doc';

export interface LayerMeta {
  /** Layer name — the identity. */
  name: string;
  kind: 'synth' | 'drum-voice';
  /** codeHash of the last applied state (or COMMENTED_HASH sentinel). */
  appliedHash: string;
  /** Last applied .sound() directive (synth layers). */
  appliedSoundDesc: string | null;
  /** drum-voice: stable voice key within the layer ('bd', 'bd:2'). */
  voiceKey?: string;
  /** drum-voice: assigned sample path. */
  samplePath?: string;
  /** drum-voice: order within the group; 0 = anchor. */
  voiceIndex?: number;
  /** ANCHOR ONLY: remembered voiceKey → samplePath choices for the layer. */
  kitAssignments?: Record<string, string>;
  /** Last applied statement body — powers the detached row's "Restore line". */
  appliedCode?: string;
}

export interface BoundTrack {
  dbId: string;
  engineId: string;
  meta: LayerMeta;
}

/** One layer's live binding: a synth track or an ordered drum-voice group. */
export interface LayerBinding {
  name: string;
  kind: 'synth' | 'drums';
  appliedHash: string;
  /** Ordered members (synth: exactly one; drums: voiceIndex order). */
  members: BoundTrack[];
}

/** Tracks owned by the panel that carry NO layer meta — orphan candidates. */
export interface UnboundTrack {
  dbId: string;
  engineId: string;
}

export function metaKey(dbId: string): string {
  return `track:${dbId}:${LAYER_META_SUFFIX}`;
}

export async function writeMeta(
  host: PluginHost,
  sceneId: string,
  dbId: string,
  meta: LayerMeta,
): Promise<void> {
  await host.setSceneData(sceneId, metaKey(dbId), meta);
}

export async function deleteMeta(host: PluginHost, sceneId: string, dbId: string): Promise<void> {
  await host.deleteSceneData(sceneId, metaKey(dbId));
}

function isLayerMeta(value: unknown): value is LayerMeta {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.name === 'string' && (v.kind === 'synth' || v.kind === 'drum-voice');
}

export interface LoadedBindings {
  bindings: LayerBinding[];
  /** Panel-owned tracks with no meta — surfaced, never hidden. */
  unbound: UnboundTrack[];
}

/**
 * Read every member's meta in ONE getAllSceneData call and group into layer
 * bindings. `tracks` is the panel's owned track list (dbId + engineId).
 */
export async function loadLayerBindings(
  host: PluginHost,
  sceneId: string,
  tracks: ReadonlyArray<{ dbId: string; engineId: string }>,
): Promise<LoadedBindings> {
  const all = await host.getAllSceneData(sceneId);
  const byName = new Map<string, BoundTrack[]>();
  const unbound: UnboundTrack[] = [];

  for (const t of tracks) {
    const raw = all[metaKey(t.dbId)];
    if (!isLayerMeta(raw)) {
      unbound.push({ dbId: t.dbId, engineId: t.engineId });
      continue;
    }
    const list = byName.get(raw.name) ?? [];
    list.push({ dbId: t.dbId, engineId: t.engineId, meta: raw });
    byName.set(raw.name, list);
  }

  const bindings: LayerBinding[] = [];
  for (const [name, members] of byName) {
    members.sort((a, b) => (a.meta.voiceIndex ?? 0) - (b.meta.voiceIndex ?? 0));
    const kind = members[0].meta.kind === 'drum-voice' ? 'drums' : 'synth';
    bindings.push({
      name,
      kind,
      appliedHash: members[0].meta.appliedHash,
      members,
    });
  }
  return { bindings, unbound };
}

/** The anchor member (voiceIndex 0 / the single synth track). */
export function anchorOf(binding: LayerBinding): BoundTrack {
  return binding.members[0];
}
