import {
  COMMENTED_HASH,
  appendStatement,
  codeHash,
  locateInDoc,
  parseDoc,
  planApply,
  removeStatementLines,
  rewriteAutoNames,
} from '../doc-model';
import type { ApplyPlan, LayerSnapshot } from '../doc-model';

const FP = 'C|minor|4|Cm7@0-16';

const plan = (text: string, existing: LayerSnapshot[] = [], maxLayers = 16): ApplyPlan =>
  planApply({ doc: parseDoc(text), existing, contractFingerprint: FP, maxLayers });

const kinds = (p: ApplyPlan): string[] => p.actions.map((a) => a.kind);

const snapshotFor = (text: string, name: string): LayerSnapshot => {
  const doc = parseDoc(text);
  const stmt = doc.statements.find((s) => s.name === name);
  if (!stmt) throw new Error(`no statement ${name}`);
  return { dbId: `db-${name}`, name, appliedHash: codeHash(stmt.code, FP) };
};

describe('parseDoc', () => {
  it('parses named statements and preserves order', () => {
    const doc = parseDoc('kick: s("bd*4")\nbass: d("0 1")');
    expect(doc.statements.map((s) => s.name)).toEqual(['kick', 'bass']);
    expect(doc.statements[0].code).toBe('s("bd*4")');
    expect(doc.issues).toEqual([]);
  });

  it('accepts name:expr without a space', () => {
    const doc = parseDoc('bass:d("0")');
    expect(doc.statements[0].name).toBe('bass');
    expect(doc.statements[0].code).toBe('d("0")');
  });

  it('joins continuation lines (indented and dot-start)', () => {
    const doc = parseDoc('bass: d("0 1")\n  .oct(2)\n.gain(0.5)');
    expect(doc.statements).toHaveLength(1);
    expect(doc.statements[0].code).toBe('d("0 1")\n  .oct(2)\n.gain(0.5)');
    expect(doc.statements[0].lines).toEqual([0, 1, 2]);
  });

  it('captures commented layers without breaking others', () => {
    const doc = parseDoc('// bass: d("0 1")\nkick: s("bd")');
    expect(doc.statements[0]).toMatchObject({ name: 'bass', commented: true });
    expect(doc.statements[1]).toMatchObject({ name: 'kick', commented: false });
  });

  it('ignores plain comments and blank lines', () => {
    const doc = parseDoc('// a header comment\n\nkick: s("bd")\n// trailing note\n');
    expect(doc.statements.map((s) => s.name)).toEqual(['kick']);
    expect(doc.issues).toEqual([]);
  });

  it('strips inline comments outside strings only', () => {
    const doc = parseDoc('kick: s("bd*4") // four on the floor\nkeys: n("0") .sound("r&b // funk")');
    expect(doc.statements[0].code).toBe('s("bd*4")');
    expect(doc.statements[1].code).toBe('n("0") .sound("r&b // funk")');
  });

  it('flags unnamed expression lines with guidance', () => {
    const doc = parseDoc('d("0 1 2")');
    expect(doc.statements).toEqual([]);
    expect(doc.issues[0].message).toMatch(/layers need a name/);
  });

  it('flags duplicate names', () => {
    const doc = parseDoc('kick: s("bd")\nkick: s("sd")');
    expect(doc.issues[0].message).toMatch(/duplicate layer "kick"/);
  });

  it('parses $: anonymous statements', () => {
    const doc = parseDoc('$: s("bd*4")');
    expect(doc.statements[0].name).toBeNull();
  });
});

describe('locateInDoc', () => {
  it('maps a column in joined code back to document line/col', () => {
    const doc = parseDoc('bass: d("0 1")\n  .badmethod(1)');
    const stmt = doc.statements[0];
    // code = 'd("0 1")' (8 chars) + '\n' + '  .badmethod(1)'
    expect(locateInDoc(stmt, 3)).toEqual({ line: 0, col: 6 + 3 }); // 'bass: ' offset
    expect(locateInDoc(stmt, 8 + 1 + 3)).toEqual({ line: 1, col: 3 });
  });
});

