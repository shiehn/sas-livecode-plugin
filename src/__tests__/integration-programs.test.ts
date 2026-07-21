/**
 * Integration tests running REAL livecode programs end-to-end:
 * code string → chain-parse → mini-parse → evaluate → resolve → exact notes,
 * and full docs through applyDoc → exact clips per engine track.
 *
 * Expected values are hand-derived from the music theory, not snapshots —
 * if these fail, the LANGUAGE changed meaning.
 */

import { parseProgram } from '../pattern/chain-parser';
import { evaluateProgram } from '../pattern/evaluate';
import { resolveEvents } from '../resolve';
import type { ResolveContext, ResolvedNote } from '../resolve';
import { applyDoc } from '../apply';
import { createKitResolver } from '../kit-resolver';
import { createMockHost } from './test-host';
import type { MockClip } from './test-host';

const render = (code: string, ctx: ResolveContext): ResolvedNote[] => {
  const program = parseProgram(code);
  const events = evaluateProgram(program, ctx.bars);
  return resolveEvents(program, events, ctx).notes;
};

/** [pitch, startBeat, durationBeats, velocity] rows for exact comparison. */
const rows = (notes: ResolvedNote[]): Array<[number, number, number, number]> =>
  notes.map((n) => [n.pitch, round3(n.startBeat), round3(n.durationBeats), n.velocity]);

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** 4-bar C minor: | Cm7 | F7 | Ab | G7 | — the canonical fixture. */
const FOUR_BARS: ResolveContext = {
  key: 'C',
  mode: 'minor',
  bars: 4,
  chordTiming: [
    { symbol: 'Cm7', startQn: 0, endQn: 4 },
    { symbol: 'F7', startQn: 4, endQn: 8 },
    { symbol: 'Ab', startQn: 8, endQn: 12 },
    { symbol: 'G7', startQn: 12, endQn: 16 },
  ],
};

