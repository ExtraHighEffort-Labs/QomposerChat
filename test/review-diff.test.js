import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewDiff, undoHunks } from '../src/review-diff.js';

const edit = (before, after, file = 'src/example.js') => ({ file, before, after });
const hunks = change => reviewDiff([change]).files[0].hunks;
const ids = change => hunks(change).map(hunk => hunk.id);
const gap = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';

test('unified rows have independent line numbers, exact text and totals across files', () => {
  const change = edit('start\r\nold\r\nend', 'start\r\n+new\r\n\t\r\nend');
  const added = edit(null, 'a\n\n', 'new');
  const deleted = edit('obsolete', null, 'old');
  const result = reviewDiff([change, added, deleted]);
  assert.deepEqual([result.added, result.removed], [4, 2]);
  assert.deepEqual(result.files.map(({ file, kind }) => [file, kind]), [
    [change.file, 'modified'], ['new', 'added'], ['old', 'deleted'],
  ]);
  const [modified, created, removed] = result.files.map(file => file.hunks[0]);
  assert.deepEqual(modified, {
    id: modified.id, header: '@@ -1,3 +1,4 @@',
    lines: [
      { type: 'context', old: 1, new: 1, text: 'start' },
      { type: 'remove', old: 2, new: null, text: 'old' },
      { type: 'add', old: null, new: 2, text: '+new' },
      { type: 'add', old: null, new: 3, text: '\t' },
      { type: 'context', old: 3, new: 4, text: 'end' },
    ],
  });
  assert.equal(created.header, '@@ -0,0 +1,2 @@');
  assert.deepEqual(created.lines, [
    { type: 'add', old: null, new: 1, text: 'a' },
    { type: 'add', old: null, new: 2, text: '' },
  ]);
  assert.equal(removed.header, '@@ -1,1 +0,0 @@');
  assert.deepEqual(removed.lines, [{ type: 'remove', old: 1, new: null, text: 'obsolete', ending:'No final newline' }]);
  assert.equal(undoHunks(added, [created.id]), null);
  assert.equal(undoHunks(deleted, [removed.id]), deleted.before);
});

test('empty files have a reversible existence change distinct from a content edit', () => {
  const create = edit(null, ''), remove = edit('', null);
  for (const change of [create, remove]) {
    const { added, removed, files } = reviewDiff([change]);
    assert.deepEqual([added, removed], [0, 0]);
    assert.equal(files[0].kind, change.before === null ? 'added' : 'deleted');
    const [hunk] = files[0].hunks;
    assert.equal(hunk.header, '@@ -0,0 +0,0 @@');
    assert.deepEqual(hunk.lines, []);
    assert.equal(undoHunks(change, [hunk.id]), change.before);
  }
  assert.throws(() => undoHunks(create, ids(remove)), /stale/);
  for (const change of [edit('', 'x'), edit('x', '')]) {
    assert.equal(reviewDiff([change]).files[0].kind, 'modified');
    assert.equal(undoHunks(change, ids(change)), change.before);
  }
  assert.throws(() => undoHunks(edit(null, 'x'), ids(edit('', 'x'))), /stale/);
});

test('touching context is merged and separated hunks have correct old and new ranges', () => {
  const nearby = gap.slice(0, gap.indexOf('seven'));
  assert.equal(hunks(edit('a\n' + nearby + 'b', 'A\n' + nearby + 'B')).length, 1);
  const change = edit('a\n' + gap + 'b', 'A\nextra\n' + gap + 'B');
  const [first, second] = hunks(change);
  assert.equal(first.header, '@@ -1,4 +1,5 @@');
  assert.equal(second.header, '@@ -6,4 +7,4 @@');
  assert.deepEqual(second.lines[0], { type: 'context', old: 6, new: 7, text: 'five' });
  assert.equal(undoHunks(change, [first.id]), 'a\n' + gap + 'B');
  assert.equal(undoHunks(change, [second.id]), 'A\nextra\n' + gap + 'b');
});

test('every subset of insertions, deletions and replacements restores exact original slices', () => {
  const spaces = [gap, gap.replaceAll('\n', '\r\n'), gap.replace('four\n', 'four\r\n')];
  const old = ['\uFEFFold\r\n', 'deleted\nsecond\n', '', 'end'];
  const current = ['new\n', '', 'added\r\n', 'end\r\n'];
  const join = values => values.map((value, i) => value + (spaces[i] ?? '')).join('');
  const change = Object.freeze(edit(join(old), join(current)));
  const choices = ids(change);
  assert.equal(choices.length, 4);
  for (let mask = 1; mask < 16; mask++) {
    const selected = choices.filter((_, i) => mask & (1 << i)).reverse();
    const expected = current.map((text, i) => mask & (1 << i) ? old[i] : text);
    assert.equal(undoHunks(change, Object.freeze(selected)), join(expected));
  }
});

