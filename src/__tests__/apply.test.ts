import { applyDoc } from '../apply';
import type { ApplyInput, ApplySummary } from '../apply';
import { createKitResolver } from '../kit-resolver';
import { createMockHost } from './test-host';
import type { MockHost } from './test-host';

const SCENE = 'scene-1';

interface Session {
  mock: MockHost;
  apply(docText: string, overrides?: Partial<ApplyInput>): Promise<ApplySummary>;
}

/** A session that persists tracks/sceneData across successive applies. */
const session = (mockOpts?: Parameters<typeof createMockHost>[0]): Session => {
  const mock = createMockHost(mockOpts);
  const resolver = createKitResolver(mock.host, '/pack', { rng: () => 0 });
  const apply = (docText: string, overrides?: Partial<ApplyInput>): Promise<ApplySummary> =>
    applyDoc({
      host: mock.host,
      sceneId: SCENE,
      docText,
      tracks: [...mock.tracks.values()].map((t) => ({ dbId: t.dbId, engineId: t.engineId })),
      resolver,
      maxTracks: 16,
      ...overrides,
    });
  return { mock, apply };
};

describe('applyDoc — first apply', () => {
  it('creates tracks, writes exact clips, and stamps meta before side effects', async () => {
    const { mock, apply } = session();
    const summary = await apply('kick: s("bd*4")\nbass: d("0 1 0 1") .oct(2) .sound("rubbery sub")');

    expect(summary.errors).toEqual([]);
    expect(summary.applied).toEqual(['kick', 'bass']);
    expect(mock.tracks.size).toBe(2);

    // Clip exactness: 2 bars at 120 BPM → endTime 4s, tempo 120.
    const clips = mock.callsOf('writeMidiClip');
    expect(clips).toHaveLength(2);
    for (const c of clips) {
      const clip = c.args[1] as { startTime: number; endTime: number; tempo: number };
      expect(clip.startTime).toBe(0);
      expect(clip.endTime).toBe(4);
      expect(clip.tempo).toBe(120);
    }

    // Stamp-early: for the drum voice, meta lands BETWEEN createTrack and
    // setTrackDrumKit.
    const order = mock.calls.map((c) => c.method);
    const createIdx = order.indexOf('createTrack');
    const kitIdx = order.indexOf('setTrackDrumKit');
    const metaIdx = mock.calls.findIndex(
      (c) => c.method === 'setSceneData' && String(c.args[0]).endsWith(':livecodeLayer'),
    );
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(metaIdx).toBeGreaterThan(createIdx);
    expect(metaIdx).toBeLessThan(kitIdx);

    // Semantic sound directive reached shufflePreset.
    const bassTrack = [...mock.tracks.values()].find((t) => t.name === 'bass');
    expect(bassTrack?.presetDescription).toBe('rubbery sub');

    // No-orphan invariant.
    expect(mock.orphanTrackIds()).toEqual([]);
  });

  it('drum voices spawn per distinct name with kit + role', async () => {
    const { mock, apply } = session();
    const summary = await apply('drums: s("bd sd hh")');
    expect(summary.errors).toEqual([]);
    expect(mock.tracks.size).toBe(3);
    const kits = [...mock.tracks.values()].map((t) => t.drumKit);
    expect(kits).toEqual([
      '/pack/kick/kick-a.wav',
      '/pack/snare/snare-a.wav',
      '/pack/hat-closed/ch-a.wav',
    ]);
    const roles = [...mock.tracks.values()].map((t) => t.role);
    expect(roles).toEqual(['kicks', 'snares', 'hats']);
  });
});

