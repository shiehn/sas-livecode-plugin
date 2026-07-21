/**
 * Mini-notation tokenizer. Positions are 0-based columns within the pattern
 * string so ParseErrors can point at the offending character.
 */

import { ParseError } from './types';

export type TokenType =
  | 'word'
  | 'number'
  | 'tilde'
  | 'lbrack'
  | 'rbrack'
  | 'langle'
  | 'rangle'
  | 'comma'
  | 'star'
  | 'bang'
  | 'at'
  | 'lparen'
  | 'rparen'
  | 'colon';

export interface Token {
  readonly type: TokenType;
  readonly text: string;
  readonly col: number;
}

const PUNCT: Record<string, TokenType> = {
  '~': 'tilde',
  '[': 'lbrack',
  ']': 'rbrack',
  '<': 'langle',
  '>': 'rangle',
  ',': 'comma',
  '*': 'star',
  '!': 'bang',
  '@': 'at',
  '(': 'lparen',
  ')': 'rparen',
  ':': 'colon',
};

// Words: sample roles ("bd", "hat-closed"), note names ("c4", "eb3", "f#5").
// Letter start, then letters/digits/#/'/- (hyphen for role folder names).
const WORD_RE = /^[a-zA-Z][a-zA-Z0-9#'-]*/;
// Numbers: optional leading minus, digits, optional decimal part.
const NUMBER_RE = /^-?\d+(?:\.\d+)?/;

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const punct = PUNCT[ch];
    if (punct) {
      tokens.push({ type: punct, text: ch, col: i });
      i++;
      continue;
    }
    const rest = src.slice(i);
    const num = NUMBER_RE.exec(rest);
    if (num) {
      tokens.push({ type: 'number', text: num[0], col: i });
      i += num[0].length;
      continue;
    }
    const word = WORD_RE.exec(rest);
    if (word) {
      tokens.push({ type: 'word', text: word[0], col: i });
      i += word[0].length;
      continue;
    }
    throw new ParseError(`unexpected character "${ch}"`, i);
  }
  return tokens;
}
