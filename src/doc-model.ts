/**
 * Doc model — one code document per scene, named layer statements, and the
 * identity diff that maps statements onto persistent tracks.
 *
 * Identity rules (the safety core — tracks must NEVER be silently orphaned):
 * - The layer NAME is the track's stable identity. Reordering lines is a
 *   no-op; editing a body only rewrites that layer's MIDI.
 * - Commenting a statement out keeps the track (sound/FX/mixer intact) and
 *   silences its MIDI.
 * - Deleting a line NEVER deletes the track — the track detaches and stays
 *   visible in the panel (restore or explicitly delete from the row).
 * - A vanished name whose body hash matches a new name is a RENAME (track
 *   kept). Ambiguity degrades safely to detach + create.
 * - `$:` anonymous statements are auto-named (p1, p2, …) at apply so pasted
 *   Strudel sketches work without ceremony.
 *
 * Pure functions — no host, no I/O.
 */

import { parseProgram } from './pattern/chain-parser';
import { ParseError } from './pattern/types';
import type { PatternProgram } from './pattern/types';

// ============================================================================
// Parsing the document into statements
// ============================================================================

export interface DocStatement {
  /** Layer name; null for anonymous `$:` statements (named at apply). */
  name: string | null;
  /** Whole statement is commented out (`// name: …`). */
  commented: boolean;
  /** Expression text, continuation lines joined with '\n'. */
  code: string;
  /** 0-based document line where the statement starts. */
  line: number;
  /** 0-based column on that line where the expression begins. */
  exprCol: number;
  /** All 0-based document lines the statement spans (for text surgery). */
  lines: number[];
}

export interface DocIssue {
  message: string;
  line: number;
  col: number;
}

export interface ParsedDoc {
  statements: DocStatement[];
  issues: DocIssue[];
}

const NAME_RE = /^([a-zA-Z_][a-zA-Z0-9_-]*):\s*(.*)$/;
const ANON_RE = /^\$:\s*(.*)$/;
const COMMENTED_NAME_RE = /^\/\/\s*([a-zA-Z_][a-zA-Z0-9_-]*):\s*(.*)$/;

/** Cut an inline `//` comment, respecting quoted strings. */
function stripInlineComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') return line.slice(0, i).replace(/\s+$/, '');
  }
  return line;
}

/** Parse the document into layer statements + doc-level issues. */
export function parseDoc(text: string): ParsedDoc {
  const lines = text.split('\n');
  const statements: DocStatement[] = [];
  const issues: DocIssue[] = [];
  let current: DocStatement | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\s+$/, '');
    const trimmed = raw.trim();

    if (trimmed.length === 0) {
      current = null;
      continue;
    }

    const commented = COMMENTED_NAME_RE.exec(trimmed);
    if (commented) {
      statements.push({
        name: commented[1],
        commented: true,
        code: commented[2],
        line: i,
        exprCol: Math.max(0, raw.length - (commented[2]?.length ?? 0)),
        lines: [i],
      });
      current = null;
      continue;
    }

    if (trimmed.startsWith('//')) {
      // Plain comment — does not break a statement's continuation run.
      continue;
    }

    const stripped = stripInlineComment(raw);
    const strippedTrimmed = stripped.trim();
    if (strippedTrimmed.length === 0) {
      continue;
    }

    const named = NAME_RE.exec(strippedTrimmed);
    const anon = named ? null : ANON_RE.exec(strippedTrimmed);
    if (named || anon) {
      const name = named ? named[1] : null;
      const rest = named ? named[2] : (anon as RegExpExecArray)[1];
      const exprCol = stripped.length - rest.length;
      current = {
        name,
        commented: false,
        code: rest,
        line: i,
        exprCol,
        lines: [i],
      };
      statements.push(current);
      continue;
    }

    // Continuation: indented or chain-start line attaches to the open statement.
    const isContinuation = /^\s/.test(raw) || strippedTrimmed.startsWith('.');
    if (isContinuation && current) {
      current.code += `\n${stripped}`;
      current.lines.push(i);
      continue;
    }

    issues.push({
      message: current
        ? `cannot parse this line — continuations start with "." or indentation`
        : `layers need a name — write "bass: ${trimmed.slice(0, 20)}…" (or "$:" for auto-naming)`,
      line: i,
      col: 0,
    });
    current = null;
  }

  // Duplicate names are doc-level errors (identity must be unambiguous).
  const seen = new Map<string, number>();
  for (const s of statements) {
    if (!s.name) continue;
    const first = seen.get(s.name);
    if (first !== undefined) {
      issues.push({
        message: `duplicate layer "${s.name}" (first defined on line ${first + 1})`,
        line: s.line,
        col: 0,
      });
    } else {
      seen.set(s.name, s.line);
    }
  }

  return { statements, issues };
}

