/**
 * Resolve layer: abstract pattern events + the scene contract → concrete
 * MIDI notes. This is where "patterns MUST conform to the contract" is
 * enforced by construction:
 *
 * - d() chord degrees re-root on the chord active AT THE NOTE'S OWN BEAT
 *   (per-beat chord changes honored — finer than the arp's per-bar lookup).
 * - n() scale degrees resolve in the contract key/mode.
 * - note() letter names are snapped into the scale (never an error), with a
 *   warning so the user knows.
 * - s() sample events trigger at the sampler-neutral pitch; grouping into
 *   per-name drum voices happens via groupSampleEvents.
 *
 * Pure functions — no host, no I/O.
 */

import { fToNumber } from './pattern/fraction';
import type { PatternEvent, PatternProgram } from './pattern/types';
import {
  chordAtQn,
  chordToneOffsets,
  nearestPitchForPc,
  notePcFor,
  scalePcsFor,
  scaleStepsFor,
} from './music-helpers';
import type { ChordTimingEntry } from './music-helpers';
import { parseNoteName } from './note-names';

export const HOME_PITCH = 60;
export const PITCH_FLOOR = 24;
export const PITCH_CEIL = 103;
export const BASE_VELOCITY = 100;
/** Drum tracks carry ONE sample each; the sampler triggers on any note-on. */
export const DRUM_TRIGGER_PITCH = 60;
/** Shortest audible gate — 1/32 note in quarter-note beats. */
export const MIN_GATE_BEATS = 0.125;

export interface ResolveContext {
  key: string;
  mode: string;
  bars: number;
  chordTiming: ReadonlyArray<ChordTimingEntry>;
}

export interface ResolvedNote {
  pitch: number;
  startBeat: number;
  durationBeats: number;
  velocity: number;
}

export interface ResolveResult {
  notes: ResolvedNote[];
  warnings: string[];
}

/** One drum voice: all events sharing a sample name (+ optional :index). */
export interface SampleEventGroup {
  /** Canonical key, e.g. "bd" or "bd:2" — stable voice identity. */
  key: string;
  name: string;
  index?: number;
  events: PatternEvent[];
}

/** Group s() events by name+index, preserving first-appearance order. */
export function groupSampleEvents(events: PatternEvent[]): SampleEventGroup[] {
  const byKey = new Map<string, SampleEventGroup>();
  for (const ev of events) {
    if (ev.value.type !== 'name') {
      throw new Error('s() patterns use sample names — got a number');
    }
    const key = ev.value.index === undefined ? ev.value.name : `${ev.value.name}:${ev.value.index}`;
    let group = byKey.get(key);
    if (!group) {
      group = { key, name: ev.value.name, index: ev.value.index, events: [] };
      byKey.set(key, group);
    }
    group.events.push(ev);
  }
  return [...byKey.values()];
}

