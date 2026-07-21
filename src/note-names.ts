/**
 * Letter note-name parsing for note() patterns: 'c4', 'eb3', 'f#5' → MIDI.
 * Convention: C4 = 60 (octave n → MIDI (n+1)*12 + pc), matching the app's
 * piano-roll labeling.
 */

const LETTER_TO_PC: Record<string, number> = {
  c: 0,
  d: 2,
  e: 4,
  f: 5,
  g: 7,
  a: 9,
  b: 11,
};

const NOTE_NAME_RE = /^([a-gA-G])(#|b|s)?(-?\d+)$/;

/** 'eb3' → 51, 'c4' → 60, 'f#5' → 78. Null when not a note name. */
export function parseNoteName(name: string): number | null {
  const m = NOTE_NAME_RE.exec(name.trim());
  if (!m) return null;
  let pc = LETTER_TO_PC[m[1].toLowerCase()];
  if (m[2] === '#' || m[2] === 's') pc += 1;
  else if (m[2] === 'b') pc -= 1;
  const octave = parseInt(m[3], 10);
  const midi = (octave + 1) * 12 + pc;
  if (midi < 0 || midi > 127) return null;
  return midi;
}
