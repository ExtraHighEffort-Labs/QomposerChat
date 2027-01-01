import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { compactRepeatedReads } from '../src/repeated-reads.ts';

// Optional differential run: node test/repeated-reads.test.js --baseline previous.mts
const baseline = process.argv[2] === '--baseline' ? await import(pathToFileURL(process.argv[3])) : null;

const file = '<path>notes.md</path>\n<type>file</type>\n<content>\n1: ' + 'α'.repeat(1200) +
  '\n\n(End of file - total 1 lines)\n</content>';
const user = { role: 'user', content: [{ type: 'text', text: 'Read it again' }] };
function pair(id, text = file) {
  return [
    { role: 'assistant', content: [{ type: 'tool_use', name: 'read', id, input: { file_path: 'notes.md' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: [{ type: 'text', text }] }] },
  ];
}

test('only a visible, identical, complete result can replace a read', () => {
  for (const edit of [
    messages => messages.shift(),
    messages => messages.splice(0, 2),
    messages => messages.splice(2, 0, user),
    messages => messages.splice(2, 0, { role: 'system', content: user.content }),
    messages => messages[1].content[0].is_error = true,
    messages => messages[3].content[0].is_error = true,
    messages => messages[2].content[0].name = 'other',
    messages => messages[2].content[0].input.limit = 1,
    messages => messages[2].content[0].input.offset = 1,
    messages => messages[2].content.push(...pair('3')[0].content),
    messages => messages[3].content[0].content.push({ type: 'image', source: {} }),
    messages => messages[3].content[0].content[0].text = file.replace('α', 'β'),
    messages => messages[3].content[0].content[0].text = file.replace('notes.md', 'other.md'),
    messages => messages.forEach(m => {
      if (m.role === 'user') m.content[0].content[0].text = file.replace('End of file', 'Truncated');
    }),
  ]) {
    const history = [...pair('1'), ...pair('2')];
    edit(history);
    const before = structuredClone(history);
    compactRepeatedReads(history);
    assert.deepEqual(history, before, String(edit));
  }
});

test('a third consecutive read restores the full result', () => {
  const messages = [...pair('1'), ...pair('2'), ...pair('3')];
  compactRepeatedReads(messages);
  assert.equal(messages[1].content[0].content[0].text, file);
  assert.match(messages[3].content[0].content[0].text, /^Same path/);
  assert.equal(messages[5].content[0].content[0].text, file);
});

const row = n => n + ': ' + 'x'.repeat(40) + n;
// A native window over a file whose line n is row(n) unless overridden.
function view(first, last, total = 200, { path = 'C:\\w\\a.ts', edits = {}, capped = false } = {}) {
  const lines = Array.from({ length: last - first + 1 }, (_, i) => edits[first + i] ?? row(first + i));
  const next = 'Use offset=' + (last + 1) + ' to continue.)';
  const footer = capped ? '(Output capped. Showing lines ' + first + '-' + last + '. ' + next
    : last === total ? '(End of file - total ' + total + ' lines)'
      : '(Showing lines ' + first + '-' + last + ' of ' + total + '. ' + next;
  return '<path>' + path + '</path>\n<type>file</type>\n<content>\n' + lines.join('\n') + '\n\n' + footer + '\n</content>';
}
let id = 0;
function round(...reads) {
  const calls = reads.map(({ text, input = {}, name = 'read', error = false }) => {
    const first = Number(/<content>\n(\d+): /.exec(text)?.[1] ?? 1);
    return { id: 'c' + id++, name, text, error,
      input: { file_path: 'a.ts', ...first === 1 ? {} : { offset: first }, ...input } };
  });
  return [
    { role: 'assistant', content: calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })) },
    { role: 'user', content: calls.map(c => ({ type: 'tool_result', tool_use_id: c.id, is_error: c.error,
      content: [{ type: 'text', text: c.text }] })) },
  ];
}
const one = (text, fields) => round({ text, ...fields });
const other = () => one('Found 1 match', { name: 'grep', input: { pattern: 'x' } });
const outputs = messages => messages.flatMap(m => m.content).filter(b => b.type === 'tool_result').map(b => b.content[0].text);
const short = text => typeof text === 'string' && text.startsWith('Unchanged read of ');
// Checks every request prefix as well as the final history.
function flags(...rounds) {
  const history = rounds.flat();
  const send = n => {
    const wire = structuredClone(history.slice(0, n));
    compactRepeatedReads(wire, true);
    if (baseline) {
      const prior = structuredClone(history.slice(0, n));
      baseline.compactRepeatedReads(prior, true);
      assert.equal(JSON.stringify(wire), JSON.stringify(prior), 'baseline differs at prefix ' + n);
    }
    return wire;
  };
  const final = send(history.length);
  for (let n = 0; n < history.length; n++) assert.equal(JSON.stringify(send(n)), JSON.stringify(final.slice(0, n)));
  const before = outputs(history);
  outputs(final).forEach((text, i) => { if (!short(text)) assert.deepEqual(text, before[i]); });
  const ids = messages => messages.flatMap(m => m.content).filter(b => b.type === 'tool_result').map(b => b.tool_use_id);
  assert.deepEqual(ids(final), ids(history));
  return outputs(final).map(short);
}
const full = view(1, 200);

