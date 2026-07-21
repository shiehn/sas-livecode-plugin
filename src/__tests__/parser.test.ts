import { parseMini, bjorklund } from '../pattern/parser';
import { ParseError } from '../pattern/types';
import type { PatternNode } from '../pattern/types';

const atom = (n: number): PatternNode => ({ kind: 'atom', value: { type: 'number', n } });
const name = (nm: string, index?: number): PatternNode => ({
  kind: 'atom',
  value: index === undefined ? { type: 'name', name: nm } : { type: 'name', name: nm, index },
});

describe('parseMini — golden ASTs', () => {
  it('single atom fills the cycle (unwrapped)', () => {
    expect(parseMini('0')).toEqual(atom(0));
    expect(parseMini('bd')).toEqual(name('bd'));
  });

  it('sequence of three', () => {
    expect(parseMini('0 1 2')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(0), weight: 1 },
        { node: atom(1), weight: 1 },
        { node: atom(2), weight: 1 },
      ],
    });
  });

  it('rest', () => {
    expect(parseMini('0 ~')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(0), weight: 1 },
        { node: { kind: 'rest' }, weight: 1 },
      ],
    });
  });

  it('subdivision nests a sequence into one slot', () => {
    expect(parseMini('0 [1 2]')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(0), weight: 1 },
        {
          node: {
            kind: 'seq',
            items: [
              { node: atom(1), weight: 1 },
              { node: atom(2), weight: 1 },
            ],
          },
          weight: 1,
        },
      ],
    });
  });

  it('comma inside brackets stacks', () => {
    expect(parseMini('[0,2,4]')).toEqual({
      kind: 'stack',
      items: [atom(0), atom(2), atom(4)],
    });
  });

  it('alternation', () => {
    expect(parseMini('<0 3>')).toEqual({ kind: 'alt', items: [atom(0), atom(3)] });
  });

  it('alternation with @ persists an alternative for n cycles', () => {
    expect(parseMini('<0@2 3>')).toEqual({ kind: 'alt', items: [atom(0), atom(0), atom(3)] });
  });

  it('star wraps in fast', () => {
    expect(parseMini('bd*2')).toEqual({
      kind: 'fast',
      factor: { num: 2, den: 1 },
      child: name('bd'),
    });
    expect(parseMini('bd*1.5')).toEqual({
      kind: 'fast',
      factor: { num: 3, den: 2 },
      child: name('bd'),
    });
  });

  it('replicate expands into repeated steps', () => {
    expect(parseMini('0!3 1')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(0), weight: 1 },
        { node: atom(0), weight: 1 },
        { node: atom(0), weight: 1 },
        { node: atom(1), weight: 1 },
      ],
    });
    // bare postfix ! doubles
    expect(parseMini('0! 1')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(0), weight: 1 },
        { node: atom(0), weight: 1 },
        { node: atom(1), weight: 1 },
      ],
    });
  });

  it('standalone ! copies the previous step', () => {
    expect(parseMini('bd ! !')).toEqual({
      kind: 'seq',
      items: [
        { node: name('bd'), weight: 1 },
        { node: name('bd'), weight: 1 },
        { node: name('bd'), weight: 1 },
      ],
    });
  });

  it('elongate sets slot weight', () => {
    expect(parseMini('0@3 1')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(0), weight: 3 },
        { node: atom(1), weight: 1 },
      ],
    });
  });

  it('euclid with and without rotation', () => {
    expect(parseMini('bd(3,8)')).toEqual({
      kind: 'euclid',
      k: 3,
      n: 8,
      rot: 0,
      child: name('bd'),
    });
    expect(parseMini('bd(3,8,2)')).toEqual({
      kind: 'euclid',
      k: 3,
      n: 8,
      rot: 2,
      child: name('bd'),
    });
  });

  it('sample index picks', () => {
    expect(parseMini('bd:2')).toEqual(name('bd', 2));
  });

  it('hyphenated and note-style names tokenize as single words', () => {
    expect(parseMini('hat-closed')).toEqual(name('hat-closed'));
    expect(parseMini('c4 eb3 f#5')).toEqual({
      kind: 'seq',
      items: [
        { node: name('c4'), weight: 1 },
        { node: name('eb3'), weight: 1 },
        { node: name('f#5'), weight: 1 },
      ],
    });
  });

  it('negative degrees parse as atoms', () => {
    expect(parseMini('-1 0')).toEqual({
      kind: 'seq',
      items: [
        { node: atom(-1), weight: 1 },
        { node: atom(0), weight: 1 },
      ],
    });
  });
});

describe('parseMini — errors carry positions', () => {
  const errAt = (src: string, colMatcher?: number): ParseError => {
    try {
      parseMini(src);
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      const pe = e as ParseError;
      if (colMatcher !== undefined) expect(pe.col).toBe(colMatcher);
      return pe;
    }
    throw new Error(`expected "${src}" to fail`);
  };

  it('empty pattern', () => {
    errAt('');
    errAt('   ');
  });

  it('unclosed bracket / angle', () => {
    expect(errAt('[0 1').message).toMatch(/expected "]"/);
    expect(errAt('<0 1').message).toMatch(/unclosed "<"/);
  });

  it('unexpected close', () => {
    expect(errAt('0 ]', 2).message).toMatch(/unexpected/);
  });

  it('float degree rejected with position', () => {
    expect(errAt('0.5', 0).message).toMatch(/whole numbers/);
  });

  it('euclid k > n rejected', () => {
    expect(errAt('bd(4,3)').message).toMatch(/cannot exceed/);
  });

  it('negative star factor rejected', () => {
    expect(errAt('bd*-1').message).toMatch(/positive/);
  });

  it('leading ! has nothing to repeat', () => {
    expect(errAt('! bd', 0).message).toMatch(/no previous step/);
  });

  it('empty alternation', () => {
    expect(errAt('<>').message).toMatch(/empty "<>"/);
  });

  it('stray character', () => {
    expect(errAt('bd %', 3).message).toMatch(/unexpected character/);
  });
});

describe('bjorklund', () => {
  const pat = (k: number, n: number): string =>
    bjorklund(k, n)
      .map((b) => (b ? 'x' : '.'))
      .join('');

  it('distributes canonically', () => {
    expect(pat(3, 8)).toBe('x..x..x.');
    expect(pat(2, 4)).toBe('x.x.');
    expect(pat(5, 8)).toBe('x.xx.xx.');
    expect(pat(4, 4)).toBe('xxxx');
    expect(pat(0, 4)).toBe('....');
  });
});
