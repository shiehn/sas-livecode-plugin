import { evaluateProgram, query } from '../pattern/evaluate';
import { F0, frac } from '../pattern/fraction';
import type { Fraction } from '../pattern/fraction';
import { parseMini } from '../pattern/parser';
import { parseProgram } from '../pattern/chain-parser';
import type { PatternEvent } from '../pattern/types';

/** Compact event view: [start, dur, value] with fractions as "num/den". */
const show = (evs: PatternEvent[]): Array<[string, string, string | number]> =>
  evs.map((e) => [
    fmt(e.start),
    fmt(e.dur),
    e.value.type === 'number'
      ? e.value.n
      : e.value.index !== undefined
        ? `${e.value.name}:${e.value.index}`
        : e.value.name,
  ]);

const fmt = (f: Fraction): string => `${f.num}/${f.den}`;

const evalMini = (src: string, bars = 1): PatternEvent[] =>
  query(parseMini(src), F0, frac(bars));

describe('query — timing', () => {
  it('sequence divides the cycle equally', () => {
    expect(show(evalMini('0 1 2'))).toEqual([
      ['0/1', '1/3', 0],
      ['1/3', '1/3', 1],
      ['2/3', '1/3', 2],
    ]);
  });

  it('single atom fills the whole cycle', () => {
    expect(show(evalMini('0'))).toEqual([['0/1', '1/1', 0]]);
  });

  it('rests occupy time but emit nothing', () => {
    expect(show(evalMini('0 ~ 1 ~'))).toEqual([
      ['0/1', '1/4', 0],
      ['1/2', '1/4', 1],
    ]);
  });

  it('subdivision nests into exact sixths', () => {
    // second half slot holds a triplet → onsets at 1/2, 2/3, 5/6, dur 1/6
    expect(show(evalMini('9 [0 1 2]'))).toEqual([
      ['0/1', '1/2', 9],
      ['1/2', '1/6', 0],
      ['2/3', '1/6', 1],
      ['5/6', '1/6', 2],
    ]);
  });

  it('stack plays simultaneously', () => {
    expect(show(evalMini('[0,2,4]'))).toEqual([
      ['0/1', '1/1', 0],
      ['0/1', '1/1', 2],
      ['0/1', '1/1', 4],
    ]);
  });

  it('star repeats within the slot', () => {
    expect(show(evalMini('0*2 1'))).toEqual([
      ['0/1', '1/4', 0],
      ['1/4', '1/4', 0],
      ['1/2', '1/2', 1],
    ]);
  });

  it('elongate weights the slot', () => {
    expect(show(evalMini('0@3 1'))).toEqual([
      ['0/1', '3/4', 0],
      ['3/4', '1/4', 1],
    ]);
  });

  it('replicate occupies distinct slots', () => {
    expect(show(evalMini('0!3 1'))).toEqual([
      ['0/1', '1/4', 0],
      ['1/4', '1/4', 0],
      ['1/2', '1/4', 0],
      ['3/4', '1/4', 1],
    ]);
  });

  it('euclid places onsets on Bjorklund slots', () => {
    expect(show(evalMini('bd(3,8)'))).toEqual([
      ['0/1', '1/8', 'bd'],
      ['3/8', '1/8', 'bd'],
      ['3/4', '1/8', 'bd'],
    ]);
  });

  it('euclid rotation shifts the onset pattern', () => {
    // (3,8) = x..x..x. ; rot 2 starts reading from slot 2 → .x..x.x.
    expect(show(evalMini('bd(3,8,2)'))).toEqual([
      ['1/8', '1/8', 'bd'],
      ['1/2', '1/8', 'bd'],
      ['3/4', '1/8', 'bd'],
    ]);
  });

  it('quintillo euclid matches Tidal (5,8)', () => {
    expect(show(evalMini('bd(5,8)'))).toEqual([
      ['0/1', '1/8', 'bd'],
      ['1/4', '1/8', 'bd'],
      ['3/8', '1/8', 'bd'],
      ['5/8', '1/8', 'bd'],
      ['3/4', '1/8', 'bd'],
    ]);
  });

  it('alternation picks per cycle (per bar)', () => {
    expect(show(evalMini('<0 3>', 4))).toEqual([
      ['0/1', '1/1', 0],
      ['1/1', '1/1', 3],
      ['2/1', '1/1', 0],
      ['3/1', '1/1', 3],
    ]);
  });

  it('alternation inside a sequence slot still sees the global cycle', () => {
    expect(show(evalMini('9 <0 3>', 2))).toEqual([
      ['0/1', '1/2', 9],
      ['1/2', '1/2', 0],
      ['1/1', '1/2', 9],
      ['3/2', '1/2', 3],
    ]);
  });

  it('star on an alternation advances it within the bar', () => {
    expect(show(evalMini('<0 3>*2', 2))).toEqual([
      ['0/1', '1/2', 0],
      ['1/2', '1/2', 3],
      ['1/1', '1/2', 0],
      ['3/2', '1/2', 3],
    ]);
  });

  it('sample indices survive evaluation', () => {
    expect(show(evalMini('bd:2 bd'))).toEqual([
      ['0/1', '1/2', 'bd:2'],
      ['1/2', '1/2', 'bd'],
    ]);
  });
});

describe('evaluateProgram — cycle↔bar mapping with .fast/.slow', () => {
  it('a scene of N bars runs N cycles', () => {
    const p = parseProgram('n("0 1")');
    expect(show(evaluateProgram(p, 2))).toEqual([
      ['0/1', '1/2', 0],
      ['1/2', '1/2', 1],
      ['1/1', '1/2', 0],
      ['3/2', '1/2', 1],
    ]);
  });

  it('.slow(2) spans two bars', () => {
    const p = parseProgram('n("0 1") .slow(2)');
    expect(show(evaluateProgram(p, 2))).toEqual([
      ['0/1', '1/1', 0],
      ['1/1', '1/1', 1],
    ]);
  });

  it('.fast(2) doubles the cycle rate', () => {
    const p = parseProgram('n("0 1") .fast(2)');
    expect(show(evaluateProgram(p, 1))).toEqual([
      ['0/1', '1/4', 0],
      ['1/4', '1/4', 1],
      ['1/2', '1/4', 0],
      ['3/4', '1/4', 1],
    ]);
  });

  it('.slow(2) alternation follows two-bar harmonic rhythm', () => {
    const p = parseProgram('n("<0 3>") .slow(2)');
    expect(show(evaluateProgram(p, 4))).toEqual([
      ['0/1', '2/1', 0],
      ['2/1', '2/1', 3],
    ]);
  });

  it('rejects non-positive bars', () => {
    const p = parseProgram('n("0")');
    expect(() => evaluateProgram(p, 0)).toThrow();
    expect(() => evaluateProgram(p, 1.5)).toThrow();
  });
});
