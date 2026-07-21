import {
  frac,
  fAdd,
  fSub,
  fMul,
  fDiv,
  fCmp,
  fFloor,
  fCeil,
  fToNumber,
  fEq,
  fracFromDecimal,
} from '../pattern/fraction';

describe('fraction', () => {
  it('normalizes sign and reduces', () => {
    expect(frac(2, 4)).toEqual({ num: 1, den: 2 });
    expect(frac(1, -2)).toEqual({ num: -1, den: 2 });
    expect(frac(-3, -6)).toEqual({ num: 1, den: 2 });
    expect(frac(0, 5)).toEqual({ num: 0, den: 1 });
  });

  it('rejects zero denominators and non-integers', () => {
    expect(() => frac(1, 0)).toThrow();
    expect(() => frac(0.5, 1)).toThrow();
  });

  it('adds and subtracts exactly (triplet positions)', () => {
    // 1/2 + 1/6 = 2/3 — the classic float-drift case
    expect(fAdd(frac(1, 2), frac(1, 6))).toEqual({ num: 2, den: 3 });
    expect(fSub(frac(2, 3), frac(1, 6))).toEqual({ num: 1, den: 2 });
  });

  it('multiplies and divides', () => {
    expect(fMul(frac(2, 3), frac(3, 4))).toEqual({ num: 1, den: 2 });
    expect(fDiv(frac(1, 2), frac(1, 4))).toEqual({ num: 2, den: 1 });
    expect(() => fDiv(frac(1), frac(0))).toThrow();
  });

  it('compares, floors, ceils', () => {
    expect(fCmp(frac(1, 3), frac(1, 2))).toBe(-1);
    expect(fCmp(frac(2, 4), frac(1, 2))).toBe(0);
    expect(fFloor(frac(7, 2))).toBe(3);
    expect(fFloor(frac(-1, 2))).toBe(-1);
    expect(fCeil(frac(7, 2))).toBe(4);
    expect(fToNumber(frac(3, 4))).toBe(0.75);
    expect(fEq(frac(2, 4), frac(1, 2))).toBe(true);
  });

  it('parses decimal literals exactly', () => {
    expect(fracFromDecimal('2')).toEqual({ num: 2, den: 1 });
    expect(fracFromDecimal('1.5')).toEqual({ num: 3, den: 2 });
    expect(fracFromDecimal('0.25')).toEqual({ num: 1, den: 4 });
    expect(() => fracFromDecimal('-1')).toThrow();
    expect(() => fracFromDecimal('x')).toThrow();
  });
});
