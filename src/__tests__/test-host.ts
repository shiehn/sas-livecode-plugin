/**
 * In-memory PluginHost mock for apply/integration tests. Simulates the real
 * host's contracts that matter here: sceneData KV, track create/delete with
 * handles, the writeMidiClip empty-notes guard, and per-call recording so
 * tests can assert exact call ORDER (stamp-early, rollback LIFO, …).
 */

import type { MusicalContext, PluginHost, PluginMidiNote } from '@signalsandsorcery/plugin-sdk';

export interface RecordedCall {
  method: string;
  args: unknown[];
}

export interface MockClip {
  startTime: number;
  endTime: number;
  tempo: number;
  notes: PluginMidiNote[];
}

export interface MockTrack {
  engineId: string;
  dbId: string;
  name: string;
  role: string | null;
  muted: boolean;
  clip: MockClip | null;
  drumKit: string | null;
  presetDescription: string | null | undefined;
  shuffleCount: number;
}

export interface MockHostOptions {
  musicalContext?: Partial<MusicalContext>;
  /** Sample library paths returned by listAudioFiles. */
  libraryFiles?: string[];
  /** Throw on the Nth call (1-based) of a method: {'writeMidiClip': 2}. */
  failOnCall?: Record<string, number>;
}

export const DEFAULT_CONTEXT: MusicalContext = {
  key: 'C',
  mode: 'minor',
  bpm: 120,
  bars: 2,
  genre: 'techno',
  timeSignature: '4/4',
  chordProgression: [
    { symbol: 'Cm7', startQn: 0, endQn: 4 },
    { symbol: 'F7', startQn: 4, endQn: 8 },
  ],
  contractPrompt: null,
};

export const DRUM_LIB_FILES = [
  '/pack/kick/kick-a.wav',
  '/pack/kick/kick-b.wav',
  '/pack/snare/snare-a.wav',
  '/pack/hat-closed/ch-a.wav',
  '/pack/hat-open/oh-a.wav',
  '/pack/clap/clap-a.wav',
];

export interface MockHost {
  host: PluginHost;
  calls: RecordedCall[];
  tracks: Map<string, MockTrack>; // by engineId
  sceneData: Map<string, unknown>; // key → value (single scene)
  /** engineId+dbId pairs in creation order. */
  created: Array<{ engineId: string; dbId: string }>;
  callsOf(method: string): RecordedCall[];
  /** Every live track must have layer meta — the no-orphans invariant. */
  orphanTrackIds(): string[];
}

export function createMockHost(options: MockHostOptions = {}): MockHost {
  const calls: RecordedCall[] = [];
  const tracks = new Map<string, MockTrack>();
  const sceneData = new Map<string, unknown>();
  const created: Array<{ engineId: string; dbId: string }> = [];
  const callCounts = new Map<string, number>();
  let nextId = 1;

  const record = (method: string, args: unknown[]): void => {
    calls.push({ method, args });
    const count = (callCounts.get(method) ?? 0) + 1;
    callCounts.set(method, count);
    const failAt = options.failOnCall?.[method];
    if (failAt !== undefined && count === failAt) {
      throw new Error(`mock failure: ${method} call #${count}`);
    }
  };

  const requireTrack = (engineId: string): MockTrack => {
    const t = tracks.get(engineId);
    if (!t) throw new Error(`no such track ${engineId}`);
    return t;
  };

  const host = {
    getMusicalContext: async (): Promise<MusicalContext> => {
      record('getMusicalContext', []);
      return { ...DEFAULT_CONTEXT, ...options.musicalContext };
    },
    createTrack: async (opts: { name?: string; loadSynth?: boolean }) => {
      record('createTrack', [opts]);
      const engineId = `eng-${nextId}`;
      const dbId = `db-${nextId}`;
      nextId++;
      tracks.set(engineId, {
        engineId,
        dbId,
        name: opts.name ?? `track-${engineId}`,
        role: null,
        muted: false,
        clip: null,
        drumKit: null,
        presetDescription: undefined,
        shuffleCount: 0,
      });
      created.push({ engineId, dbId });
      return { id: engineId, dbId, name: opts.name ?? '' };
    },
    deleteTrack: async (engineId: string): Promise<void> => {
      record('deleteTrack', [engineId]);
      tracks.delete(engineId);
    },
    setTrackName: async (engineId: string, name: string): Promise<void> => {
      record('setTrackName', [engineId, name]);
      requireTrack(engineId).name = name;
    },
    setTrackRole: async (engineId: string, role: string): Promise<void> => {
      record('setTrackRole', [engineId, role]);
      requireTrack(engineId).role = role;
    },
    setTrackMute: async (engineId: string, muted: boolean): Promise<void> => {
      record('setTrackMute', [engineId, muted]);
      requireTrack(engineId).muted = muted;
    },
    writeMidiClip: async (engineId: string, clip: MockClip) => {
      record('writeMidiClip', [engineId, clip]);
      if (!clip.notes || clip.notes.length === 0) {
        throw new Error('Cannot write empty MIDI clip');
      }
      requireTrack(engineId).clip = clip;
      return { notesInserted: clip.notes.length, bars: 0 };
    },
    clearMidi: async (engineId: string): Promise<void> => {
      record('clearMidi', [engineId]);
      requireTrack(engineId).clip = null;
    },
    setTrackDrumKit: async (engineId: string, kit: { samplePath: string }): Promise<void> => {
      record('setTrackDrumKit', [engineId, kit]);
      requireTrack(engineId).drumKit = kit.samplePath;
    },
    shufflePreset: async (
      engineId: string,
      _exclude: readonly string[],
      opts?: { description?: string },
    ) => {
      record('shufflePreset', [engineId, _exclude, opts]);
      const t = requireTrack(engineId);
      t.presetDescription = opts?.description ?? null;
      t.shuffleCount++;
      return { presetName: 'Mock Preset', presetCategory: 'Leads' };
    },
    getSceneData: async (_sceneId: string, key: string) => {
      record('getSceneData', [key]);
      return sceneData.get(key) ?? null;
    },
    setSceneData: async (_sceneId: string, key: string, value: unknown): Promise<void> => {
      record('setSceneData', [key, value]);
      sceneData.set(key, value);
    },
    deleteSceneData: async (_sceneId: string, key: string): Promise<void> => {
      record('deleteSceneData', [key]);
      sceneData.delete(key);
    },
    getAllSceneData: async (): Promise<Record<string, unknown>> => {
      record('getAllSceneData', []);
      return Object.fromEntries(sceneData);
    },
    listAudioFiles: async (): Promise<string[]> => {
      record('listAudioFiles', []);
      return options.libraryFiles ?? DRUM_LIB_FILES;
    },
    readTextFile: async (): Promise<string | null> => null,
  } as unknown as PluginHost;

  return {
    host,
    calls,
    tracks,
    sceneData,
    created,
    callsOf: (method) => calls.filter((c) => c.method === method),
    orphanTrackIds: () =>
      [...tracks.values()]
        .filter((t) => !sceneData.has(`track:${t.dbId}:livecodeLayer`))
        .map((t) => t.engineId),
  };
}
