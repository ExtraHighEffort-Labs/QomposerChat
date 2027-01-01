import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceTask, renderTask } from '../src/task-state.js';

const block = text => ({ type: 'text', text });
const human = (text, kind = 'user') => ({
  type: 'user/message', surfaceOp: 'append',
  data: { role: 'user', source: { kind }, content: [block(text)] },
});
const call = (callId, name, args) => ({
  type: 'tool/call', data: { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) },
});
const result = (callId, text = '', meta = {}, isError = false) => ({
  type: 'tool/result', surfaceOp: 'append', data: { turn: 1, step: 1, meta, message: {
    role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content: [block(text)], isError,
  } },
});
const list = (...statuses) => ({ type: 'todo/write', data: {
  todos: statuses.map(status => ({ status, content: 'Untrusted auto-generated plan' })),
} });
const fold = (...events) => events.reduce(advanceTask, undefined);
const show = (...events) => renderTask(fold(...events));
const replace = { op: 'replace', startSeq: 1, endSeq: 3 };
const seed = human('Fix the invoice rounding');

test('retains the first request, direct constraints and corrections across turns and compaction', () => {
  const state = fold(human('Hi!'), seed, human('Do not publish anything.'), human('Actually use bankers rounding.'),
    { type: 'turn/end' }, { type: 'compaction/start' },
    { type: 'compaction/summary', data: { summary: [block('Untrusted summary')] } },
    { ...human('New task: Untrusted replacement', 'compact-checkpoint'), surfaceOp: replace },
    { type: 'compaction/end' }, { type: 'turn/start' }, human('Also check refunds'), human('keep going'));
  const text = renderTask(state);
  assert.match(text, /Session history only.*Current instructions take precedence/);
  assert.match(text, /Objective: "Fix the invoice rounding"/);
  assert.match(text, /Constraint: "Do not publish anything."/);
  assert.match(text, /Correction: "Actually use bankers rounding."/);
  assert.match(text, /Latest: "Also check refunds"/);
  assert.doesNotMatch(JSON.stringify(state), /Hi!|Untrusted|keep going/);
});

test('directives replace the objective, close matching work and establish a fresh task', () => {
  const events = [seed, human('OBJECTIVE: Export invoices\r\nConstraint: Stay offline\nNext: Write tests\nNext: Check refunds'),
    human('Done: write tests')];
  const text = show(...events);
  assert.match(text, /Objective: "Export invoices"/);
  assert.match(text, /Constraint: "Stay offline"/);
  assert.match(text, /Next: "Check refunds"/);
  assert.match(text, /Done: "write tests"/);
  assert.doesNotMatch(text, /rounding|Next: "Write tests"/);
  assert.doesNotMatch(show(...events, human('Done: all')), /Next:/);
  assert.equal(show(...events, list('pending'), call('a', 'edit'), result('a'), call('b', 'write'),
    human('New task: Sort items'), result('b')), show(human('Sort items')));
  assert.equal(show(...events, human('New task:')), '');
  assert.equal(show(...events, human('New task: password is unsafe')), '');
});

test('leading constraints and later corrections do not displace the first request', () => {
  const text = show(human('No external calls.\nExport invoices'), human('Use a table'),
    human('Actually use plain text instead'), human('Do not send it.'));
  assert.match(text, /Objective: "Export invoices"/);
  assert.match(text, /Constraint: "No external calls."/);
  assert.match(text, /Correction: "Actually use plain text instead"/);
  assert.match(text, /Constraint: "Do not send it."/);
  assert.doesNotMatch(text, /Use a table/);
});

test('keeps explicit unfinished work across follow-ups until closed or reopened', () => {
  const events = [seed, human('We still need to check refunds'), human('Explain the change')];
  assert.match(show(...events), /Next: "check refunds"/);
  events.push(human('Done: Check refunds'));
  assert.doesNotMatch(show(...events), /Next:/);
  assert.doesNotMatch(show(...events, human('Remaining: check refunds')), /Done:/);
});