/** Resolve a program's events into MIDI notes against the contract. */
export function resolveEvents(
  program: PatternProgram,
  events: PatternEvent[],
  ctx: ResolveContext,
): ResolveResult {
  const warnings: string[] = [];
  const clipBeats = ctx.bars * 4;
  const velocity = clamp(Math.round(BASE_VELOCITY * program.gain), 1, 127);

  const scalePcs = scalePcsFor(ctx.key, ctx.mode);
  let scaleLayout = scaleStepsFor(ctx.key, ctx.mode);
  if (!scaleLayout && (program.source === 'n' || program.source === 'note')) {
    const tonicPc = notePcFor(ctx.key) ?? 0;
    scaleLayout = scaleStepsFor(ctx.key, 'minor') ?? { tonicPc, steps: [0, 2, 3, 5, 7, 8, 10] };
    warnings.push(`unknown mode "${ctx.mode}" — resolving degrees in ${ctx.key} minor`);
  }
  const chordLookup = chordAtQn(ctx.chordTiming);
  const fallbackRootPc = notePcFor(ctx.key) ?? 0;

  const notes: ResolvedNote[] = [];
  let snappedCount = 0;

  for (const ev of events) {
    const startBeat = fToNumber(ev.start) * 4;
    if (startBeat >= clipBeats) continue;
    const rawDur = fToNumber(ev.dur) * 4;
    let durationBeats = Math.max(MIN_GATE_BEATS, rawDur * program.legato);
    durationBeats = Math.min(durationBeats, clipBeats - startBeat);

    let pitch: number;
    switch (program.source) {
      case 's': {
        pitch = DRUM_TRIGGER_PITCH;
        break;
      }
      case 'd': {
        if (ev.value.type !== 'number') throw new Error('d() patterns use numeric degrees');
        const chord = chordLookup(startBeat);
        const rootPc = chord?.rootPc ?? fallbackRootPc;
        const offsets = chordToneOffsets(rootPc, chord?.pcs ?? null, scalePcs);
        const tone = ((ev.value.n % 4) + 4) % 4;
        const octaves = Math.floor(ev.value.n / 4);
        pitch = nearestPitchForPc(rootPc, homePitch(program.oct)) + offsets[tone] + 12 * octaves;
        break;
      }
      case 'n': {
        if (ev.value.type !== 'number') throw new Error('n() patterns use numeric degrees');
        const layout = scaleLayout as { tonicPc: number; steps: number[] };
        const len = layout.steps.length;
        const idx = ((ev.value.n % len) + len) % len;
        const octaves = Math.floor(ev.value.n / len);
        pitch =
          nearestPitchForPc(layout.tonicPc, homePitch(program.oct)) +
          layout.steps[idx] +
          12 * octaves;
        break;
      }
      case 'note': {
        if (ev.value.type !== 'name') throw new Error('note() patterns use note names');
        const parsed = parseNoteName(ev.value.name);
        if (parsed === null) {
          throw new Error(`"${ev.value.name}" is not a note name (try c4, eb3, f#5)`);
        }
        let midi = parsed;
        if (scalePcs && !scalePcs.has(((midi % 12) + 12) % 12)) {
          midi = snapToScale(midi, scalePcs);
          snappedCount++;
        }
        pitch = midi;
        break;
      }
    }

    notes.push({
      pitch: clamp(pitch, PITCH_FLOOR, PITCH_CEIL),
      startBeat,
      durationBeats,
      velocity,
    });
  }

  if (snappedCount > 0) {
    warnings.push(
      `${snappedCount} note${snappedCount === 1 ? '' : 's'} snapped to ${ctx.key} ${ctx.mode}`,
    );
  }
  return { notes, warnings };
}

/** ABSOLUTE home octave → the MIDI pitch degree 0 folds toward (oct 4 = 60). */
function homePitch(oct: number | null): number {
  return oct === null ? HOME_PITCH : (oct + 1) * 12;
}

/** Nearest in-scale pitch; ties resolve downward. */
function snapToScale(midi: number, scalePcs: Set<number>): number {
  for (let delta = 1; delta <= 6; delta++) {
    const down = midi - delta;
    if (down >= 0 && scalePcs.has(((down % 12) + 12) % 12)) return down;
    const up = midi + delta;
    if (up <= 127 && scalePcs.has(((up % 12) + 12) % 12)) return up;
  }
  return midi;
}

/**
 * Role inference for synth layers (drum voices get alias-derived roles from
 * the kit map instead): low register → bass, simultaneity → chords, else lead.
 */
export function inferSynthRole(notes: ResolvedNote[]): 'bass' | 'chords' | 'lead' {
  if (notes.length === 0) return 'lead';
  const starts = new Map<number, number>();
  for (const n of notes) {
    starts.set(n.startBeat, (starts.get(n.startBeat) ?? 0) + 1);
  }
  const hasStacks = [...starts.values()].some((count) => count > 1);
  if (hasStacks) return 'chords';
  const pitches = notes.map((n) => n.pitch).sort((a, b) => a - b);
  const median = pitches[Math.floor(pitches.length / 2)];
  return median < 48 ? 'bass' : 'lead';
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