/** Map a ParseError column within stmt.code back to a document line/col. */
export function locateInDoc(stmt: DocStatement, colInCode: number): { line: number; col: number } {
  const segments = stmt.code.split('\n');
  let remaining = colInCode;
  for (let i = 0; i < segments.length; i++) {
    if (remaining <= segments[i].length) {
      return {
        line: stmt.lines[i] ?? stmt.line,
        col: i === 0 ? stmt.exprCol + remaining : remaining,
      };
    }
    remaining -= segments[i].length + 1; // +1 for the newline
  }
  return { line: stmt.line, col: stmt.exprCol };
}

// ============================================================================
// Hashing (code + contract fingerprint)
// ============================================================================

/**
 * Stable hash of a layer body + the contract fingerprint. The fingerprint is
 * INCLUDED so a contract change (key/chords/bars) invalidates every layer and
 * apply re-renders them — code is the source of truth against the contract.
 */
export function codeHash(code: string, contractFingerprint: string): string {
  const input = `${code.trim()}|${contractFingerprint}`;
  // FNV-1a 32-bit — deterministic, dependency-free.
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Sentinel appliedHash for a commented (silenced) layer. */
export const COMMENTED_HASH = 'commented';

// ============================================================================
// The apply plan (identity diff)
// ============================================================================

/** What the panel knows about an already-bound layer track. */
export interface LayerSnapshot {
  dbId: string;
  name: string;
  /** codeHash of the last applied state (or COMMENTED_HASH). */
  appliedHash: string;
}

export type LayerAction =
  | { kind: 'create'; name: string; stmt: DocStatement; program: PatternProgram; hash: string }
  | {
      kind: 'update';
      dbId: string;
      name: string;
      stmt: DocStatement;
      program: PatternProgram;
      hash: string;
    }
  | { kind: 'skip'; dbId: string; name: string }
  | { kind: 'silence'; dbId: string; name: string }
  | { kind: 'silence-skip'; dbId: string; name: string }
  | {
      kind: 'rename';
      dbId: string;
      from: string;
      to: string;
      stmt: DocStatement;
      program: PatternProgram;
      hash: string;
    }
  | { kind: 'detach'; dbId: string; name: string };

export interface LayerError {
  name: string | null;
  message: string;
  line: number;
  col: number;
}

export interface ApplyPlan {
  actions: LayerAction[];
  /** Per-statement parse errors — these layers are left untouched. */
  errors: LayerError[];
  /** Doc-level issues (unnamed lines, duplicates). */
  issues: DocIssue[];
  /** Anonymous statements → assigned names (doc rewrite happens at apply). */
  autoNames: Array<{ stmt: DocStatement; assigned: string }>;
  /** Statement names skipped over the layer cap. */
  capSkipped: string[];
}

export interface PlanInput {
  doc: ParsedDoc;
  existing: LayerSnapshot[];
  contractFingerprint: string;
  maxLayers: number;
}

/** Diff the parsed doc against bound layers into an ordered action plan. */
export function planApply(input: PlanInput): ApplyPlan {
  const { doc, existing, contractFingerprint, maxLayers } = input;
  const actions: LayerAction[] = [];
  const errors: LayerError[] = [];
  const autoNames: ApplyPlan['autoNames'] = [];
  const capSkipped: string[] = [];

  const byName = new Map(existing.map((s) => [s.name, s]));
  const usedNames = new Set<string>([
    ...existing.map((s) => s.name),
    ...doc.statements.filter((s) => s.name).map((s) => s.name as string),
  ]);

  // Assign auto-names to anonymous statements first (p1, p2, … skipping taken).
  let autoCounter = 1;
  const named: Array<{ stmt: DocStatement; name: string }> = [];
  for (const stmt of doc.statements) {
    if (stmt.name) {
      named.push({ stmt, name: stmt.name });
      continue;
    }
    let candidate = `p${autoCounter++}`;
    while (usedNames.has(candidate)) candidate = `p${autoCounter++}`;
    usedNames.add(candidate);
    autoNames.push({ stmt, assigned: candidate });
    named.push({ stmt, name: candidate });
  }

  // Skip duplicate statements beyond the first occurrence of a name.
  const seenNames = new Set<string>();
  const uniqueNamed = named.filter(({ name }) => {
    if (seenNames.has(name)) return false;
    seenNames.add(name);
    return true;
  });

  const docNames = new Set(uniqueNamed.map((n) => n.name));

  // Parse every active statement; collect errors, keep valid programs.
  interface ValidStatement {
    stmt: DocStatement;
    name: string;
    program: PatternProgram;
    hash: string;
  }
  const valid: ValidStatement[] = [];
  for (const { stmt, name } of uniqueNamed) {
    if (stmt.commented) continue;
    try {
      const program = parseProgram(stmt.code);
      valid.push({ stmt, name, program, hash: codeHash(stmt.code, contractFingerprint) });
    } catch (err) {
      if (err instanceof ParseError) {
        const loc = locateInDoc(stmt, err.col);
        errors.push({ name, message: err.message, line: loc.line, col: loc.col });
      } else {
        errors.push({
          name,
          message: err instanceof Error ? err.message : String(err),
          line: stmt.line,
          col: stmt.exprCol,
        });
      }
    }
  }

  // Rename detection: a vanished snapshot whose appliedHash matches a NEW
  // statement's hash is the same layer renamed. First-match pairing.
  const vanished = existing.filter((s) => !docNames.has(s.name));
  const claimedRenames = new Map<string, LayerSnapshot>(); // new name → old snapshot
  for (const v of valid) {
    if (byName.has(v.name)) continue; // existing name — not a rename target
    const match = vanished.find(
      (s) => s.appliedHash === v.hash && ![...claimedRenames.values()].includes(s),
    );
    if (match) claimedRenames.set(v.name, match);
  }

  // Build actions for active statements, respecting the layer cap.
  let boundCount = existing.length - vanished.length + claimedRenames.size;
  for (const v of valid) {
    const bound = byName.get(v.name);
    if (bound) {
      if (bound.appliedHash === v.hash) {
        actions.push({ kind: 'skip', dbId: bound.dbId, name: v.name });
      } else {
        actions.push({
          kind: 'update',
          dbId: bound.dbId,
          name: v.name,
          stmt: v.stmt,
          program: v.program,
          hash: v.hash,
        });
      }
      continue;
    }
    const renamed = claimedRenames.get(v.name);
    if (renamed) {
      actions.push({
        kind: 'rename',
        dbId: renamed.dbId,
        from: renamed.name,
        to: v.name,
        stmt: v.stmt,
        program: v.program,
        hash: v.hash,
      });
      continue;
    }
    if (boundCount >= maxLayers) {
      capSkipped.push(v.name);
      errors.push({
        name: v.name,
        message: `layer cap reached (${maxLayers}/${maxLayers}) — "${v.name}" not applied`,
        line: v.stmt.line,
        col: 0,
      });
      continue;
    }
    boundCount++;
    actions.push({ kind: 'create', name: v.name, stmt: v.stmt, program: v.program, hash: v.hash });
  }

  // Commented statements: silence bound tracks (once).
  for (const { stmt, name } of uniqueNamed) {
    if (!stmt.commented) continue;
    const bound = byName.get(name);
    if (!bound) continue; // commented + never applied → nothing to do
    actions.push(
      bound.appliedHash === COMMENTED_HASH
        ? { kind: 'silence-skip', dbId: bound.dbId, name }
        : { kind: 'silence', dbId: bound.dbId, name },
    );
  }

  // Vanished snapshots not claimed as renames detach (visible, never deleted).
  const claimed = new Set([...claimedRenames.values()].map((s) => s.dbId));
  for (const s of vanished) {
    if (!claimed.has(s.dbId)) actions.push({ kind: 'detach', dbId: s.dbId, name: s.name });
  }

  return { actions, errors, issues: doc.issues, autoNames, capSkipped };
}

/**
 * Display-only lint: doc issues + per-statement parse errors, no bindings
 * needed. Drives the editor's squiggles/status line between applies.
 */
export function lintDoc(text: string): LayerError[] {
  const doc = parseDoc(text);
  const errors: LayerError[] = doc.issues.map((i) => ({
    name: null,
    message: i.message,
    line: i.line,
    col: i.col,
  }));
  const seen = new Set<string>();
  for (const stmt of doc.statements) {
    if (stmt.commented) continue;
    if (stmt.name) {
      if (seen.has(stmt.name)) continue;
      seen.add(stmt.name);
    }
    try {
      parseProgram(stmt.code);
    } catch (err) {
      if (err instanceof ParseError) {
        const loc = locateInDoc(stmt, err.col);
        errors.push({ name: stmt.name, message: err.message, line: loc.line, col: loc.col });
      } else {
        errors.push({
          name: stmt.name,
          message: err instanceof Error ? err.message : String(err),
          line: stmt.line,
          col: stmt.exprCol,
        });
      }
    }
  }
  return errors;
}

// ============================================================================
// Text surgery (Add Layer / Restore / row delete / auto-naming)
// ============================================================================

/** Replace `$:` with an assigned name on the statement's first line. */
export function rewriteAutoNames(
  text: string,
  assignments: ReadonlyArray<{ stmt: DocStatement; assigned: string }>,
): string {
  const lines = text.split('\n');
  for (const { stmt, assigned } of assignments) {
    const raw = lines[stmt.line];
    if (raw !== undefined) lines[stmt.line] = raw.replace(/\$:/, `${assigned}:`);
  }
  return lines.join('\n');
}

/** Append a statement line to the document (used by Add Layer / Restore). */
export function appendStatement(text: string, statementLine: string): string {
  if (text.trim().length === 0) return `${statementLine}\n`;
  const sep = text.endsWith('\n') ? '' : '\n';
  return `${text}${sep}${statementLine}\n`;
}

/** Remove a statement's lines (row delete removes the code too). */
export function removeStatementLines(text: string, stmt: DocStatement): string {
  const drop = new Set(stmt.lines);
  return text
    .split('\n')
    .filter((_, i) => !drop.has(i))
    .join('\n');
}
