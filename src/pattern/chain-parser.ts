/**
 * Outer-chain parser: one layer statement's expression → PatternProgram.
 *
 *   d("0 ~ 0 <3 5>") .oct(2) .sound("rubbery sub")
 *
 * The chain is parsed, never eval'd. Exactly one source call per statement;
 * methods are a fixed allowlist with typed args.
 */

import { F1, fDiv, fMul, fracFromDecimal } from './fraction';
import { parseMini } from './parser';
import { ParseError } from './types';
import type { AtomValue, PatternNode, PatternProgram, PatternSource } from './types';

const SOURCES: readonly PatternSource[] = ['n', 'd', 'note', 's'];
const METHODS = ['fast', 'slow', 'gain', 'legato', 'oct', 'sound'] as const;
type MethodName = (typeof METHODS)[number];

const DEFAULT_LEGATO = 0.9;

interface ChainToken {
  readonly type: 'ident' | 'string' | 'number' | 'dot' | 'lparen' | 'rparen';
  readonly text: string;
  /** For strings: the unquoted content. */
  readonly value: string;
  readonly col: number;
}

function tokenizeChain(src: string): ChainToken[] {
  const tokens: ChainToken[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '.') {
      tokens.push({ type: 'dot', text: '.', value: '.', col: i });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', text: '(', value: '(', col: i });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', text: ')', value: ')', col: i });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const close = src.indexOf(ch, i + 1);
      if (close === -1) throw new ParseError('unterminated string', i);
      const raw = src.slice(i, close + 1);
      tokens.push({ type: 'string', text: raw, value: src.slice(i + 1, close), col: i });
      i = close + 1;
      continue;
    }
    const num = /^-?\d+(?:\.\d+)?/.exec(src.slice(i));
    if (num) {
      tokens.push({ type: 'number', text: num[0], value: num[0], col: i });
      i += num[0].length;
      continue;
    }
    const ident = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(src.slice(i));
    if (ident) {
      tokens.push({ type: 'ident', text: ident[0], value: ident[0], col: i });
      i += ident[0].length;
      continue;
    }
    throw new ParseError(`unexpected character "${ch}"`, i);
  }
  return tokens;
}

