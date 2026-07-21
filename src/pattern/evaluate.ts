/**
 * Pattern evaluator — Strudel-style span query over an absolute cycle
 * timeline. `query(node, from, to)` returns every event whose ONSET lies in
 * [from, to). All arithmetic is exact-rational; a nested triplet inside a
 * half-bar lands on 1/6 boundaries, not 0.16666.
 *
 * Time model:
 * - An atom fills one cycle; combinators reshape time around it.
 * - `seq` squeezes each item into its weighted slot of every cycle. The child
 *   is queried over that cycle's own span ([c, c+1)) so cycle-indexed nodes
 *   (`<a b>`) inside a slot still see the global cycle number.
 * - `alt` picks items[cycle mod n] and occupies the whole cycle.
 * - `fast` scales the child's timeline by its factor.
 * - `euclid` places the child on Bjorklund onset slots.
 */

import {
  F0,
  F1,
  fAdd,
  fCmp,
  fDiv,
  fFloor,
  fCeil,
  fMul,
  fSub,
  frac,
} from './fraction';
import type { Fraction } from './fraction';
import { bjorklund } from './parser';
import type { PatternEvent, PatternNode, PatternProgram } from './types';

/** Query all events with onset in [from, to). */
export function query(node: PatternNode, from: Fraction, to: Fraction): PatternEvent[] {
  if (fCmp(from, to) >= 0) return [];
  switch (node.kind) {
    case 'rest':
      return [];

    case 'atom': {
      const events: PatternEvent[] = [];
      for (let c = fFloor(from); c < fCeil(to); c++) {
        const start = frac(c);
        if (fCmp(start, from) >= 0 && fCmp(start, to) < 0) {
          events.push({ start, dur: F1, value: node.value });
        }
      }
      return events;
    }

    case 'fast': {
      const scaledFrom = fMul(from, node.factor);
      const scaledTo = fMul(to, node.factor);
      return query(node.child, scaledFrom, scaledTo).map((ev) => ({
        start: fDiv(ev.start, node.factor),
        dur: fDiv(ev.dur, node.factor),
        value: ev.value,
      }));
    }

    case 'stack': {
      const events: PatternEvent[] = [];
      for (const item of node.items) events.push(...query(item, from, to));
      return sortEvents(events);
    }

    case 'alt': {
      const events: PatternEvent[] = [];
      const len = node.items.length;
      for (let c = fFloor(from); c < fCeil(to); c++) {
        const pick = node.items[((c % len) + len) % len];
        for (const ev of query(pick, frac(c), frac(c + 1))) {
          if (fCmp(ev.start, from) >= 0 && fCmp(ev.start, to) < 0) events.push(ev);
        }
      }
      return sortEvents(events);
    }

    case 'seq': {
      const totalWeight = node.items.reduce((sum, item) => sum + item.weight, 0);
      const events: PatternEvent[] = [];
      for (let c = fFloor(from); c < fCeil(to); c++) {
        let cursor = 0;
        for (const item of node.items) {
          const slotStart = fAdd(frac(c), frac(cursor, totalWeight));
          const width = frac(item.weight, totalWeight);
          cursor += item.weight;
          events.push(
            ...squeezeCycleInto(item.node, c, slotStart, width, from, to),
          );
        }
      }
      return sortEvents(events);
    }

    case 'euclid': {
      const events: PatternEvent[] = [];
      const onsets = bjorklund(node.k, node.n);
      for (let c = fFloor(from); c < fCeil(to); c++) {
        for (let i = 0; i < node.n; i++) {
          const rotated = onsets[(((i + node.rot) % node.n) + node.n) % node.n];
          if (!rotated) continue;
          const slotStart = fAdd(frac(c), frac(i, node.n));
          const width = frac(1, node.n);
          events.push(
            ...squeezeCycleInto(node.child, c, slotStart, width, from, to),
          );
        }
      }
      return sortEvents(events);
    }
  }
}

/**
 * Query `child` over cycle c's own full span and squeeze the results into
 * [slotStart, slotStart+width), filtering onsets to the global [from, to).
 */
function squeezeCycleInto(
  child: PatternNode,
  cycle: number,
  slotStart: Fraction,
  width: Fraction,
  from: Fraction,
  to: Fraction,
): PatternEvent[] {
  const out: PatternEvent[] = [];
  const cycleStart = frac(cycle);
  for (const ev of query(child, cycleStart, frac(cycle + 1))) {
    const localOffset = fSub(ev.start, cycleStart);
    const start = fAdd(slotStart, fMul(localOffset, width));
    if (fCmp(start, from) < 0 || fCmp(start, to) >= 0) continue;
    out.push({ start, dur: fMul(ev.dur, width), value: ev.value });
  }
  return out;
}

function sortEvents(events: PatternEvent[]): PatternEvent[] {
  return events.sort((a, b) => {
    const c = fCmp(a.start, b.start);
    if (c !== 0) return c;
    const av = a.value.type === 'number' ? a.value.n : 0;
    const bv = b.value.type === 'number' ? b.value.n : 0;
    return av - bv;
  });
}

/**
 * Evaluate a full program over a scene: 1 cycle = 1 bar, so a scene of N bars
 * queries cycles [0, N). `.fast/.slow` wrap the whole pattern.
 */
export function evaluateProgram(program: PatternProgram, bars: number): PatternEvent[] {
  if (!Number.isInteger(bars) || bars <= 0) {
    throw new Error(`bars must be a positive integer, got ${bars}`);
  }
  const root: PatternNode =
    program.fast.num === program.fast.den
      ? program.pattern
      : { kind: 'fast', factor: program.fast, child: program.pattern };
  return query(root, F0, frac(bars));
}