test('unique files and distinct windows skip line splitting, even alongside a repeated file', t => {
  const unique = [...one(view(1, 60)), ...one(view(61, 120)), ...one(view(121, 200))];
  const repeat = { text: view(1, 200, 200, { path: 'C:\\w\\b.ts' }), input: { file_path: 'b.ts' } };
  const mixed = [...round(repeat), ...structuredClone(unique), ...round(repeat)];
  const split = String.prototype.split;
  let windows = 0;
  t.mock.method(String.prototype, 'split', function (...args) {
    if (args[0] === '\n' && this.includes('\n\n(')) windows++;
    return split.apply(this, args);
  });
  compactRepeatedReads(unique, true);
  assert.equal(windows, 0);
  compactRepeatedReads(mixed, true);
  assert.equal(windows, 1);
  assert.deepEqual(outputs(mixed).map(short), [false, false, false, false, true]);
});

test('opt-in compacts identical reads across other tools, messages and system updates', () => {
  assert.deepEqual(flags(one(full), other(), one(full)), [false, false, true]);
  assert.deepEqual(flags(one(full), [{ role: 'assistant', content: [{ type: 'text', text: 'Done' }] }, user], one(full)), [false, true]);
  assert.deepEqual(flags(one(full), [{ role: 'system', content: user.content }], one(full)), [false, true]);
  assert.deepEqual(flags(one(full), one(full, { input: { file_path: './a.ts' } })), [false, true]);
  const history = [...one(full), ...other(), ...one(full)];
  const before = structuredClone(history);
  compactRepeatedReads(history);
  assert.deepEqual(history, before);
});

test('opt-in compacts ranged, capped and parallel reads without mixing windows or files', () => {
  const a = view(20, 80), b = view(81, 140), capped = view(1, 60, 200, { capped: true });
  const elsewhere = view(20, 80, 200, { path: 'C:\\w\\b.ts' });
  assert.deepEqual(flags(round({ text: a }, { text: b }), other(), round({ text: b }, { text: a })), [false, false, false, true, true]);
  assert.deepEqual(flags(round({ text: a }, { text: a }, { text: elsewhere, input: { file_path: 'b.ts' } })), [false, true, false]);
  assert.deepEqual(flags(one(full), one(a)), [false, false]);
  assert.deepEqual(flags(one(capped), other(), one(capped)), [false, false, true]);
  const small = view(1, 5);
  assert.deepEqual(flags(one(small), other(), one(small)), [false, false, false]);
  const wire = [...one(a), ...other(), ...one(a)];
  compactRepeatedReads(wire, true);
  assert.match(outputs(wire)[2], /^Unchanged read of C:\\w\\a\.ts\n.*starting at line 20\.\n\(Showing lines 20-80 of 200\. Use offset=81 to continue\.\)\n/);
});

