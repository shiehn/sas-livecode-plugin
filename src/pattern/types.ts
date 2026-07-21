/**
 * Pattern AST + program types for the livecode mini-notation.
 *
 * The language is OUR OWN implementation of the published Strudel/Tidal
 * mini-notation semantics — no Strudel code, no @strudel/* dependency.
 */

import type { Fraction } from './fraction';

/** A leaf value: a degree number (n/d sources) or a name (note/sample). */
export type AtomValue =
  | { readonly type: 'number'; readonly n: number }
  | { readonly type: 'name'; readonly name: string; readonly index?: number };

/** One weighted slot of a sequence (`a@3` weighs 3; plain steps weigh 1). */
export interface WeightedItem {
  readonly node: PatternNode;
  readonly weight: number;
}

export type PatternNode =
  /** `a b c` — divides its span among items by weight. */
  | { readonly kind: 'seq'; readonly items: readonly WeightedItem[] }
  /** `[a,b,c]` — simultaneous layers over the same span. */
  | { readonly kind: 'stack'; readonly items: readonly PatternNode[] }
  /** `<a b c>` — pick item by cycle index (per-bar under 1 cycle = 1 bar). */
  | { readonly kind: 'alt'; readonly items: readonly PatternNode[] }
  /** `a*2` / program-level .fast/.slow — time compression of the child. */
  | { readonly kind: 'fast'; readonly factor: Fraction; readonly child: PatternNode }
  /** `a(3,8,rot)` — Euclidean onsets; child plays on each onset slot. */
  | {
      readonly kind: 'euclid';
      readonly k: number;
      readonly n: number;
      readonly rot: number;
      readonly child: PatternNode;
    }
  /** A single value filling one cycle. */
  | { readonly kind: 'atom'; readonly value: AtomValue }
  /** `~` — silence. */
  | { readonly kind: 'rest' };

/** The four layer sources. */
export type PatternSource = 'n' | 'd' | 'note' | 's';

/** A fully parsed layer statement (source + mini-notation + chain methods). */
export interface PatternProgram {
  readonly source: PatternSource;
  readonly pattern: PatternNode;
  /** Net cycle-rate factor from .fast/.slow (default 1/1). */
  readonly fast: Fraction;
  /** Velocity multiplier 0..2 (default 1). */
  readonly gain: number;
  /** Gate fraction of the event span (default 0.9). */
  readonly legato: number;
  /**
   * ABSOLUTE home octave for degree sources (n/d): degree 0 folds toward
   * C<oct>. Null = default home (octave 4, C4=60). Not applicable to note()
   * (names carry their own octave) or s().
   */
  readonly oct: number | null;
  /** `.sound("…")` semantic preset description, or null. */
  readonly soundDesc: string | null;
}

/** One evaluated event on the absolute cycle timeline. */
export interface PatternEvent {
  readonly start: Fraction;
  readonly dur: Fraction;
  readonly value: AtomValue;
}

/** Parse failure with a position (col is 0-based within the statement text). */
export class ParseError extends Error {
  constructor(
    message: string,
    readonly col: number,
  ) {
    super(message);
    this.name = 'ParseError';
  }
}