describe('real programs — melodic conformance across the progression', () => {
  it('the starter bassline follows all four chords: d("0 ~ 0 <3 5>") .oct(2)', () => {
    const notes = render('d("0 ~ 0 <3 5>") .oct(2)', FOUR_BARS);
    expect(rows(notes)).toEqual([
      // bar 1 — Cm7, home C2=36: root, root, seventh (alt picks 3)
      [36, 0, 0.9, 100],
      [36, 2, 0.9, 100],
      [46, 3, 0.9, 100],
      // bar 2 — F7 root 41: alt picks 5 → third an octave up
      [41, 4, 0.9, 100],
      [41, 6, 0.9, 100],
      [57, 7, 0.9, 100],
      // bar 3 — Ab folds DOWN to 32: alt picks 3 → octave root 44
      [32, 8, 0.9, 100],
      [32, 10, 0.9, 100],
      [44, 11, 0.9, 100],
      // bar 4 — G7 folds down to 31: alt picks 5 → 47
      [31, 12, 0.9, 100],
      [31, 14, 0.9, 100],
      [47, 15, 0.9, 100],
    ]);
  });

  it('stacked chord stabs stay diatonic: n("[0,2,4] ~ ~ [0,2,4]")', () => {
    const notes = render('n("[0,2,4] ~ ~ [0,2,4]")', { ...FOUR_BARS, bars: 1 });
    expect(rows(notes)).toEqual([
      [60, 0, 0.9, 100],
      [63, 0, 0.9, 100],
      [67, 0, 0.9, 100],
      [60, 3, 0.9, 100],
      [63, 3, 0.9, 100],
      [67, 3, 0.9, 100],
    ]);
  });

  it('euclid under alternation: d("<0 2>(3,8)") re-roots AND re-degrees per bar', () => {
    const notes = render('d("<0 2>(3,8)")', { ...FOUR_BARS, bars: 2 });
    expect(rows(notes)).toEqual([
      // bar 1 — Cm7, degree 0 on x..x..x. slots
      [60, 0, 0.45, 100],
      [60, 1.5, 0.45, 100],
      [60, 3, 0.45, 100],
      // bar 2 — F7, degree 2 (fifth) = 72
      [72, 4, 0.45, 100],
      [72, 5.5, 0.45, 100],
      [72, 7, 0.45, 100],
    ]);
  });

  it('.slow(2) spans two bars per cycle and still follows the harmony', () => {
    const notes = render('d("0 1 2 3") .slow(2)', FOUR_BARS);
    expect(rows(notes)).toEqual([
      [60, 0, 1.8, 100], // Cm7 root
      [63, 2, 1.8, 100], // Cm7 third
      [72, 4, 1.8, 100], // F7 fifth
      [75, 6, 1.8, 100], // F7 seventh
      [56, 8, 1.8, 100], // Ab root (folded down)
      [60, 10, 1.8, 100], // Ab third
      [62, 12, 1.8, 100], // G7 fifth
      [65, 14, 1.8, 100], // G7 seventh
    ]);
  });

  it('triplet subdivision lands on exact sixth-of-bar beats', () => {
    const notes = render('d("0 [0 1 2]")', { ...FOUR_BARS, bars: 1 });
    expect(rows(notes)).toEqual([
      [60, 0, 1.8, 100],
      [60, 2, 0.6, 100],
      [63, 2.667, 0.6, 100],
      [67, 3.333, 0.6, 100],
    ]);
  });

  it('per-beat chord changes re-root notes mid-bar on a 16th-note line', () => {
    const ctx: ResolveContext = {
      key: 'C',
      mode: 'minor',
      bars: 1,
      chordTiming: [
        { symbol: 'Cm', startQn: 0, endQn: 2 },
        { symbol: 'Ab', startQn: 2, endQn: 4 },
      ],
    };
    const notes = render('d("0*8")', ctx);
    expect(notes.map((n) => n.pitch)).toEqual([60, 60, 60, 60, 56, 56, 56, 56]);
    expect(notes.map((n) => round3(n.startBeat))).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
  });

  it('alternation cycles correctly deep into a 16-bar scene', () => {
    const ctx: ResolveContext = {
      key: 'C',
      mode: 'minor',
      bars: 16,
      chordTiming: [{ symbol: 'Cm', startQn: 0, endQn: 64 }],
    };
    const notes = render('n("<0 2 4 7>")', ctx);
    expect(notes).toHaveLength(16);
    // bars 13-16 (cycle 12..15) → degrees 0 2 4 7 again
    expect(notes.slice(12).map((n) => n.pitch)).toEqual([60, 63, 67, 72]);
    expect(notes[15].startBeat).toBe(60);
  });

  it('2-bar and 8-bar scenes tile the same pattern proportionally', () => {
    const two = render('d("0 2")', { ...FOUR_BARS, bars: 2 });
    expect(two.map((n) => round3(n.startBeat))).toEqual([0, 2, 4, 6]);
    const eight = render('d("0 2")', {
      ...FOUR_BARS,
      bars: 8,
      chordTiming: [{ symbol: 'Cm7', startQn: 0, endQn: 32 }],
    });
    expect(eight).toHaveLength(16);
    expect(eight[15].startBeat).toBe(30);
  });

  it('replicate + elongate + fast compose: d("0!2 2@2") .fast(2)', () => {
    const notes = render('d("0!2 2@2") .fast(2)', { ...FOUR_BARS, bars: 1 });
    // one cycle = half a bar: steps 0(1/4w), 0(1/4w), 2(2/4w) → repeated twice
    expect(rows(notes)).toEqual([
      [60, 0, 0.45, 100],
      [60, 0.5, 0.45, 100],
      [67, 1, 0.9, 100],
      [60, 2, 0.45, 100],
      [60, 2.5, 0.45, 100],
      [67, 3, 0.9, 100],
    ]);
  });
});

