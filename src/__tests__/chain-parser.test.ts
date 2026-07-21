import { parseProgram } from '../pattern/chain-parser';
import { ParseError } from '../pattern/types';

describe('parseProgram', () => {
  it('parses a bare source', () => {
    const p = parseProgram('d("0 1 2 3")');
    expect(p.source).toBe('d');
    expect(p.fast).toEqual({ num: 1, den: 1 });
    expect(p.gain).toBe(1);
    expect(p.legato).toBe(0.9);
    expect(p.oct).toBeNull();
    expect(p.soundDesc).toBeNull();
    expect(p.pattern.kind).toBe('seq');
  });

  it('parses a full chain across whitespace/newlines', () => {
    const p = parseProgram('d("0 ~ 0 <3 5>")\n  .oct(2)\n  .gain(0.7)\n  .sound("rubbery sub")');
    expect(p.oct).toBe(2);
    expect(p.gain).toBe(0.7);
    expect(p.soundDesc).toBe('rubbery sub');
  });

  it('accepts single-quoted strings', () => {
    const p = parseProgram("s('bd sd')");
    expect(p.source).toBe('s');
  });

  it('composes fast and slow multiplicatively', () => {
    expect(parseProgram('n("0") .fast(2) .slow(4)').fast).toEqual({ num: 1, den: 2 });
    expect(parseProgram('n("0") .fast(1.5)').fast).toEqual({ num: 3, den: 2 });
  });

  it('parses legato', () => {
    expect(parseProgram('n("0") .legato(0.5)').legato).toBe(0.5);
  });

  const errOf = (src: string): ParseError => {
    try {
      parseProgram(src);
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      return e as ParseError;
    }
    throw new Error(`expected "${src}" to fail`);
  };

  it('rejects unknown sources with guidance', () => {
    expect(errOf('x("0")').message).toMatch(/unknown source "x"/);
  });

  it('rejects unknown methods with the allowlist', () => {
    expect(errOf('n("0") .reverb(1)').message).toMatch(/unknown method "\.reverb/);
    expect(errOf('n("0") .reverb(1)').message).toMatch(/\.sound\(\)/);
  });

  it('re-anchors mini-notation error columns into the statement', () => {
    // the bad token is inside the quotes at statement col 3 (n( + quote)
    const err = errOf('n("0 %")');
    expect(err.message).toMatch(/unexpected character/);
    expect(err.col).toBe(3 + 2); // 'n("' is 3 chars, '0 ' is 2 more
  });

  it('rejects .sound and .oct where they do not apply', () => {
    expect(errOf('s("bd") .sound("x")').message).toMatch(/applies to synth layers/);
    expect(errOf('s("bd") .oct(1)').message).toMatch(/applies to degree layers/);
    expect(errOf('note("c4") .oct(2)').message).toMatch(/carry their own octave/);
  });

  it('rejects out-of-range args', () => {
    expect(errOf('n("0") .gain(3)').message).toMatch(/between 0 and 2/);
    expect(errOf('n("0") .legato(0)').message).toMatch(/between 0.05 and 1/);
    expect(errOf('n("0") .oct(9)').message).toMatch(/octave 0-7/);
    expect(errOf('n("0") .fast(0)').message).toMatch(/positive/);
    expect(errOf('n("0") .sound("")').message).toMatch(/empty/);
  });

  it('rejects atom/source mismatches', () => {
    expect(errOf('n("bd")').message).toMatch(/numeric degrees/);
    expect(errOf('s("0 1")').message).toMatch(/use names/);
    expect(errOf('note("0")').message).toMatch(/use names/);
    expect(errOf('n("0:2")').message).toMatch(/unexpected ":"/);
    expect(errOf('note("c4:2")').message).toMatch(/sample layers/);
  });

  it('rejects trailing garbage and unterminated strings', () => {
    expect(errOf('n("0") extra').message).toMatch(/expected "\."/);
    expect(errOf('n("0').message).toMatch(/unterminated string/);
  });
});
