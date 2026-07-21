/**
 * CodeMirror 6 language support for the livecode doc: stream-parser
 * highlighting, `//` comment tokens (enables Cmd+/ toggleComment), and a
 * context-aware completion source (methods after '.', drum names inside
 * s("…"), source templates at a statement start).
 */

import { StreamLanguage } from '@codemirror/language';
import type { CompletionContext, CompletionResult, Completion } from '@codemirror/autocomplete';

const SOURCES = new Set(['n', 'd', 'note', 's']);
const METHODS: Array<{ label: string; detail: string }> = [
  { label: 'fast', detail: '(k) speed up the cycle' },
  { label: 'slow', detail: '(k) stretch over k bars' },
  { label: 'gain', detail: '(0..2) note velocity' },
  { label: 'legato', detail: '(0.05..1) gate length' },
  { label: 'oct', detail: '(0-7) home octave — 2 = sub bass' },
  { label: 'sound', detail: '("description") semantic Surge preset' },
];

/** Curated short drum vocabulary (always offered; pack roles appended live). */
export const DRUM_SHORT_NAMES = [
  'bd', 'sd', 'hh', 'oh', 'cp', 'rim', 'lt', 'mt', 'ht', 'cr', 'rd', 'sh', 'perc',
];

interface StreamState {
  /** Open quote char inside the current line, or null. */
  quote: string | null;
}

export const livecodeLanguage = StreamLanguage.define<StreamState>({
  name: 'livecode',
  startState: () => ({ quote: null }),
  token(stream, state) {
    if (state.quote) {
      // Inside a string: consume to the closing quote (strings never span lines).
      while (!stream.eol()) {
        if (stream.next() === state.quote) {
          state.quote = null;
          return 'string';
        }
      }
      state.quote = null; // unterminated — recover at EOL
      return 'string';
    }

    if (stream.sol()) {
      // Whole-line comment (incl. commented-out layers).
      if (stream.match(/^\s*\/\/.*$/)) return 'comment';
      // Layer label: `name:` or `$:` at line start.
      if (stream.match(/^\s*(?:[a-zA-Z_][\w-]*|\$):/)) return 'labelName';
    }

    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }

    const ch = stream.peek();
    if (ch === '"' || ch === "'") {
      state.quote = stream.next() as string;
      // Consume what fits on this call; the state carries into the next token.
      while (!stream.eol()) {
        if (stream.next() === state.quote) {
          state.quote = null;
          break;
        }
      }
      return 'string';
    }

    if (stream.match(/^\.[a-zA-Z_]\w*/)) return 'propertyName';
    if (stream.match(/^-?\d+(?:\.\d+)?/)) return 'number';
    const word = stream.match(/^[a-zA-Z_][\w-]*/);
    if (word) {
      const text = Array.isArray(word) ? word[0] : stream.current();
      return SOURCES.has(text) ? 'keyword' : 'variableName';
    }
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '//' },
  },
});

/** Completions: drum names in s("…"), methods after '.', sources at line start. */
export function livecodeCompletionSource(
  getDrumNames: () => readonly string[],
): (context: CompletionContext) => CompletionResult | null {
  return (context) => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);

    // Inside an s("...") string → drum vocabulary + discovered pack roles.
    if (/s\(\s*["'][^"']*$/.test(before)) {
      const word = context.matchBefore(/[\w:-]*/);
      const seen = new Set<string>();
      const options: Completion[] = [];
      for (const name of [...DRUM_SHORT_NAMES, ...getDrumNames()]) {
        if (seen.has(name)) continue;
        seen.add(name);
        options.push({ label: name, type: 'constant' });
      }
      return { from: word ? word.from : context.pos, options, validFor: /^[\w:-]*$/ };
    }

    // After a '.' → method names.
    const dot = context.matchBefore(/\.\w*/);
    if (dot) {
      return {
        from: dot.from + 1,
        options: METHODS.map((m) => ({
          label: m.label,
          detail: m.detail,
          type: 'method',
          apply: `${m.label}()`,
        })),
        validFor: /^\w*$/,
      };
    }

    // Right after a layer label → source templates.
    if (/^\s*(?:[a-zA-Z_][\w-]*|\$):\s*\w*$/.test(before)) {
      const word = context.matchBefore(/\w*/);
      return {
        from: word ? word.from : context.pos,
        options: [
          { label: 'd', detail: '("0 2 4") chord degrees — follows the chords', apply: 'd("")' },
          { label: 'n', detail: '("0 2 4") scale degrees in the key', apply: 'n("")' },
          { label: 's', detail: '("bd sd hh") drum samples', apply: 's("")' },
          { label: 'note', detail: '("c4 eb4") letter names (snapped to key)', apply: 'note("")' },
        ],
        validFor: /^\w*$/,
      };
    }

    return null;
  };
}
