import { parseProgram } from '../pattern/chain-parser';
import { evaluateProgram } from '../pattern/evaluate';
import {
  DRUM_TRIGGER_PITCH,
  groupSampleEvents,
  inferSynthRole,
  resolveEvents,
} from '../resolve';
import type { ResolveContext, ResolvedNote } from '../resolve';

/** Run code → events → notes against a contract in one step. */
const run = (
  code: string,
  ctx: ResolveContext,
): { notes: ResolvedNote[]; warnings: string[] } => {
  const program = parseProgram(code);
  const events = evaluateProgram(program, ctx.bars);
  return resolveEvents(program, events, ctx);
};

const pitches = (notes: ResolvedNote[]): number[] => notes.map((n) => n.pitch);

/** C minor, one chord per bar: | Cm7 | F7 | */
const C_MINOR_2BARS: ResolveContext = {
  key: 'C',
  mode: 'minor',
  bars: 2,
  chordTiming: [
    { symbol: 'Cm7', startQn: 0, endQn: 4 },
    { symbol: 'F7', startQn: 4, endQn: 8 },
  ],
};

/** C minor, chords changing MID-BAR: | Cm (beats 0-2) Ab (beats 2-4) | */
const C_MINOR_PER_BEAT: ResolveContext = {
  key: 'C',
  mode: 'minor',
  bars: 1,
  chordTiming: [
    { symbol: 'Cm', startQn: 0, endQn: 2 },
    { symbol: 'Ab', startQn: 2, endQn: 4 },
  ],
};

describe('resolveEvents — d() chord degrees', () => {
  it('re-roots on each bar chord (Cm7 → F7)', () => {
    const { notes, warnings } = run('d("0 1 2 3")', C_MINOR_2BARS);
    // bar 1: Cm7 root 60 → [60, 63, 67, 70]; bar 2: F7 root 65 → [65, 69, 72, 75]
    expect(pitches(notes)).toEqual([60, 63, 67, 70, 65, 69, 72, 75]);
    expect(warnings).toEqual([]);
  });

  it('honors PER-BEAT chord changes within a bar', () => {
    const { notes } = run('d("0 0 0 0")', C_MINOR_PER_BEAT);
    // beats 0,1 → Cm root 60; beats 2,3 → Ab root folds DOWN to 56
    expect(pitches(notes)).toEqual([60, 60, 56, 56]);
  });

  it('degree 4 wraps to the octave root; negative degrees reach below', () => {
    const { notes } = run('d("4 -1")', { ...C_MINOR_2BARS, bars: 1 });
    // 4 → root + 12 = 72 ; -1 → seventh (10) an octave down = 60 + 10 - 12 = 58
    expect(pitches(notes)).toEqual([72, 58]);
  });

  it('.oct sets the absolute home register', () => {
    const { notes } = run('d("0") .oct(2)', C_MINOR_2BARS);
    expect(notes[0].pitch).toBe(36);
  });
});

describe('resolveEvents — n() scale degrees', () => {
  it('walks the contract scale', () => {
    const { notes } = run('n("0 2 4 7")', { ...C_MINOR_2BARS, bars: 1 });
    // C minor: 0→60, 2→63(Eb), 4→67(G), 7→72 (octave wrap)
    expect(pitches(notes)).toEqual([60, 63, 67, 72]);
  });

  it('negative degrees descend the scale', () => {
    const { notes } = run('n("-1")', { ...C_MINOR_2BARS, bars: 1 });
    expect(pitches(notes)).toEqual([58]); // Bb below middle C
  });

  it('unknown mode falls back to minor with a warning', () => {
    const { notes, warnings } = run('n("0 2")', {
      ...C_MINOR_2BARS,
      bars: 1,
      mode: 'superlocrian',
    });
    expect(pitches(notes)).toEqual([60, 63]);
    expect(warnings.some((w) => /unknown mode "superlocrian"/.test(w))).toBe(true);
  });
});

describe('resolveEvents — note() letter names', () => {
  it('passes in-scale notes through and snaps out-of-scale notes with a warning', () => {
    const { notes, warnings } = run('note("c4 e4 g4")', { ...C_MINOR_2BARS, bars: 1 });
    // e4 (64) is not in C minor → snaps down to Eb4 (63)
    expect(pitches(notes)).toEqual([60, 63, 67]);
    expect(warnings).toEqual(['1 note snapped to C minor']);
  });

  it('rejects non-note names', () => {
    expect(() => run('note("h4")', { ...C_MINOR_2BARS, bars: 1 })).toThrow(/not a note name/);
  });
});

describe('resolveEvents — velocity, gate, clip bounds', () => {
  it('applies gain to velocity and legato to duration', () => {
    const { notes } = run('d("0 1 2 3") .gain(0.7) .legato(0.5)', {
      ...C_MINOR_2BARS,
      bars: 1,
    });
    for (const n of notes) {
      expect(n.velocity).toBe(70);
      expect(n.durationBeats).toBeCloseTo(0.5, 10);
    }
  });

  it('never emits a gate shorter than a 1/32 note', () => {
    const { notes } = run('d("0!16") .legato(0.05)', { ...C_MINOR_2BARS, bars: 1 });
    for (const n of notes) expect(n.durationBeats).toBe(0.125);
  });

  it('defaults: velocity 100, gate 0.9 of the span', () => {
    const { notes } = run('d("0 1")', { ...C_MINOR_2BARS, bars: 1 });
    expect(notes[0].velocity).toBe(100);
    expect(notes[0].durationBeats).toBeCloseTo(1.8, 10);
  });

  it('clamps the final note to the clip end', () => {
    const { notes } = run('d("0") .legato(1)', { ...C_MINOR_2BARS, bars: 1 });
    expect(notes[0].startBeat).toBe(0);
    expect(notes[0].durationBeats).toBe(4);
  });
});

describe('resolveEvents — s() sample layers', () => {
  it('triggers at the sampler-neutral pitch', () => {
    const program = parseProgram('s("bd*4") .gain(0.5)');
    const events = evaluateProgram(program, 1);
    const { notes } = resolveEvents(program, events, { ...C_MINOR_2BARS, bars: 1 });
    expect(notes).toHaveLength(4);
    for (const n of notes) {
      expect(n.pitch).toBe(DRUM_TRIGGER_PITCH);
      expect(n.velocity).toBe(50);
    }
  });
});

describe('groupSampleEvents', () => {
  it('groups by name+index preserving first appearance', () => {
    const program = parseProgram('s("bd sd bd:2 bd")');
    const events = evaluateProgram(program, 1);
    const groups = groupSampleEvents(events);
    expect(groups.map((g) => g.key)).toEqual(['bd', 'sd', 'bd:2']);
    expect(groups[0].events).toHaveLength(2);
    expect(groups[1].events).toHaveLength(1);
    expect(groups[2].index).toBe(2);
  });
});

describe('inferSynthRole', () => {
  const ctx1 = { ...C_MINOR_2BARS, bars: 1 };

  it('low register → bass', () => {
    const { notes } = run('d("0 1 0 1") .oct(2)', ctx1);
    expect(inferSynthRole(notes)).toBe('bass');
  });

  it('stacks → chords', () => {
    const { notes } = run('d("[0,1,2] ~ [0,1,2] ~")', ctx1);
    expect(inferSynthRole(notes)).toBe('chords');
  });

  it('default register melodic line → lead', () => {
    const { notes } = run('n("0 2 4 2")', ctx1);
    expect(inferSynthRole(notes)).toBe('lead');
  });
});