describe('planApply — identity rules', () => {
  it('creates tracks for new names', () => {
    const p = plan('kick: s("bd*4")\nbass: d("0 1")');
    expect(kinds(p)).toEqual(['create', 'create']);
  });

  it('skips unchanged layers (hash match)', () => {
    const text = 'kick: s("bd*4")';
    const p = plan(text, [snapshotFor(text, 'kick')]);
    expect(kinds(p)).toEqual(['skip']);
  });

  it('updates only the edited layer', () => {
    const before = 'kick: s("bd*4")\nbass: d("0 1")';
    const after = 'kick: s("bd*4")\nbass: d("0 3")';
    const p = plan(after, [snapshotFor(before, 'kick'), snapshotFor(before, 'bass')]);
    expect(kinds(p)).toEqual(['skip', 'update']);
  });

  it('reordering lines changes nothing', () => {
    const before = 'kick: s("bd*4")\nbass: d("0 1")';
    const after = 'bass: d("0 1")\nkick: s("bd*4")';
    const p = plan(after, [snapshotFor(before, 'kick'), snapshotFor(before, 'bass')]);
    expect(kinds(p).sort()).toEqual(['skip', 'skip']);
  });

  it('a contract change invalidates every layer', () => {
    const text = 'kick: s("bd*4")';
    const snap = snapshotFor(text, 'kick');
    const p = planApply({
      doc: parseDoc(text),
      existing: [snap],
      contractFingerprint: 'D|major|8|D@0-32',
      maxLayers: 16,
    });
    expect(kinds(p)).toEqual(['update']);
  });

  it('commented layer silences once, then skips', () => {
    const before = 'bass: d("0 1")';
    const after = '// bass: d("0 1")';
    const first = plan(after, [snapshotFor(before, 'bass')]);
    expect(kinds(first)).toEqual(['silence']);
    const second = plan(after, [{ dbId: 'db-bass', name: 'bass', appliedHash: COMMENTED_HASH }]);
    expect(kinds(second)).toEqual(['silence-skip']);
  });

  it('deleting a line detaches (never deletes)', () => {
    const before = 'kick: s("bd*4")\nbass: d("0 1")';
    const p = plan('kick: s("bd*4")', [snapshotFor(before, 'kick'), snapshotFor(before, 'bass')]);
    expect(kinds(p)).toEqual(['skip', 'detach']);
    const detach = p.actions.find((a) => a.kind === 'detach');
    expect(detach).toMatchObject({ dbId: 'db-bass', name: 'bass' });
  });

  it('rename keeps the track when the body hash matches', () => {
    const before = 'bass: d("0 1")';
    const p = plan('sub: d("0 1")', [snapshotFor(before, 'bass')]);
    expect(kinds(p)).toEqual(['rename']);
    expect(p.actions[0]).toMatchObject({ dbId: 'db-bass', from: 'bass', to: 'sub' });
  });

  it('ambiguous rename degrades to one rename + one detach', () => {
    const before = 'a: d("0 1")\nb: d("0 1")';
    const p = plan('c: d("0 1")', [snapshotFor(before, 'a'), snapshotFor(before, 'b')]);
    const sorted = kinds(p).sort();
    expect(sorted).toEqual(['detach', 'rename']);
  });

  it('assigns auto-names to $: statements, skipping taken names', () => {
    const p = plan('p1: s("bd")\n$: s("sd")\n$: s("hh")');
    expect(p.autoNames.map((a) => a.assigned)).toEqual(['p2', 'p3']);
    expect(kinds(p)).toEqual(['create', 'create', 'create']);
  });

  it('enforces the layer cap with per-line errors', () => {
    const text = ['a: d("0")', 'b: d("1")', 'c: d("2")'].join('\n');
    const p = plan(text, [], 2);
    expect(kinds(p)).toEqual(['create', 'create']);
    expect(p.capSkipped).toEqual(['c']);
    expect(p.errors[0].message).toMatch(/layer cap reached \(2\/2\)/);
  });

  it('a parse error isolates that layer and never detaches it', () => {
    const before = 'kick: s("bd*4")\nbass: d("0 1")';
    const broken = 'kick: s("bd*4")\nbass: d("0 %")';
    const p = plan(broken, [snapshotFor(before, 'kick'), snapshotFor(before, 'bass')]);
    expect(kinds(p)).toEqual(['skip']); // bass: no action at all — last MIDI stays
    expect(p.errors).toHaveLength(1);
    expect(p.errors[0].name).toBe('bass');
    expect(p.errors[0].line).toBe(1);
  });

  it('duplicate names plan only the first occurrence', () => {
    const p = plan('kick: s("bd")\nkick: s("sd")');
    expect(kinds(p)).toEqual(['create']);
    expect(p.issues.some((i) => /duplicate/.test(i.message))).toBe(true);
  });
});

describe('text surgery', () => {
  it('rewriteAutoNames replaces $: in place', () => {
    const text = '$: s("bd")\nkick: s("sd")';
    const doc = parseDoc(text);
    const p = planApply({ doc, existing: [], contractFingerprint: FP, maxLayers: 16 });
    const rewritten = rewriteAutoNames(text, p.autoNames);
    expect(rewritten).toBe('p1: s("bd")\nkick: s("sd")');
  });

  it('appendStatement handles empty and unterminated docs', () => {
    expect(appendStatement('', 'kick: s("bd")')).toBe('kick: s("bd")\n');
    expect(appendStatement('a: d("0")', 'b: d("1")')).toBe('a: d("0")\nb: d("1")\n');
    expect(appendStatement('a: d("0")\n', 'b: d("1")')).toBe('a: d("0")\nb: d("1")\n');
  });

  it('removeStatementLines drops a multi-line statement', () => {
    const text = 'kick: s("bd")\nbass: d("0")\n  .oct(2)\nhats: s("hh")';
    const doc = parseDoc(text);
    const bass = doc.statements.find((s) => s.name === 'bass');
    expect(removeStatementLines(text, bass!)).toBe('kick: s("bd")\nhats: s("hh")');
  });
});