/** Parse one statement expression into a program. Throws ParseError (col-addressed). */
export function parseProgram(code: string): PatternProgram {
  const tokens = tokenizeChain(code);
  let pos = 0;

  const peek = (): ChainToken | null => (pos < tokens.length ? tokens[pos] : null);
  const next = (what: string): ChainToken => {
    const t = peek();
    if (!t) throw new ParseError(`expected ${what} but the statement ended`, code.length);
    pos++;
    return t;
  };
  const expect = (type: ChainToken['type'], what: string): ChainToken => {
    const t = next(what);
    if (t.type !== type) throw new ParseError(`expected ${what} but found "${t.text}"`, t.col);
    return t;
  };

  // --- source call ---
  const srcTok = expect('ident', 'a source (n, d, note, or s)');
  if (!SOURCES.includes(srcTok.value as PatternSource)) {
    throw new ParseError(
      `unknown source "${srcTok.value}" — use n (scale degrees), d (chord degrees), note (letter names), or s (samples)`,
      srcTok.col,
    );
  }
  const source = srcTok.value as PatternSource;
  expect('lparen', `"(" after ${source}`);
  const patTok = expect('string', 'a quoted pattern string');
  expect('rparen', '")"');

  let pattern: PatternNode;
  try {
    pattern = parseMini(patTok.value);
  } catch (err) {
    if (err instanceof ParseError) {
      // Re-anchor the column into the full statement (inside the quotes).
      throw new ParseError(err.message, patTok.col + 1 + err.col);
    }
    throw err;
  }
  validateAtoms(pattern, source, patTok);

  // --- method chain ---
  let fast = F1;
  let gain = 1;
  let legato = DEFAULT_LEGATO;
  let oct: number | null = null;
  let soundDesc: string | null = null;

  while (peek()) {
    expect('dot', '"." or end of statement');
    const nameTok = expect('ident', 'a method name after "."');
    const name = nameTok.value as MethodName;
    if (!METHODS.includes(name)) {
      throw new ParseError(
        `unknown method ".${nameTok.value}(" — supported: ${METHODS.map((m) => `.${m}()`).join(' ')}`,
        nameTok.col,
      );
    }
    expect('lparen', `"(" after .${name}`);

    switch (name) {
      case 'fast':
      case 'slow': {
        const arg = expect('number', `a positive factor for .${name}()`);
        if (arg.text.startsWith('-')) {
          throw new ParseError(`.${name}() factor must be positive`, arg.col);
        }
        const f = fracFromDecimal(arg.text);
        if (f.num === 0) throw new ParseError(`.${name}() factor must be positive`, arg.col);
        fast = name === 'fast' ? fMul(fast, f) : fDiv(fast, f);
        break;
      }
      case 'gain': {
        const arg = expect('number', 'a gain 0..2 for .gain()');
        const v = parseFloat(arg.text);
        if (!(v >= 0 && v <= 2)) throw new ParseError('.gain() must be between 0 and 2', arg.col);
        gain = v;
        break;
      }
      case 'legato': {
        const arg = expect('number', 'a fraction 0.05..1 for .legato()');
        const v = parseFloat(arg.text);
        if (!(v >= 0.05 && v <= 1)) {
          throw new ParseError('.legato() must be between 0.05 and 1', arg.col);
        }
        legato = v;
        break;
      }
      case 'oct': {
        if (source === 's') {
          throw new ParseError('.oct() applies to degree layers (n, d), not s()', nameTok.col);
        }
        if (source === 'note') {
          throw new ParseError(
            '.oct() applies to degree layers (n, d) — note() names carry their own octave (c2, c4, …)',
            nameTok.col,
          );
        }
        const arg = expect('number', 'a home octave for .oct()');
        if (arg.text.includes('.') || arg.text.startsWith('-')) {
          throw new ParseError('.oct() takes a whole octave 0-7 (2 = sub bass, 4 = middle)', arg.col);
        }
        const v = parseInt(arg.text, 10);
        if (v < 0 || v > 7) {
          throw new ParseError('.oct() takes a whole octave 0-7 (2 = sub bass, 4 = middle)', arg.col);
        }
        oct = v;
        break;
      }
      case 'sound': {
        if (source === 's') {
          throw new ParseError(
            '.sound() applies to synth layers (n, d, note) — sample layers pick sounds by name (s("bd sd"))',
            nameTok.col,
          );
        }
        const arg = expect('string', 'a quoted description for .sound()');
        if (arg.value.trim().length === 0) {
          throw new ParseError('.sound() description is empty', arg.col);
        }
        soundDesc = arg.value.trim();
        break;
      }
    }
    expect('rparen', `")" closing .${name}(`);
  }

  return { source, pattern, fast, gain, legato, oct, soundDesc };
}

/** Every atom must match the source: numbers for n/d, names for note/s. */
function validateAtoms(node: PatternNode, source: PatternSource, patTok: ChainToken): void {
  const wantNumbers = source === 'n' || source === 'd';
  const visit = (n: PatternNode): void => {
    switch (n.kind) {
      case 'atom':
        checkAtom(n.value, wantNumbers, source, patTok);
        return;
      case 'seq':
        n.items.forEach((i) => visit(i.node));
        return;
      case 'stack':
      case 'alt':
        n.items.forEach(visit);
        return;
      case 'fast':
      case 'euclid':
        visit(n.child);
        return;
      case 'rest':
        return;
    }
  };
  visit(node);
}

function checkAtom(
  value: AtomValue,
  wantNumbers: boolean,
  source: PatternSource,
  patTok: ChainToken,
): void {
  if (wantNumbers && value.type !== 'number') {
    throw new ParseError(
      `${source}() patterns use numeric degrees — got "${value.type === 'name' ? value.name : ''}"`,
      patTok.col,
    );
  }
  if (!wantNumbers && value.type !== 'name') {
    throw new ParseError(
      `${source}() patterns use names — got a number (did you mean n() or d()?)`,
      patTok.col,
    );
  }
  if (value.type === 'name' && value.index !== undefined && source !== 's') {
    throw new ParseError(':index picks are for sample layers (s())', patTok.col);
  }
}
