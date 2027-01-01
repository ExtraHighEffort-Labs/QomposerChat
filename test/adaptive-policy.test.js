import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseAdaptive, codingOutcome, routinePrompt } from '../src/adaptive-policy.js';

const content = text => [{ type: 'text', text }];
const user = text => ({ role: 'user', source: { kind: 'user' }, content: content(text) });

test('routine prompts match the whole greeting or a narrow read-only question', () => {
  for (const text of ['hi', ' Hello there! ', 'HEY.', 'Where is fooBar defined?', 'Where is src/index.ts?',
    'Which file calls estimateWindow?', 'Who uses `getRate`?', 'What does addTax() do?',
    'What is the current git branch?', "What's the project version?"])
    assert.equal(routinePrompt([user(text)]), true, text);
  for (const text of ['', 'hi, fix the parser', 'hey! redesign the app?', 'Where is foo? Edit it.',
    'Where is foo defined and how can we refactor it?', 'Which file calls foo?\nRun tests',
    'What does this entire project do?', 'What does $(run) do?', 'Explain why the tests fail',
    'What is the current branch? Then merge.', 'Where is ' + 'x'.repeat(150) + '?'])
    assert.equal(routinePrompt([user(text)]), false, text);
});

test('injected context, attachments and mixed claims cannot select low effort', () => {
  const hi = user('hi');
  for (const messages of [undefined, [], [null], [hi, user('fix code')], [{ ...hi, role: 'tool' }],
    [{ ...hi, source: { kind: 'tool' } }], [{ ...hi, source: { kind: 'user', form: 'instructions' } }],
    [{ ...hi, source: { kind: 'context' } }], [{ ...hi, content: [...hi.content, { type: 'image' }] }],
    [{ ...hi, content: [...hi.content, ...content('debug this')] }], [{ role: 'user', content: hi.content }]])
    assert.equal(routinePrompt(messages), false);
});

const root = { name: 'edit', callId: 'one', rootCallId: 'one', signal: new AbortController().signal };
const error = (code, name = 'FsError') => ({ isError: true, error: { info: { name, code } } });
const mismatch = error('FS_EDIT_NOT_FOUND');
const verified = verification => ({ isError: false, meta: { orbit: { verification } } });
const failed = { status: 'failed', passed: 0, failed: 1 };
const passed = { status: 'passed', passed: 3, failed: 0 };

test('only native literal edit mismatches qualify as tool errors', () => {
  assert.equal(codingOutcome(root, mismatch), 'failed');
  assert.equal(codingOutcome(root, error('FS_AMBIGUOUS_EDIT')), 'failed');
  for (const code of ['FS_NOT_FOUND', 'FS_STALE_VERSION', 'FS_NOT_OBSERVED', 'FS_ABORTED',
    'FS_SANDBOX_DENIED', 'APPROVAL_CANCELLED', 'ABORTED'])
    assert.equal(codingOutcome(root, error(code)), undefined);
  for (const name of ['read', 'apply_patch', 'write', 'bash'])
    assert.equal(codingOutcome({ ...root, name }, mismatch), undefined);
  assert.equal(codingOutcome(root, error('FS_EDIT_NOT_FOUND', 'ApprovalError')), undefined);
  assert.equal(codingOutcome(root, { isError: true, content: content('FS_EDIT_NOT_FOUND') }), undefined);
  assert.equal(codingOutcome(root, { ...mismatch, isError: false }), undefined);
});

test('nested, remote and cancelled calls cannot raise or reset effort', () => {
  for (const override of [{ parent: {} }, { rootCallId: 'other' }, { host: {} },
    { arguments:{ sandbox_permissions:'require_escalated' } },
    { signal: AbortSignal.abort() }, { signal: undefined }])
    for (const result of [mismatch, verified(passed), verified(failed)])
      assert.equal(codingOutcome({ ...root, ...override }, result), undefined);
});

test('only completed mutations with counted verification supply outcomes', () => {
  for (const name of ['write', 'edit', 'apply_patch']) {
    assert.equal(codingOutcome({ ...root, name }, verified(passed)), 'passed');
    assert.equal(codingOutcome({ ...root, name }, verified(failed)), 'failed');
  }
  for (const check of [undefined, { status: 'failed' }, { status: 'passed' }, { ...passed, failed: 1 },
    { ...failed, failed: -1 }, { ...failed, failed: '1' }, { ...failed, status: 'blocked' },
    { ...failed, status: 'timeout' }, { ...passed, passed: 0 }, { ...passed, status: 'skipped' }])
    assert.equal(codingOutcome(root, verified(check)), undefined);
  assert.equal(codingOutcome({ ...root, name: 'read' }, verified(failed)), undefined);
  assert.equal(codingOutcome(root, { ...verified(failed), isError: true }), undefined);
  assert.equal(codingOutcome(root, { isError: false, content: content('[Auto-check] 2 tests failed.') }), undefined);
});

