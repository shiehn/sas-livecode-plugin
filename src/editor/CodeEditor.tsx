/**
 * CodeEditor — the CM6 mount for the scene's livecode doc.
 *
 * Uncontrolled at the keystroke level (CM owns the buffer); the panel gets
 * onChange per edit and can push external replacements (scene switch,
 * auto-name rewrite) by changing `value` — a dispatch happens only when the
 * incoming value differs from the buffer, so the echo of onChange is a no-op.
 * Parse errors arrive as {line, col} rows and render as lint squiggles.
 */

import React, { useEffect, useMemo, useRef } from 'react';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, toggleComment } from '@codemirror/commands';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { linter, setDiagnostics } from '@codemirror/lint';
import type { Diagnostic } from '@codemirror/lint';
import type { LayerError } from '../doc-model';
import { livecodeLanguage, livecodeCompletionSource } from './livecode-language';

export interface CodeEditorProps {
  value: string;
  onChange(next: string): void;
  onApply(): void;
  errors: readonly LayerError[];
  drumNames: readonly string[];
  disabled?: boolean;
  placeholderText?: string;
}

const theme = EditorView.theme(
  {
    '&': {
      backgroundColor: 'rgba(0,0,0,0.35)',
      fontSize: '12px',
      borderRadius: '4px',
      border: '1px solid rgba(163,230,53,0.25)',
    },
    '&.cm-focused': { outline: 'none', borderColor: 'rgba(163,230,53,0.6)' },
    '.cm-content': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      caretColor: '#A3E635',
      minHeight: '72px',
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      color: 'rgba(163,230,53,0.35)',
      border: 'none',
      fontSize: '10px',
    },
    '.cm-activeLine': { backgroundColor: 'rgba(163,230,53,0.06)' },
    '.cm-cursor': { borderLeftColor: '#A3E635' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
      backgroundColor: 'rgba(163,230,53,0.18)',
    },
    '.cm-tooltip': { backgroundColor: '#1a1a2e', border: '1px solid rgba(163,230,53,0.3)' },
  },
  { dark: true },
);

export function CodeEditor(props: CodeEditorProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Latest-value refs so the one-time CM setup always calls current handlers.
  const onChangeRef = useRef(props.onChange);
  const onApplyRef = useRef(props.onApply);
  const drumNamesRef = useRef(props.drumNames);
  onChangeRef.current = props.onChange;
  onApplyRef.current = props.onApply;
  drumNamesRef.current = props.drumNames;

  const readOnly = useMemo(() => new Compartment(), []);

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const state = EditorState.create({
      doc: props.value,
      extensions: [
        lineNumbers(),
        history(),
        livecodeLanguage,
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        autocompletion({
          override: [livecodeCompletionSource(() => drumNamesRef.current)],
        }),
        linter(() => []), // diagnostics pushed externally via setDiagnostics
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              onApplyRef.current();
              return true;
            },
          },
          { key: 'Mod-/', run: toggleComment },
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
        placeholder(props.placeholderText ?? 'kick: s("bd*4")'),
        readOnly.of(EditorState.readOnly.of(Boolean(props.disabled))),
        EditorView.lineWrapping,
        theme,
      ],
    });
    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount once — value/error/disabled changes are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External value replacement (scene switch, $:-rewrite).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== props.value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: props.value } });
    }
  }, [props.value]);

  // Parse errors → lint squiggles.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const diagnostics: Diagnostic[] = [];
    for (const err of props.errors) {
      const lineNumber = Math.min(Math.max(err.line + 1, 1), doc.lines);
      const line = doc.line(lineNumber);
      const from = Math.min(line.from + Math.max(err.col, 0), line.to);
      const to = Math.min(Math.max(from + 1, from), line.to) || from + 1;
      diagnostics.push({
        from,
        to: Math.max(to, Math.min(from + 1, doc.length)),
        severity: 'error',
        message: err.name ? `${err.name}: ${err.message}` : err.message,
      });
    }
    view.dispatch(setDiagnostics(view.state, diagnostics));
  }, [props.errors]);

  // Disabled toggle.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnly.reconfigure(EditorState.readOnly.of(Boolean(props.disabled))),
    });
  }, [props.disabled, readOnly]);

  return <div ref={containerRef} data-testid="livecode-editor" />;
}