describe('applyDoc — idempotence and per-layer diffs', () => {
  it('re-applying an unchanged doc touches nothing', async () => {
    const { mock, apply } = session();
    const doc = 'kick: s("bd*4")\nbass: d("0 1")';
    await apply(doc);
    const writesBefore = mock.callsOf('writeMidiClip').length;
    const summary = await apply(doc);
    expect(summary.skipped.sort()).toEqual(['bass', 'kick']);
    expect(summary.applied).toEqual([]);
    expect(mock.callsOf('writeMidiClip')).toHaveLength(writesBefore);
  });

  it('editing one layer rewrites only that layer', async () => {
    const { mock, apply } = session();
    await apply('kick: s("bd*4")\nbass: d("0 1")');
    const writesBefore = mock.callsOf('writeMidiClip').length;
    const summary = await apply('kick: s("bd*4")\nbass: d("0 3")');
    expect(summary.applied).toEqual(['bass']);
    expect(summary.skipped).toEqual(['kick']);
    expect(mock.callsOf('writeMidiClip')).toHaveLength(writesBefore + 1);
  });

  it('an unchanged .sound directive never re-fires the preset', async () => {
    const { mock, apply } = session();
    await apply('bass: d("0 1") .sound("warm sub")');
    await apply('bass: d("0 3") .sound("warm sub")'); // pattern edited, sound unchanged
    const bass = [...mock.tracks.values()][0];
    expect(bass.shuffleCount).toBe(1);
    await apply('bass: d("0 3") .sound("acid bass")'); // directive changed
    expect(bass.shuffleCount).toBe(2);
  });
});

describe('applyDoc — identity transitions', () => {
  it('rename keeps the track, renames it, and rewrites nothing', async () => {
    const { mock, apply } = session();
    await apply('bass: d("0 1")');
    const [track] = [...mock.tracks.values()];
    const writesBefore = mock.callsOf('writeMidiClip').length;

    const summary = await apply('sub: d("0 1")');
    expect(summary.renamed).toEqual([{ from: 'bass', to: 'sub' }]);
    expect(mock.tracks.size).toBe(1);
    expect(track.name).toBe('sub');
    expect(mock.callsOf('writeMidiClip')).toHaveLength(writesBefore);
  });

  it('commenting out silences once, keeps the track, then skips', async () => {
    const { mock, apply } = session();
    await apply('bass: d("0 1")');
    const s1 = await apply('// bass: d("0 1")');
    expect(s1.silenced).toEqual(['bass']);
    expect(mock.tracks.size).toBe(1);
    expect([...mock.tracks.values()][0].clip).toBeNull();
    const clearsBefore = mock.callsOf('clearMidi').length;
    const s2 = await apply('// bass: d("0 1")');
    expect(s2.silenced).toEqual([]);
    expect(mock.callsOf('clearMidi')).toHaveLength(clearsBefore);
  });

  it('deleting a line detaches without touching the track', async () => {
    const { mock, apply } = session();
    await apply('kick: s("bd*4")\nbass: d("0 1")');
    const summary = await apply('kick: s("bd*4")');
    expect(summary.detached).toEqual(['bass']);
    expect(mock.tracks.size).toBe(2); // both alive
    expect(mock.orphanTrackIds()).toEqual([]); // meta intact → still identifiable
  });

  it('removing a drum name deletes that stale voice but remembers its sample', async () => {
    const { mock, apply } = session();
    await apply('drums: s("bd sd hh")');
    expect(mock.tracks.size).toBe(3);

    await apply('drums: s("bd sd")');
    expect(mock.tracks.size).toBe(2);
    const anchorMeta = [...mock.sceneData.entries()].find(
      ([k, v]) =>
        k.endsWith(':livecodeLayer') &&
        (v as { kitAssignments?: Record<string, string> }).kitAssignments,
    );
    expect(
      (anchorMeta?.[1] as { kitAssignments: Record<string, string> }).kitAssignments['hh'],
    ).toBe('/pack/hat-closed/ch-a.wav');

    // Re-adding hh reuses the remembered sample.
    await apply('drums: s("bd sd hh")');
    const hhTrack = [...mock.tracks.values()].find((t) => t.name.includes('hh'));
    expect(hhTrack?.drumKit).toBe('/pack/hat-closed/ch-a.wav');
  });
});

