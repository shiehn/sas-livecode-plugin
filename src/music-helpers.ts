/**
 * Minimal chord/scale helpers for the resolve layer — parses the host's
 * chord SYMBOLS ('F#m', 'Cmaj7', 'Bb7') into pitch-class sets and builds
 * scale pitch-class sets from key + mode. Kept plugin-local (the SDK ships
 * no theory tables; same tables as the arp/ensemble plugins' copies);
 * conservative: an unrecognized quality falls back to a plain root+fifth so
 * resolution degrades gracefully rather than mangling exotic chords.
 *
 * Livecode addition over the arp copy: `chordAtQn` — a BEAT-resolution chord
 * lookup (the arp resolves per bar; per-beat chord changes shipped, so each
 * note resolves against the chord active at its own quarter-note position).
 */

const NOTE_TO_PC: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

/** quality suffix → intervals from the root (most common spellings). */
const QUALITY_INTERVALS: Record<string, number[]> = {
  '': [0, 4, 7],
  maj: [0, 4, 7],
  m: [0, 3, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  min7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  '9': [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  min9: [0, 3, 7, 10, 14],
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  add9: [0, 4, 7, 14],
};

export interface ParsedChordSymbol {
  rootPc: number;
  pcs: Set<number>;
}

/** Parse 'F#m7' → root pc + chord pitch-class set. Null when unparseable. */
export function parseChordSymbol(symbol: string): ParsedChordSymbol | null {
  const m = /^([A-G](?:#|b)?)(.*)$/.exec(symbol.trim());
  if (!m) return null;
  const rootPc = NOTE_TO_PC[m[1]];
  if (rootPc === undefined) return null;
  const quality = m[2].trim();
  const intervals = QUALITY_INTERVALS[quality] ?? QUALITY_INTERVALS[quality.toLowerCase()] ?? [0, 7];
  return {
    rootPc,
    pcs: new Set(intervals.map((i) => (rootPc + i) % 12)),
  };
}

const SCALE_STEPS: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  melodic_minor: [0, 2, 3, 5, 7, 9, 11],
};

/** Pitch class for a note name ('F#' → 6); null for unknown names. */
export function notePcFor(name: string): number | null {
  const pc = NOTE_TO_PC[name.trim()];
  return pc === undefined ? null : pc;
}

/** Scale pitch classes for key+mode; null for unknown keys/modes. */
export function scalePcsFor(key: string, mode: string): Set<number> | null {
  const tonic = NOTE_TO_PC[key.trim()];
  const steps = SCALE_STEPS[mode.trim().toLowerCase()];
  if (tonic === undefined || !steps) return null;
  return new Set(steps.map((s) => (tonic + s) % 12));
}

/** Ordered scale layout for degree math; null for unknown keys/modes. */
export function scaleStepsFor(
  key: string,
  mode: string,
): { tonicPc: number; steps: number[] } | null {
  const tonicPc = NOTE_TO_PC[key.trim()];
  const steps = SCALE_STEPS[mode.trim().toLowerCase()];
  if (tonicPc === undefined || !steps) return null;
  return { tonicPc, steps };
}

/** Nearest pitch with the given pitch class to `center` (ties resolve upward). */
export function nearestPitchForPc(pc: number, center: number): number {
  let p = center + ((pc - (center % 12) + 12) % 12);
  if (p - center > 6) p -= 12;
  return p;
}

/**
 * Semitone offsets from the root for tone indices 0..3, derived from the
 * chord's actual pitch classes. Triads get an octave root as the "seventh".
 * (Same derivation as the arp plugin — keeps d() audibly consistent with it.)
 */
export function chordToneOffsets(
  rootPc: number,
  pcs: Set<number> | null,
  scalePcs?: Set<number> | null,
): number[] {
  if (pcs && pcs.size > 1) {
    const ivs = [...pcs]
      .map((pc) => (pc - rootPc + 12) % 12)
      .filter((iv) => iv > 0)
      .sort((a, b) => a - b);
    const third = ivs.find((iv) => iv === 3 || iv === 4) ?? ivs.find((iv) => iv === 2 || iv === 5) ?? 4;
    const fifth = ivs.find((iv) => iv >= 6 && iv <= 8) ?? 7;
    const seventh = ivs.find((iv) => iv >= 9 && iv <= 11) ?? 12;
    return [0, third, fifth, seventh];
  }
  // No chord info: diatonic-ish triad — minor third when the scale says so.
  const minorThird = scalePcs
    ? scalePcs.has((rootPc + 3) % 12) && !scalePcs.has((rootPc + 4) % 12)
    : false;
  return [0, minorThird ? 3 : 4, 7, 12];
}

export interface ChordTimingEntry {
  symbol: string;
  startQn: number;
  endQn: number;
}

/**
 * Beat-resolution chord lookup from the host's chord timing
 * (`{symbol, startQn, endQn}`, quarter-note beats). Resolution order:
 * exact containment → nearest preceding chord → first chord. Null only when
 * the timing has no parseable chords at all.
 */
export function chordAtQn(
  timing: ReadonlyArray<ChordTimingEntry>,
): (qn: number) => ParsedChordSymbol | null {
  const parsed = timing
    .map((t) => ({ startQn: t.startQn, endQn: t.endQn, chord: parseChordSymbol(t.symbol) }))
    .filter((t): t is { startQn: number; endQn: number; chord: ParsedChordSymbol } => t.chord !== null)
    .sort((a, b) => a.startQn - b.startQn);

  return (qn: number): ParsedChordSymbol | null => {
    if (parsed.length === 0) return null;
    let preceding: ParsedChordSymbol | null = null;
    for (const t of parsed) {
      if (t.startQn <= qn && qn < t.endQn) return t.chord;
      if (t.startQn <= qn) preceding = t.chord;
    }
    return preceding ?? parsed[0].chord;
  };
}