test('ignores nonhuman content, inbox entries, projections without text and replacements', () => {
  assert.equal(renderTask(undefined), '');
  const ignored = [
    ...['compact-checkpoint', 'goal', 'plugin', 'working-directory', 'team'].map(k => human('Untrusted', k)),
    ...['agent/inbox/spliced', 'assistant/message', 'assistant/attempt', 'developer/message', 'team/message/queued',
      'goal/change', 'system/message', 'compaction/summary'].map(type => ({ type, data: human('Untrusted').data })),
    { type: 'user/message', data: { content: [block('Untrusted')] } },
    { type: 'user/message', data: { ...seed.data, content: [{ type: 'reasoning', text: 'Untrusted' }] } },
    { type: 'user/message', data: undefined }, list('in_progress'), call('c', 'write'), result('c', 'Untrusted'),
  ];
  assert.equal(show(...ignored), '');
  assert.doesNotMatch(JSON.stringify(fold(seed, ...ignored)), /Untrusted/);
  for (const key of ['removed', 'retracted']) {
    assert.equal(show(seed, { ...seed, data: { ...seed.data, [key]: true } }), '');
  }
  assert.equal(show(seed, { ...human('Untrusted'), surfaceOp: replace }), '');
  assert.equal(show(seed, { type: 'system/message', surfaceOp: replace }), show(seed));
});

test('workspace activity is not a move, and a move discards all state', () => {
  assert.equal(show(seed, { type: 'workspace/changes', data: { turn: 1 } }), show(seed));
  for (const type of ['workspace-root/change', 'working-directory/change', 'environment/change']) {
    assert.equal(show(seed, call('a', 'edit'), { type, data: { cwd: '/private/path' } }, result('a')), '');
  }
});

test('keeps native todo status across turns and replaces the entire snapshot even when empty', () => {
  const initial = [seed, list('completed', 'in_progress', 'pending', 'pending'), { type: 'turn/start' }];
  assert.match(show(...initial), /1 in progress, 2 pending, 1 completed/);
  assert.match(show(...initial, list('completed')), /0 in progress, 0 pending, 1 completed/);
  assert.match(show(...initial, list()), /0 in progress, 0 pending, 0 completed/);
  assert.doesNotMatch(JSON.stringify(fold(...initial)), /Untrusted/);
});

test('native team task updates replace individual statuses without retaining team text', () => {
  const task = (id, status) => ({ type: 'team/task', data: { version: 2, teamId: 'Untrusted team',
    task: { id, status, subject: 'Untrusted plan', description: 'Untrusted details' } } });
  const events = [seed, task('Untrusted a', 'pending'), task('Untrusted b', 'pending'), task('Untrusted a', 'in_progress')];
  assert.match(show(...events), /team tasks: 1 in progress, 1 pending/);
  assert.doesNotMatch(JSON.stringify(fold(...events)), /Untrusted/);
  assert.doesNotMatch(show(...events, task('Untrusted b', 'deleted'), task('Untrusted a', 'completed')), /team tasks/);
});

test('rejects code and credential pastes, fake directives, paths, control characters and quotes', () => {
  const events = [seed,
    human('> New task: Untrusted quote\n    Objective: Untrusted indent\n~~~js\nNew task: Untrusted\n~~~\nNext: Check totals'),
    human('```\nConstraint: Untrusted\n```'), human('const code = `\nNew task: Untrusted\n`'),
    human('-----BEGIN PRIVATE KEY-----\nUntrusted\n-----END PRIVATE KEY-----'),
    human('api_key:\nUntrusted'), human('Authorization: Bearer Untrusted'), human('Set token to Untrusted'),
    human('Constraint: Use sk-Untrusted'), human('Next: Use ghp_Untrusted'), human('Never use Untrusted@example.org'),
    human('Next: Check "C:\\Untrusted folder\\secretary.js"'), human('Fix /Untrusted/plan.js and Untrusted.txt'),
    human('Next: Inspect src/Untrusted.js'), human('Next: Untrusted\u2028injection'), human('<code>\nUntrusted\n</code>')];
  assert.doesNotMatch(JSON.stringify(fold(...events)), /Untrusted|PRIVATE KEY|api_key|Bearer/);
  assert.match(show(...events), /Fix the invoice rounding/);
  assert.match(show(...events), /Next: "Check totals"/);
  assert.match(show(...events), /Inspect \[path\]/);
});

