/**
 * Mini-notation parser: token stream → PatternNode AST.
 *
 * Grammar (v1 tier):
 *   pattern    := sequence EOF
 *   sequence   := element+                       (whitespace separated)
 *   element    := '!'                            (copy previous item)
 *              | term
 *   term       := factor postfix*                ('@n' weight / '!n' replicate end the term)
 *   factor     := '~' | atom | '[' groups ']' | '<' alternatives '>'
 *   groups     := sequence (',' sequence)*       (1 → subdivision, 2+ → stack)
 *   alternatives := element+                     ('@n' / '!n' expand to n copies)
 *   postfix    := '*' number                     (fast within slot)
 *              | '(' int ',' int (',' int)? ')'  (euclid k,n[,rot])
 *   atom       := int | word (':' int)?
 */

import { fracFromDecimal } from './fraction';
import type { Fraction } from './fraction';
import { ParseError } from './types';
import type { AtomValue, PatternNode, WeightedItem } from './types';
import { tokenize } from './tokenizer';
import type { Token, TokenType } from './tokenizer';

interface ParsedTerm {
  node: PatternNode;
  weight: number;
  replicate: number;
}

class Parser {
  private pos = 0;
  /** End column of the last consumed token — adjacency check for postfix '!'. */
  private lastEnd = -1;

  constructor(
    private readonly tokens: Token[],
    private readonly srcLength: number,
  ) {}

  private peek(): Token | null {
    return this.pos < this.tokens.length ? this.tokens[this.pos] : null;
  }

  private next(): Token {
    const t = this.peek();
    if (!t) throw new ParseError('unexpected end of pattern', this.srcLength);
    this.pos++;
    this.lastEnd = t.col + t.text.length;
    return t;
  }

  private expect(type: TokenType, what: string): Token {
    const t = this.peek();
    if (!t || t.type !== type) {
      throw new ParseError(
        `expected ${what}${t ? ` but found "${t.text}"` : ''}`,
        t ? t.col : this.srcLength,
      );
    }
    this.pos++;
    return t;
  }

  parsePattern(): PatternNode {
    const items = this.parseSequence(new Set<TokenType>());
    const t = this.peek();
    if (t) throw new ParseError(`unexpected "${t.text}"`, t.col);
    return seqOrSingle(items);
  }

  /** Parse elements until EOF or a stop token (not consumed). */
  private parseSequence(stop: Set<TokenType>): WeightedItem[] {
    const items: WeightedItem[] = [];
    for (;;) {
      const t = this.peek();
      if (!t || stop.has(t.type)) break;
      if (t.type === 'bang') {
        // Standalone '!' — copy the previous item once more ("bd ! !" = 3x).
        this.next();
        const prev = items[items.length - 1];
        if (!prev) throw new ParseError('"!" has no previous step to repeat', t.col);
        items.push({ node: prev.node, weight: prev.weight });
        continue;
      }
      const term = this.parseTerm();
      for (let i = 0; i < term.replicate; i++) {
        items.push({ node: term.node, weight: term.weight });
      }
    }
    if (items.length === 0) {
      const t = this.peek();
      throw new ParseError('empty pattern', t ? t.col : 0);
    }
    return items;
  }

  private parseTerm(): ParsedTerm {
    let node = this.parseFactor();
    let weight = 1;
    let replicate = 1;
    for (;;) {
      const t = this.peek();
      if (!t) break;
      if (t.type === 'star') {
        this.next();
        node = { kind: 'fast', factor: this.parsePositiveFactor(), child: node };
      } else if (t.type === 'lparen') {
        node = this.parseEuclid(node);
      } else if (t.type === 'at') {
        this.next();
        weight = this.parseIntArg('a weight after "@"', 1);
      } else if (t.type === 'bang' && t.col === this.lastEnd) {
        // Postfix '!n' (or bare '!' meaning 2) — replicate the step. Only
        // ADJACENT '!' is a postfix ("bd!3"); a spaced "!" is the standalone
        // copy-previous element handled by the sequence loop ("bd ! !").
        const bang = this.next();
        const n = this.peek();
        if (n && n.type === 'number' && n.col === bang.col + 1) {
          this.next();
          replicate = parseIntToken(n, 'a replicate count after "!"', 2);
        } else {
          replicate = 2;
        }
      } else {
        break;
      }
    }
    return { node, weight, replicate };
  }

  private parseFactor(): PatternNode {
    const t = this.next();
    switch (t.type) {
      case 'tilde':
        return { kind: 'rest' };
      case 'lbrack':
        return this.parseGroup();
      case 'langle':
        return this.parseAlternation(t);
      case 'number':
        return { kind: 'atom', value: numberAtom(t) };
      case 'word':
        return { kind: 'atom', value: this.parseNameAtom(t) };
      default:
        throw new ParseError(`unexpected "${t.text}"`, t.col);
    }
  }

  /** After '[': sequences split by ',' — one → subdivision, many → stack. */
  private parseGroup(): PatternNode {
    const stop = new Set<TokenType>(['rbrack', 'comma']);
    const layers: PatternNode[] = [];
    for (;;) {
      layers.push(seqOrSingle(this.parseSequence(stop)));
      const t = this.peek();
      if (t && t.type === 'comma') {
        this.next();
        continue;
      }
      break;
    }
    this.expect('rbrack', '"]"');
    return layers.length === 1 ? layers[0] : { kind: 'stack', items: layers };
  }