describe('applyDoc — error containment and rollback', () => {
  it('a parse error isolates its layer; siblings apply; last MIDI intact', async () => {
    const { mock, apply } = session();
    await apply('kick: s("bd*4")\nbass: d("0 1")');
    const bass = [...mock.tracks.values()].find((t) => t.name === 'bass');
    const clipBefore = bass?.clip;

    const summary = await apply('kick: s("bd*8")\nbass: d("0 %")');
    expect(summary.applied).toEqual(['kick']);
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0].name).toBe('bass');
    expect(summary.errors[0].line).toBe(1);
    expect(bass?.clip).toBe(clipBefore);
  });

  it('an unknown drum name fails the layer atomically — zero mutations', async () => {
    const { mock, apply } = session();
    const summary = await apply('drums: s("bd vuvuzela")');
    expect(summary.errors[0].message).toMatch(/unknown drum "vuvuzela"/);
    expect(mock.tracks.size).toBe(0);
    expect(mock.callsOf('createTrack')).toHaveLength(0);
  });

  it('a mid-layer host failure rolls back that layer LIFO (no orphans)', async () => {
    const { mock, apply } = session({ failOnCall: { writeMidiClip: 1 } });
    const summary = await apply('bass: d("0 1")\nkick: s("bd*4")');

    // bass failed at its clip write → its created track was deleted again.
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0].name).toBe('bass');
    expect(summary.applied).toEqual(['kick']);
    expect(mock.tracks.size).toBe(1);
    expect([...mock.tracks.values()][0].name).toContain('kick');
    expect(mock.orphanTrackIds()).toEqual([]);
    expect(summary.createdTrackIds).toHaveLength(1); // only kick's survives
  });

  it('enforces the track cap across drum voice expansion', async () => {
    const { mock, apply } = session();
    const summary = await apply('drums: s("bd sd hh oh cp")', { maxTracks: 3 });
    expect(summary.errors[0].message).toMatch(/track cap reached \(3\)/);
    // The failed layer rolled back entirely.
    expect(mock.tracks.size).toBe(0);
    expect(mock.orphanTrackIds()).toEqual([]);
  });
});

describe('applyDoc — misc contracts', () => {
  it('rewrites $: statements with assigned names', async () => {
    const { apply } = session();
    const summary = await apply('$: s("bd*4")\n$: d("0 1")');
    expect(summary.newDocText).toBe('p1: s("bd*4")\np2: d("0 1")');
    expect(summary.applied).toEqual(['p1', 'p2']);
  });

  it('an all-rest pattern clears instead of writing an empty clip', async () => {
    const { mock, apply } = session();
    await apply('bass: d("0 1")');
    const summary = await apply('bass: d("~ ~")');
    expect(summary.errors).toEqual([]);
    expect([...mock.tracks.values()][0].clip).toBeNull();
    expect(mock.callsOf('clearMidi').length).toBeGreaterThan(0);
  });

  it('onlyLayers scopes the apply to one layer', async () => {
    const { mock, apply } = session();
    await apply('kick: s("bd*4")\nbass: d("0 1")');
    const writesBefore = mock.callsOf('writeMidiClip').length;
    const summary = await apply('kick: s("bd*8")\nbass: d("0 3")', {
      onlyLayers: new Set(['bass']),
    });
    expect(summary.applied).toEqual(['bass']);
    expect(mock.callsOf('writeMidiClip')).toHaveLength(writesBefore + 1);
  });

  it('surfaces unbound (meta-less) tracks instead of hiding them', async () => {
    const { mock, apply } = session();
    // Simulate a crash leftover: a track exists with NO meta.
    await mock.host.createTrack({ name: 'mystery' });
    const summary = await apply('kick: s("bd*4")');
    expect(summary.unbound).toHaveLength(1);
    expect(summary.unbound[0].engineId).toBe('eng-1');
  });

  it('a contract change re-renders every layer', async () => {
    const { mock, apply } = session();
    const doc = 'bass: d("0 1")';
    await apply(doc);
    const writesBefore = mock.callsOf('writeMidiClip').length;

    // Same doc, new chords → update, and the new chord shapes the pitches.
    const mock2 = mock; // same session, mutate context via a fresh apply below
    const resolver = createKitResolver(mock2.host, '/pack');
    const summary = await applyDoc({
      host: {
        ...mock2.host,
        getMusicalContext: async () => ({
          key: 'C',
          mode: 'minor',
          bpm: 120,
          bars: 2,
          genre: null,
          timeSignature: '4/4',
          chordProgression: [{ symbol: 'Ab', startQn: 0, endQn: 8 }],
          contractPrompt: null,
        }),
      } as typeof mock2.host,
      sceneId: SCENE,
      docText: doc,
      tracks: [...mock2.tracks.values()].map((t) => ({ dbId: t.dbId, engineId: t.engineId })),
      resolver,
      maxTracks: 16,
    });
    expect(summary.applied).toEqual(['bass']);
    expect(mock2.callsOf('writeMidiClip')).toHaveLength(writesBefore + 1);
  });
});