const summary = '# tests 3\n# pass 2\n# fail 1';
const shell = (command, name = 'bash') => ({ ...root, name, arguments: { command } });
const run = (text = summary, value = {}) => ({
  isError: false, content: content(text), value: { kind: 'foreground', exitCode: 1, ...value },
});

test('foreground test commands need unambiguous runner totals', () => {
  assert.equal(codingOutcome(shell('node --test test/foo.js'), run()), 'failed');
  assert.equal(codingOutcome(shell('npm test'), run('Tests: 1 failed, 1 total')), 'failed');
  assert.equal(codingOutcome(shell('python -m pytest'), run('=== 1 failed in 0.9s ===')), 'failed');
  const guarded = String.raw`python -I C:\Tools\agent-heavy.py npm.cmd run test:unit`;
  assert.equal(codingOutcome(shell(guarded, 'pwsh'), run()), 'failed');
  assert.equal(codingOutcome(shell('npx vitest run'), run('Tests  3 passed (3)', { exitCode: 0 })), 'passed');
  assert.equal(codingOutcome(shell('node --test'), run('# tests 3\n# pass 3\n# fail 0', { exitCode: 0 })), 'passed');
});

test('ignore arbitrary commands, incomplete output, blocked checks and interrupted shells', () => {
  const exec = shell('npm test');
  for (const command of ['echo test', 'cat report', 'npm run build', 'npm test; echo ok',
    'npm test && echo ok', 'npm test | tee results', 'npm test > out', 'npm test\necho ok'])
    assert.equal(codingOutcome(shell(command), run()), undefined, command);
  for (const text of ['failed', 'AssertionError', 'FAIL x.js', '1 failed', '# fail 1', summary + '\n' + summary,
    'Tests: 2 passed, 2 total', 'permission denied\n' + summary, summary + '\nEACCES', '[sandbox: denied]\n' + summary])
    assert.equal(codingOutcome(exec, run(text)), undefined, text);
  for (const value of [{ kind: 'background' }, { timedOut: true }, { stopped: 'killed' }, { aborted: true },
    { exitCode: null }, { signal: 'TERM' }, { sandbox: { denied: true } }, { sandbox: { runnerFailed: true } },
    { stdout: { truncated: true } }, { stderr: { truncated: true } }])
    assert.equal(codingOutcome(exec, run(summary, value)), undefined);
  assert.equal(codingOutcome(exec, run('redacted', { stdout: { text: summary } })), undefined);
  assert.equal(codingOutcome(exec, { ...run(), isError: true }), undefined);
});

const enabled = { adaptive: true, escalate: true, spent: false, failures: 0, routine: true };
const flash = Object.freeze({ provider: 'deepseek-official', model: 'deepseek-flash' });

test('temporary effort and model choices keep the provider and preserve the original selection', () => {
  for (const provider of ['deepseek-official', 'deepseek-account']) {
    const selection = Object.freeze({ ...flash, provider, extra: 'preserve' });
    const choose = options => chooseAdaptive({ ...enabled, selection, ...options });
    assert.equal(choose({ routine: false }), selection);
    assert.deepEqual(choose({}), { ...selection, reasoningEffort: 'low' });
    const high = { ...selection, reasoningEffort: 'high' };
    assert.deepEqual(choose({ failures: 1 }), high);
    assert.deepEqual(choose({ failures: 2, escalate: false }), high);
    assert.deepEqual(choose({ failures: 3, spent: true }), high);
    for (const failures of [2, 3])
      assert.deepEqual(choose({ failures, routine: false }), { ...high, model: 'deepseek-v4-pro' });
  }
});

test('opt-out, other routes, other models and explicit effort always preserve identity', () => {
  for (const failures of [0, 1, 2]) {
    const options = { ...enabled, failures };
    assert.equal(chooseAdaptive({ ...options, selection: flash, adaptive: false }), flash);
    for (const selection of [undefined, { ...flash, provider: 'other' }, { ...flash, model: 'deepseek-v4-pro' },
      ...['low', 'medium', 'high', 'max', 'custom'].map(reasoningEffort => ({ ...flash, reasoningEffort }))])
      assert.equal(chooseAdaptive({ ...options, selection }), selection);
  }
});