  /** After '<': alternatives until '>'. '@n'/'!n' expand to n copies. */
  private parseAlternation(open: Token): PatternNode {
    const stop = new Set<TokenType>(['rangle']);
    const items = this.parseSequenceForAlt(stop, open);
    this.expect('rangle', '">"');
    return { kind: 'alt', items };
  }

  private parseSequenceForAlt(stop: Set<TokenType>, open: Token): PatternNode[] {
    const out: PatternNode[] = [];
    for (;;) {
      const t = this.peek();
      if (!t) throw new ParseError('unclosed "<"', open.col);
      if (stop.has(t.type)) break;
      if (t.type === 'bang') {
        this.next();
        const prev = out[out.length - 1];
        if (!prev) throw new ParseError('"!" has no previous step to repeat', t.col);
        out.push(prev);
        continue;
      }
      const term = this.parseTerm();
      // Inside <>, both @n (persist n cycles) and !n (replicate) mean
      // "this alternative occupies n consecutive cycles".
      const copies = Math.max(term.weight, 1) * Math.max(term.replicate, 1);
      for (let i = 0; i < copies; i++) out.push(term.node);
    }
    if (out.length === 0) throw new ParseError('empty "<>"', open.col);
    return out;
  }

  private parseEuclid(child: PatternNode): PatternNode {
    this.expect('lparen', '"("');
    const k = this.parseIntArg('euclid onset count', 0);
    this.expect('comma', '"," between euclid arguments');
    const nTok = this.peek();
    const n = this.parseIntArg('euclid slot count', 1);
    let rot = 0;
    const t = this.peek();
    if (t && t.type === 'comma') {
      this.next();
      rot = this.parseIntArg('euclid rotation', undefined, true);
    }
    this.expect('rparen', '")"');
    if (k > n) {
      throw new ParseError(
        `euclid onsets (${k}) cannot exceed slots (${n})`,
        nTok ? nTok.col : this.srcLength,
      );
    }
    return { kind: 'euclid', k, n, rot, child };
  }

  private parsePositiveFactor(): Fraction {
    const t = this.expect('number', 'a factor after "*"');
    if (t.text.startsWith('-')) throw new ParseError('"*" factor must be positive', t.col);
    const f = fracFromDecimal(t.text);
    if (f.num === 0) throw new ParseError('"*" factor must be positive', t.col);
    return f;
  }

  private parseIntArg(what: string, min?: number, allowNegative = false): number {
    const t = this.expect('number', what);
    return parseIntToken(t, what, min, allowNegative);
  }

  private parseNameAtom(word: Token): AtomValue {
    const t = this.peek();
    if (t && t.type === 'colon') {
      this.next();
      const idx = this.expect('number', 'a sample index after ":"');
      const index = parseIntToken(idx, 'a sample index after ":"', 0);
      return { type: 'name', name: word.text, index };
    }
    return { type: 'name', name: word.text };
  }
}

function numberAtom(t: Token): AtomValue {
  if (t.text.includes('.')) {
    throw new ParseError('degrees must be whole numbers', t.col);
  }
  return { type: 'number', n: parseInt(t.text, 10) };
}

function parseIntToken(t: Token, what: string, min?: number, allowNegative = false): number {
  if (t.text.includes('.')) throw new ParseError(`${what} must be a whole number`, t.col);
  const v = parseInt(t.text, 10);
  if (!allowNegative && v < 0) throw new ParseError(`${what} must not be negative`, t.col);
  if (min !== undefined && v < min) throw new ParseError(`${what} must be at least ${min}`, t.col);
  return v;
}

function seqOrSingle(items: WeightedItem[]): PatternNode {
  if (items.length === 1 && items[0].weight === 1) return items[0].node;
  return { kind: 'seq', items };
}

/** Parse a mini-notation pattern string into an AST. */
export function parseMini(src: string): PatternNode {
  const tokens = tokenize(src);
  const parser = new Parser(tokens, src.length);
  return parser.parsePattern();
}

/**
 * Euclidean (Bjorklund) onset distribution: k onsets over n slots. The
 * classic bucket-merge algorithm — matches Tidal/Strudel output (e.g.
 * (3,8) → x..x..x., (5,8) → x.xx.xx.), which a Bresenham variant does not.
 */
export function bjorklund(k: number, n: number): boolean[] {
  if (n <= 0) return [];
  if (k <= 0) return new Array<boolean>(n).fill(false);
  if (k >= n) return new Array<boolean>(n).fill(true);
  let groups: number[][] = Array.from({ length: k }, () => [1]);
  let remainders: number[][] = Array.from({ length: n - k }, () => [0]);
  while (remainders.length > 1) {
    const take = Math.min(groups.length, remainders.length);
    const merged: number[][] = [];
    for (let i = 0; i < take; i++) merged.push([...groups[i], ...remainders[i]]);
    const leftoverGroups = groups.slice(take);
    remainders = leftoverGroups.length > 0 ? leftoverGroups : remainders.slice(take);
    groups = merged;
  }
  return [...groups, ...remainders].flat().map((bit) => bit === 1);
}