test('line endings, BOM, blanks, and missing final newline are real edits without phantom rows', () => {
  for (const [a,b,labels] of [['x\r\n','x\n',['CRLF','LF']],['x','x\n',['No final newline','LF']]]) {
    assert.deepEqual(hunks(edit(a,b))[0].lines.map(row=>row.ending),labels);
    assert.deepEqual(hunks(edit(b,a))[0].lines.map(row=>row.ending),labels.toReversed());
  }
  for (const [before, after] of [['x', 'x\n'], ['x\r\n', 'x\n'], ['\uFEFFx', 'x'], ['\n', '\r\n']]) {
    const change = edit(before, after);
    const { added, removed, files } = reviewDiff([change]);
    assert.deepEqual([added, removed, files[0].hunks[0].lines.length], [1, 1, 2]);
    assert.equal(undoHunks(change, ids(change)), before);
  }
  const marker = '\\ No newline at end of file';
  assert.equal(hunks(edit(null, marker))[0].lines[0].text, marker);
  assert.equal(hunks(edit(null, 'bare CR\r'))[0].lines[0].text, 'bare CR\r');
});

test('IDs distinguish repeated hunks and bind exact file names and both complete revisions', () => {
  const block = 'top\n' + gap + 'old\n' + gap + 'bottom\n';
  const change = edit(block + block, (block + block).replaceAll('old', 'new'));
  const [first, second] = ids(change);
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.match(second, /^[0-9a-f]{32}$/);
  assert.notEqual(first, second);
  assert.deepEqual(ids({ ...change }), [first, second]);
  assert.equal(undoHunks(change, [second]), block.replace('old', 'new') + block);
  for (const other of [
    { ...change, file: 'Src/example.js' },
    { ...change, before: change.before + 'different' },
    { ...change, after: change.after + 'different' },
    { ...change, after: change.after.slice(0, -1) },
    { ...change, after: change.after.replaceAll('\n', '\r\n') },
  ]) {
    assert.throws(() => undoHunks(other, [first]), /stale/);
  }
  const other = { ...change, file: 'other.js' };
  assert.deepEqual(reviewDiff([other, change]).files[1].hunks, hunks(change));
  assert.throws(() => undoHunks(change, [second, ...ids(other)]), /stale/);
});

test('empty, malformed, duplicate, stale or mixed selections never partially succeed', () => {
  const change = edit(null, 'new file\n');
  const [id] = ids(change);
  for (const selection of [undefined, null, [], id, [id, id], [id, '0'.repeat(32)],
    [id + '\n'], [id.slice(1)], ['A'.repeat(32)], [null], [123], [{}], Array(40_001)]) {
    assert.throws(() => undoHunks(change, selection), /selection/);
  }
  const multiple = edit('x\n' + gap + 'y', 'X\n' + gap + 'Y');
  const [first, second] = ids(multiple);
  const after = undoHunks(multiple, [first]);
  assert.throws(() => undoHunks({ ...multiple, after }, [second]), /stale/);
});

test('invalid changes and ambiguous file lists fail closed', () => {
  assert.deepEqual(reviewDiff([]), { added: 0, removed: 0, files: [] });
  const change = edit('old', 'new');
  for (const input of [null, change, [null], [{}], [edit('same', 'same')], [edit(null, null)],
    [edit(undefined, 'new')], [edit('old', false)], [edit(1, 'new')], [edit('a\0b', '')],
    [edit('', '\uD800')], [edit('', 'x', '')], [edit('', 'x', 'bad\nname')],
    [change, change], [change, { ...change, file: change.file.toUpperCase() }],
    Array.from({ length: 17 }, (_, i) => edit(null, '', String(i)))]) {
    assert.throws(() => reviewDiff(input), /Invalid/);
  }
});

test('bounds apply to aggregate UTF-8 bytes, input lines, individual lines and edit search', () => {
  const wide = ('\u754C'.repeat(20_000) + '\n').repeat(18);
  const old = 'a\n'.repeat(20_000);
  for (const input of [
    [edit(null, wide, 'a'), edit(wide, null, 'b')],
    [edit(old, old + 'x')],
    [edit(null, 'x'.repeat(65_537))],
    [edit('old\n'.repeat(600), 'new\n'.repeat(600))],
  ]) assert.throws(() => reviewDiff(input), /limits/);
  // A large one-sided file has no alignment search.
  const create = edit(null, 'x\n'.repeat(1500));
  assert.equal(reviewDiff([create]).added, 1500);
  assert.equal(undoHunks(create, ids(create)), null);
});

test('an expired diff search fails without returning a partial review or undo', t => {
  const change = edit('old\n', 'new\n');
  const selection = ids(change);
  // Advance the clock used by the diff package between its deadline and first edit.
  let now = Date.now();
  t.mock.method(Date, 'now', () => now += 1000);
  assert.throws(() => reviewDiff([change]), /limits/);
  assert.throws(() => undoHunks(change, selection), /limits/);
});