test('only exact file headers and renderings of at least 1024 characters qualify', () => {
  const exact = file.replace('α'.repeat(file.length - 1024), '');
  const smaller = exact.replace('α', '');
  assert.equal(exact.length, 1024);
  assert.deepEqual(flags(one(smaller), one(smaller), one(exact), one(exact)), [false, false, false, true]);
  for (const path of ['', 'a</path>b', '粘\r.ts']) {
    const value = view(1, 200, 200, { path });
    assert.deepEqual(flags(one(value), one(value)), [false, true]);
  }
  for (const value of [full.replace('a.ts', 'a\nts'), full.replace('</path>\n', '</path>\r\n'),
    full.replace('<type>file', '<type>directory'), full.replace('<content>\n', '<content> \n')]) {
    assert.deepEqual(flags(one(value), one(value)), [false, false]);
  }
});

test('opt-in restores the text on an immediate retry, then can refer to it again', () => {
  assert.deepEqual(flags(one(full), one(full), one(full), one(full)), [false, true, false, true]);
  assert.deepEqual(flags(one(full), one(full), other(), one(full)), [false, true, false, true]);
  assert.deepEqual(flags(one(full), one(full), round({ text: full }, { text: full })), [false, true, false, true]);
});

test('a cancelled alias in a parallel batch invalidates the view but preserves the one retry by text', () => {
  const alias = { text: full, input: { file_path: './a.ts' } };
  const cancelled = { ...alias, error: true, text: 'cancelled' };
  assert.deepEqual(flags(one(full), round(alias), round(cancelled, alias, alias, alias), one(full)),
    [false, true, false, false, false, true, false]);
});

test('a long window with identical edges and a different middle is always shown in full', () => {
  const first = view(1, 40, 400);
  const original = view(1, 400, 400);
  const changed = original.replace('\n200: x', '\n200: y');
  assert.deepEqual(flags(one(first), one(original), one(changed)), [false, false, false]);
  assert.deepEqual(flags(one(first), one(original), one(changed), one(original), one(original)),
    [false, false, false, false, true]);
});

test('malformed text invalidates a read but leaves other tools alone', () => {
  for (const value of [null, 42, { length: 2048 }]) {
    assert.deepEqual(flags(one(full), one(value), one(full)), [false, false, false]);
    assert.deepEqual(flags(one(full), one(value, { name: 'grep' }), one(full)), [false, false, true]);
  }
});

test('an exact repeat still checks the call and records aliases for later invalidation', () => {
  const a = view(20, 80);
  for (const fields of [{ input: { offset: 21 } }, { input: { extra: true } }, { error: true }]) {
    assert.deepEqual(flags(one(a), one(a, fields), one(a), one(a)), [false, false, false, true]);
  }
  const alias = { file_path: './a.ts' };
  assert.deepEqual(flags(one(a), one(a, { input: alias }), one('missing', { input: alias, error: true }), one(a)),
    [false, true, false, false]);
});

test('a one-off file can rebind an alias, but a malformed or failed read invalidates its old view', () => {
  const alias = { input: { file_path: './a.ts' } };
  const unrelated = view(1, 3, 3, { path: 'C:\\w\\elsewhere.ts' });
  const failed = () => one('missing', { ...alias, error: true });
  assert.deepEqual(flags(one(full, alias), one(unrelated, alias), failed(), one(full)), [false, false, false, true]);
  for (const read of [one(unrelated.replace('2: ', '1: '), alias), one(unrelated, { ...alias, error: true }),
    one(unrelated, { input: { ...alias.input, offset: 2 } })]) {
    assert.deepEqual(flags(one(full, alias), read, one(full), one(full)), [false, false, false, true]);
  }
  // An absolute input can be rebound before its original path even has a view.
  const absolute = { input: { file_path: 'C:\\w\\a.ts' } };
  assert.deepEqual(flags(one(unrelated, absolute), one(full), one('missing', { ...absolute, error: true }), one(full)),
    [false, false, false, true]);
});