describe('real docs — full applyDoc sessions write exact clips', () => {
  const FOUR_BAR_CONTEXT = {
    key: 'C',
    mode: 'minor',
    bpm: 130,
    bars: 4,
    genre: 'techno',
    timeSignature: '4/4',
    chordProgression: FOUR_BARS.chordTiming.map((c) => ({ ...c })),
    contractPrompt: null,
  };

  it('the README starter doc materializes four layers with exact MIDI', async () => {
    const mock = createMockHost({ musicalContext: FOUR_BAR_CONTEXT });
    const resolver = createKitResolver(mock.host, '/pack', { rng: () => 0 });
    const doc = [
      'kick:  s("bd*4")',
      'hats:  s("hh*8") .gain(0.7)',
      'bass:  d("0 ~ 0 <3 5>") .oct(2) .sound("rubbery sub")',
      'keys:  n("[0,2,4] ~ ~ [0,2,4]") .sound("dusty electric piano")',
    ].join('\n');

    const summary = await applyDoc({
      host: mock.host,
      sceneId: 's',
      docText: doc,
      tracks: [],
      resolver,
      maxTracks: 16,
    });

    expect(summary.errors).toEqual([]);
    expect(summary.applied).toEqual(['kick', 'hats', 'bass', 'keys']);
    expect(mock.tracks.size).toBe(4);
    expect(mock.orphanTrackIds()).toEqual([]);

    const byName = new Map([...mock.tracks.values()].map((t) => [t.name, t]));

    // kick: 4 hits/bar × 4 bars at the neutral drum pitch.
    const kick = byName.get('kick·bd');
    expect(kick?.drumKit).toBe('/pack/kick/kick-a.wav');
    expect(kick?.clip?.notes).toHaveLength(16);
    expect(kick?.clip?.notes.every((n) => n.pitch === 60 && n.velocity === 100)).toBe(true);

    // hats: 8 hits/bar, gain 0.7 → velocity 70.
    const hats = byName.get('hats·hh');
    expect(hats?.clip?.notes).toHaveLength(32);
    expect(hats?.clip?.notes.every((n) => n.velocity === 70)).toBe(true);

    // Clip timing: 4 bars at 130 BPM.
    expect(kick?.clip?.tempo).toBe(130);
    expect(kick?.clip?.endTime).toBeCloseTo((4 * 4 * 60) / 130, 10);

    // bass: the full 12-note chord-following line (pitches only, order-exact).
    const bass = byName.get('bass');
    expect(bass?.clip?.notes.map((n) => n.pitch)).toEqual([
      36, 36, 46, 41, 41, 57, 32, 32, 44, 31, 31, 47,
    ]);
    expect(bass?.presetDescription).toBe('rubbery sub');
    expect(bass?.role).toBe('bass');

    // keys: 2 stabs/bar × 4 bars × 3 voices, all in C minor.
    const keys = byName.get('keys');
    expect(keys?.clip?.notes).toHaveLength(24);
    expect(new Set(keys?.clip?.notes.map((n) => n.pitch % 12))).toEqual(new Set([0, 3, 7]));
    expect(keys?.role).toBe('chords');
  });

  it('editing the bassline mid-session rewrites exactly one clip with the new notes', async () => {
    const mock = createMockHost({ musicalContext: FOUR_BAR_CONTEXT });
    const resolver = createKitResolver(mock.host, '/pack', { rng: () => 0 });
    const applyOnce = (docText: string) =>
      applyDoc({
        host: mock.host,
        sceneId: 's',
        docText,
        tracks: [...mock.tracks.values()].map((t) => ({ dbId: t.dbId, engineId: t.engineId })),
        resolver,
        maxTracks: 16,
      });

    await applyOnce('kick: s("bd*4")\nbass: d("0 ~ 0 <3 5>") .oct(2)');
    const kickClipBefore = [...mock.tracks.values()].find((t) => t.name === 'kick·bd')?.clip;

    const summary = await applyOnce('kick: s("bd*4")\nbass: d("0 0 <2 4> 0") .oct(2)');
    expect(summary.applied).toEqual(['bass']);
    expect(summary.skipped).toEqual(['kick']);

    const kick = [...mock.tracks.values()].find((t) => t.name === 'kick·bd');
    expect(kick?.clip).toBe(kickClipBefore); // untouched object — no rewrite

    const bass = [...mock.tracks.values()].find((t) => t.name === 'bass');
    // bar1 Cm7: 0→36, 0→36, <2 4> bar1→2 (fifth 43), 0→36 …
    expect(bass?.clip?.notes.slice(0, 4).map((n) => n.pitch)).toEqual([36, 36, 43, 36]);
    // bar2 F7: alt picks 4 → octave root 41+12=53
    expect(bass?.clip?.notes.slice(4, 8).map((n) => n.pitch)).toEqual([41, 41, 53, 41]);
  });

  it('a chaotic edit session never strands a track (churn test)', async () => {
    const mock = createMockHost({ musicalContext: FOUR_BAR_CONTEXT });
    const resolver = createKitResolver(mock.host, '/pack', { rng: () => 0 });
    const applyOnce = (docText: string) =>
      applyDoc({
        host: mock.host,
        sceneId: 's',
        docText,
        tracks: [...mock.tracks.values()].map((t) => ({ dbId: t.dbId, engineId: t.engineId })),
        resolver,
        maxTracks: 16,
      });

    const docs = [
      'a: s("bd sd")',                             // group of 2
      'a: s("bd sd hh oh")',                       // grow to 4
      'a: s("bd")',                                // shrink to 1
      // NOTE: b's body deliberately differs from a's — an identical body
      // would (correctly) be treated as a rename of the vanished "a".
      'b: s("bd*2")\nc: d("0 1")',                 // a detaches, b+c create
      '// b: s("bd*2")\nc: d("0 %")',              // b silenced, c broken
      'renamed: d("0 1")\nb: s("bd:1*2")',         // c→renamed (hash match), b re-samples
    ];
    for (const doc of docs) {
      await applyOnce(doc);
      // THE invariant: every live track is identifiable at every step.
      expect(mock.orphanTrackIds()).toEqual([]);
    }

    const names = [...mock.tracks.values()].map((t) => t.name).sort();
    // a's group shrank to bd then detached (still alive); b's voice key moved
    // bd→bd:1 (old voice replaced); c renamed.
    expect(names).toEqual(['a·bd', 'b·bd:1', 'renamed']);
    const b = [...mock.tracks.values()].find((t) => t.name === 'b·bd:1');
    expect(b?.drumKit).toBe('/pack/kick/kick-b.wav'); // bd:1 → sorted pool index 1
  });
});
