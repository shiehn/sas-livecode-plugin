/**
 * Exact rational time. Pattern positions are fractions of a cycle — nested
 * subdivisions produce 1/6, 1/12, … which drift under float accumulation and
 * break golden tests. All pattern math stays rational; conversion to float
 * beats happens once, at the final resolve step.
 */

export interface Fraction {
  readonly num: number;
  readonly den: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a === 0 ? 1 : a;
}

/** Build a normalized fraction (den > 0, reduced). */
export function frac(num: number, den = 1): Fraction {
  if (den === 0) throw new Error('Fraction with zero denominator');
  if (!Number.isInteger(num) || !Number.isInteger(den)) {
    throw new Error(`Fraction parts must be integers: ${num}/${den}`);
  }
  const sign = den < 0 ? -1 : 1;
  const g = gcd(num, den);
  return { num: (sign * num) / g, den: (sign * den) / g };
}

export const F0: Fraction = frac(0);
export const F1: Fraction = frac(1);

export function fAdd(a: Fraction, b: Fraction): Fraction {
  return frac(a.num * b.den + b.num * a.den, a.den * b.den);
}

export function fSub(a: Fraction, b: Fraction): Fraction {
  return frac(a.num * b.den - b.num * a.den, a.den * b.den);
}

export function fMul(a: Fraction, b: Fraction): Fraction {
  return frac(a.num * b.num, a.den * b.den);
}

export function fDiv(a: Fraction, b: Fraction): Fraction {
  if (b.num === 0) throw new Error('Fraction division by zero');
  return frac(a.num * b.den, a.den * b.num);
}

/** a <=> b as -1 | 0 | 1. */
export function fCmp(a: Fraction, b: Fraction): -1 | 0 | 1 {
  const d = a.num * b.den - b.num * a.den;
  return d < 0 ? -1 : d > 0 ? 1 : 0;
}

export function fMin(a: Fraction, b: Fraction): Fraction {
  return fCmp(a, b) <= 0 ? a : b;
}

export function fMax(a: Fraction, b: Fraction): Fraction {
  return fCmp(a, b) >= 0 ? a : b;
}

/** Largest integer <= a. */
export function fFloor(a: Fraction): number {
  return Math.floor(a.num / a.den);
}

/** Smallest integer >= a. */
export function fCeil(a: Fraction): number {
  return Math.ceil(a.num / a.den);
}

export function fToNumber(a: Fraction): number {
  return a.num / a.den;
}

export function fEq(a: Fraction, b: Fraction): boolean {
  return a.num === b.num && a.den === b.den;
}

/**
 * Parse a positive decimal literal ("2", "1.5", "0.25") into an exact
 * fraction. Used for chain args like .fast(1.5) — the string form is exact,
 * so 1.5 → 3/2 with no float round-trip.
 */
export function fracFromDecimal(text: string): Fraction {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new Error(`Not a decimal literal: "${text}"`);
  const whole = parseInt(m[1], 10);
  const fracDigits = m[2] ?? '';
  const den = 10 ** fracDigits.length;
  const num = whole * den + (fracDigits.length > 0 ? parseInt(fracDigits, 10) : 0);
  return frac(num, den);
}