test('a later distinct range can repeat after a one-off first window and an unrelated parallel read', () => {
  const range = view(60, 100);
  const different = view(60, 100, 200, { path: 'C:\\w\\b.ts' });
  const parallel = round({ text: range }, { text: different, input: { file_path: 'b.ts' } });
  parallel[1].content.reverse();
  assert.deepEqual(flags(one(view(1, 40)), parallel, one(range), one(range)), [false, false, false, true, false]);
  const changed = view(99, 101, 200, { edits: { 99: '99: changed' } });
  assert.deepEqual(flags(one(view(1, 40)), parallel, one(changed), one(range)), [false, false, false, false, false]);
});

test('only a result message consumes a retry, including a result from another tool', () => {
  assert.deepEqual(flags(one(full), one(full), [user], one(full)), [false, true, false]);
  assert.deepEqual(flags(one(full), one(full), [user], other(), one(full)), [false, true, false, true]);
});

test('a window with conflicting rows at the same rounded line number stays full', () => {
  const offset = 2 ** 53;
  const text = file.replace('1: ', `${offset}: first\n${offset}: `).replace('total 1', `total ${offset}`);
  assert.deepEqual(flags(one(text), one(text)), [false, false]);
});

test('opt-in prints changed, reverted and resized files in full', () => {
  const a = view(20, 80), edited = view(1, 200, 200, { edits: { 40: '40: changed' } });
  assert.deepEqual(flags(one(full), one(edited), one(full), other(), one(full)), [false, false, false, false, true]);
  // An overlapping window or a new line count also proves the earlier view is stale.
  assert.deepEqual(flags(one(a), one(edited), one(a)), [false, false, false]);
  assert.deepEqual(flags(one(a), one(view(39, 41, 200, { edits: { 40: '40: changed' } })), one(a)), [false, false, false]);
  assert.deepEqual(flags(one(a), one(view(150, 201, 201)), one(a)), [false, false, false]);
  // A change outside the lines read before leaves the original window valid.
  assert.deepEqual(flags(one(a), one(view(100, 140, 200, { edits: { 120: '120: changed' } })), one(a)), [false, false, true]);
});

test('opt-in needs the complete earlier result and ignores failures and foreign text', () => {
  const pruned = full.slice(0, 4096) + '\n\n[... tool result middle pruned ...]\n\n' + full.slice(-1024);
  assert.deepEqual(flags(one(pruned), other(), one(full), other(), one(full)), [false, false, false, false, true]);
  assert.deepEqual(flags(one(pruned), other(), one(pruned)), [false, false, false]);
  // Compaction replaces old rounds with a user checkpoint.
  assert.deepEqual(flags([user], one(full), other(), one(full)), [false, false, true]);
  const failed = one('not found', { error: true });
  assert.deepEqual(flags(one(full), failed, one(full)), [false, false, false]);
  assert.deepEqual(flags(one(full, { error: true }), one(full), one(full, { error: true })), [false, false, false]);
  assert.deepEqual(flags(one(full, { name: 'other' }), other(), one(full, { name: 'other' })), [false, false, false]);
  for (const text of [full.replace('\n7: ', '\n8: '), full.replace('total 200', 'total 201'), full + '\nHook note']) {
    assert.deepEqual(flags(one(text), other(), one(text)), [false, false, false]);
  }
  assert.deepEqual(flags(one(full, { input: { offset: 2 } }), other(), one(full, { input: { offset: 2 } })), [false, false, false]);
});

test('opt-in decisions ignore user text that later joins a result message', () => {
  const history = [...one(full), ...other(), ...one(full)];
  const steered = structuredClone(history);
  steered.at(-1).content.push(user.content[0]);
  compactRepeatedReads(history, true);
  compactRepeatedReads(steered, true);
  assert.deepEqual(steered.at(-1).content.slice(0, 1), history.at(-1).content);
});

test('opt-in replaces only the later content array', () => {
  const history = [...one(full), ...other(), ...one(full)];
  const source = history.at(-1).content[0].content;
  Object.freeze(source);
  Object.freeze(source[0]);
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } };
  history.slice(0, -1).forEach(freeze);
  compactRepeatedReads(history, true);
  assert.equal(source[0].text, full);
  assert(short(outputs(history)[2]));
});