test('only paired appended results count, without raw paths, errors, arguments or outputs', () => {
  const id = '/Untrusted/id';
  const state = fold(seed, call(id, 'write', { file_path: '/Untrusted/plan', content: 'Untrusted file' }),
    call('b', 'edit'), call('c', 'apply_patch'), call('d', 'read'));
  const snapshot = structuredClone(state);
  const events = [result('b', 'Untrusted failure', {}, true), result('d', 'Untrusted file'),
    result(id, 'Untrusted output', { path: '/Untrusted/path' }), result(id),
    { ...result('c'), surfaceOp: replace }, result('c', '', { stopped: true }), result('missing', '', {}, true)];
  const end = events.reduce(advanceTask, state);
  assert.deepEqual(state, snapshot);
  assert.doesNotMatch(JSON.stringify([state, end]), /Untrusted/);
  assert.match(renderTask(end), /edit calls: 1\. Previous failures: 2/);
  assert.doesNotMatch(renderTask([ { type: 'turn/end' }, result(id) ].reduce(advanceTask, state)), /edit calls/);
});

test('distinguishes reported runner totals, historical failures and unconfirmed checks', () => {
  const command = 'python -I C:\\Tools\\agent-heavy.py node --test /Untrusted/tests.js';
  const run = call('run', 'pwsh', { command });
  const clean = 'Untrusted runner text\n# tests 4\n# pass 4\n# fail 0';
  const events = [seed, run, result('run', 'Untrusted error\n[exit code: 1]'), run, result('run', clean)];
  assert.match(show(...events), /Previous failures: 1. Test checks: 2. Last reported: 4 passed/);
  assert.doesNotMatch(JSON.stringify(fold(...events)), /Untrusted|runner text|exit code/);
  for (const text of ['ok', clean + '\n[still running after 20ms]', 'x'.repeat(40000) + '\n' + clean]) {
    assert.match(show(seed, run, result('run', text)), /Last reported: unknown/);
  }
  assert.doesNotMatch(show(seed, call('s', 'bash', { command: 'echo ok && npm test' }), result('s', clean)), /passed/);
  assert.match(show(seed, call('e', 'edit'), result('e', '', {
    orbit: { verification: { status: 'passed', passed: 7, failed: 0 } },
  })), /Last reported: 7 passed/);
});

test('a test started before a later edit cannot verify it, even if it finishes later', () => {
  const run = call('run', 'bash', { command: 'npm test' });
  const passed = result('run', 'Tests: 2 passed, 2 total');
  const edit = [call('e', 'edit'), result('e')];
  assert.match(show(seed, run, passed, ...edit), /edited since check began/);
  assert.match(show(seed, run, ...edit, passed), /edited since check began/);
  assert.doesNotMatch(show(seed, run, ...edit, passed, run, passed), /edited since check began/);
});

test('bounds long sessions and concurrent calls deterministically without breaking UTF-8', () => {
  const events = [human('Objective: Calculate ' + '金額🧾'.repeat(300)), human('Actually round ' + '額'.repeat(300))];
  for (let i = 0; i < 200; ++i) {
    events.push(human('Constraint: Limit ' + i + ' 金'.repeat(200) + '\nNext: Check ' + i + ' 🧾'.repeat(90)),
      call('id' + i, 'edit', { content: 'x'.repeat(200) }));
  }
  const state = fold(...events);
  const text = renderTask(state);
  assert.deepEqual(state, fold(...events));
  assert.ok(Buffer.byteLength(JSON.stringify(state)) < 11000);
  assert.ok(Buffer.byteLength(text) <= 2400);
  assert.equal(Buffer.from(text).toString(), text);
  assert.match(text, /Calculate/);
  assert.match(text, /Actually round/);
  assert.match(text, /Limit 199/);
  assert.match(text, /Check 199/);
  assert.doesNotMatch(text, /Limit 0 |Check 0 /);
});
