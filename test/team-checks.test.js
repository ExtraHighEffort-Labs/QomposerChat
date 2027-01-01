import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { manifestCheck, teamCheckPresets } from '../src/project-checks.js';
import { createTeamCheck } from '../src/team-checks.js';

const name = process.platform === 'win32' ? 'pwsh' : 'bash';
const cwd = join(process.cwd(), 'private-tree');
const description = 'Run the approved team check';
const pass = 'ok 1 - private test title\n# tests 1\n# pass 1\n# fail 0\n';
const empty = { status: 'unknown', checks: 0, stale: false };
const passed = { status: 'passed', passed: 1, failed: 0, checks: 1, stale: false };
const text = input => [{ type: 'text', text: input }];
const stream = input => ({ text: input, truncated: false });

// Synthetic tools/result pairs only. No command is run by these tests.
function render(_args, { stdout, stderr, exitCode }) {
  return text(stdout.text + (stderr.text ? '[stderr]\n' + stderr.text : '') +
    (exitCode ? '[exit code: ' + exitCode + ']' : ''));
}

function fixture(id = 'package-json') {
  const check = createTeamCheck(id);
  const exec = { name, callId: 'private-id', rootCallId: 'private-id', token: Symbol('execution'),
    signal: new AbortController().signal, agent: { session: { header: { cwd } } },
    definition: { name, output: { render } }, arguments: Object.freeze({ command: check.command }) };
  const value = { kind: 'foreground', cwd, exitCode: 0, signal: null, timedOut: false,
    aborted: false, timeoutMs: 15000, stdout: stream(pass), stderr: stream(''),
    sandbox: { mode: 'read-only', denied: false, enforcement: 'partial' } };
  const result = { isError: false, value, meta: { cwd }, content: render(exec.arguments, value) };
  return { check, exec, result, value };
}

test('team checks use detached copies of exactly the four host presets', () => {
  const presets = teamCheckPresets();
  assert.deepEqual(presets.map(item => item.id).sort(), ['node-test', 'npm-test', 'package-json', 'pytest']);
  assert.equal(presets.find(item => item.id === 'package-json').command, manifestCheck);
  for (const { id, command } of presets) {
    const { check, exec, result } = fixture(id);
    assert.equal(check.name, name);
    assert.equal(check.command, command);
    assert.equal(check.allow(exec), true);
    check.result(exec, result);
    assert.deepEqual(check.evidence(), passed);
  }
  const previous = structuredClone(presets);
  presets[0].command = 'private replacement';
  presets[1].label = 'private label';
  presets.pop();
  assert.deepEqual(teamCheckPresets(), previous);
  assert.equal(createTeamCheck(previous[0].id).command, previous[0].command);
  for (const id of ['off', '', null, undefined, {}, ['pytest'], '__proto__', 'private replacement'])
    assert.throws(() => createTeamCheck(id), { code: 'invalid_check', message: 'Invalid team check.' });
});

test('only the literal command and the optional fixed native description are accepted', () => {
  const { check, exec, result } = fixture();
  const { command } = check;
  const extra = [{ description: 'private title' }, { description: undefined }, { description: description + ' ' },
    { workdir: cwd }, { timeoutMs: 15000 }, { run_in_background: false }, { run_in_background: true },
    { sandbox_permissions: 'read-only' }, { justification: '' }, { unknown: null }, { [Symbol()]: 1 }];
  for (const args of [undefined, null, [], {}, command, Object.create({ command }),
    { command: command + ' ' }, { command: command + '\n' }, { command: createTeamCheck('pytest').command },
    { get command() { return command; } }, Object.defineProperty({ command }, 'extra', { value: 1 }),
    ...extra.map(fields => ({ command, ...fields }))])
    assert.equal(check.allow({ ...exec, arguments: args }), false);
  const labelled = { ...exec, arguments: Object.freeze({ description, command }) };
  assert.equal(check.allow(labelled), true);
  assert.equal(check.allow(exec), false);
  assert.equal(check.allow(labelled), true);
  check.result(labelled, result);
  assert.deepEqual(check.evidence(), passed);
});

test('only native local root executions with an active signal and a session workspace qualify', () => {
  const { check, exec } = fixture();
  for (const change of [{ name: name === 'pwsh' ? 'bash' : 'pwsh' }, { name: 'read' }, { parent: {} },
    { host: {} }, { rootCallId: 'other' }, { callId: '', rootCallId: '' }, { rootCallId: undefined },
    { token: undefined }, { token: 'execution' }, { signal: AbortSignal.abort() }, { signal: undefined },
    { definition: undefined }, { definition: { name } }, { definition: { ...exec.definition, name: 'other' } },
    { agent: undefined }, { agent: { session: { header: {} } } }, { agent: { session: { header: { cwd: '.' } } } }])
    assert.equal(check.allow({ ...exec, ...change }), false);
  assert.deepEqual(check.evidence(), empty);
});

test('repeated guards reserve one dispatch and only its attributed result settles it', () => {
  const { check, exec, result } = fixture();
  check.result(exec, result);
  assert.deepEqual(check.evidence(), empty);
  assert.equal(check.allow(exec), true);
  assert.equal(check.allow({ ...exec }), true);
  for (const other of [{ ...exec, token: Symbol('execution') }, { ...exec, callId: 'two', rootCallId: 'two' }]) {
    assert.equal(check.allow(other), false);
    check.result(other, result);
    assert.deepEqual(check.evidence(), empty);
  }
  check.result(exec, result);
  assert.deepEqual(check.evidence(), passed);
  check.evidence().passed = 99;
  check.result(exec, { isError: true });
  assert.equal(check.allow(exec), false);
  assert.equal(check.allow(fixture().exec), false);
  assert.deepEqual(check.evidence(), passed);
});

test('an approval refusal before guard evaluation does not allow a retry', () => {
  const { check, exec, result } = fixture();
  check.result(exec, { isError: true, error: { message: 'private refusal' } });
  assert.equal(check.allow(fixture().exec), false);
  check.result(exec, result);
  assert.deepEqual(check.evidence(), { status: 'blocked', checks: 0, stale: false });
});

test('a changed execution or workspace cannot claim a pass or retry', () => {
  for (const change of [
    exec => { exec.agent = { ...exec.agent }; },
    exec => { exec.agent.session = { ...exec.agent.session }; },
    exec => { exec.agent.session.header.cwd = join(cwd, 'other'); },
    exec => { exec.definition = { ...exec.definition }; },
    exec => { exec.definition.output.render = () => text(pass); },
    exec => { exec.arguments = { ...exec.arguments, timeoutMs: 1 }; },
    exec => { exec.signal = AbortSignal.abort(); },
  ]) {
    const { check, exec, result } = fixture();
    assert.equal(check.allow(exec), true);
    change(exec);
    assert.equal(check.allow(exec), false);
    check.result(exec, result);
    assert.equal(check.allow(fixture().exec), false);
    assert.deepEqual(check.evidence(), { ...empty, checks: 1, stale: exec.agent.session.header.cwd !== cwd });
  }
});

test('an incomplete, interrupted or unconfined execution cannot pass on plausible counts', () => {
  const { value: { sandbox } } = fixture();
  for (const fields of [
    { kind: 'background' }, { kind: 'promoted' }, { cwd: join(cwd, 'other') }, { exitCode: null },
    { exitCode: '0' }, { signal: 'SIGTERM' }, { aborted: true }, { stopped: 'cancelled' },
    { timedOut: true }, { timedOut: undefined }, { timeoutMs: 0 }, { sandbox: undefined },
    { redacted: true }, { truncated: true },
    ...[{ mode: 'workspace-write' }, { denied: true }, { denied: undefined }, { runnerFailed: true },
      { enforcement: undefined }, { enforcement: 'none' }].map(change => ({ sandbox: { ...sandbox, ...change } })),
    ...['stdout', 'stderr'].flatMap(key => [undefined, { text: pass }, { ...stream(pass), truncated: true },
      { ...stream(pass), spillPath: 'private-path' }, { ...stream(pass), redacted: true }].map(item => ({ [key]: item }))),
  ]) {
    const { check, exec, result, value } = fixture();
    assert.equal(check.allow(exec), true);
    Object.assign(value, fields);
    check.result(exec, result);
    assert.notEqual(check.evidence().status, 'passed');
    assert.equal(check.evidence().checks, 1);
    if (fields.timedOut) assert.equal(check.evidence().status, 'timeout');
    if (fields.cwd) assert.equal(check.evidence().stale, true);
    assert.equal(check.allow(fixture().exec), false);
  }
});

test('only unchanged native visible output counts, even if a replacement also looks successful', () => {
  for (const fields of [{ isError: true }, { isError: undefined }, { error: {} }, { redacted: true }, { truncated: true },
    { meta: { cwd, truncated: true } }, { meta: { cwd: join(cwd, 'other') } }, { meta: { cwd, redacted: true } },
    { content: [] }, { content: text('redacted') }, { content: text(pass.trim()) },
    { content: [...text(pass), ...text('extra')] }, { content: [{ type: 'image', text: pass }] },
    { content: text('Tests: 9 passed, 9 total') }]) {
    const { check, exec, result } = fixture();
    assert.equal(check.allow(exec), true);
    check.result(exec, { ...result, ...fields });
    check.result(exec, result);
    assert.notEqual(check.evidence().status, 'passed');
    assert.equal(check.allow(exec), false);
  }
  const { check, exec, result } = fixture();
  exec.definition.output.render = () => { throw Error('private message'); };
  assert.equal(check.allow(exec), true);
  check.result(exec, result);
  assert.deepEqual(check.evidence(), { ...empty, checks: 1 });
});

test('the shared verification parser decides totals, failure, ambiguity and blocked output', () => {
  for (const [output, err, exit, expected] of [
    ['', 'Tests: 3 passed, 3 total', 0, { status: 'passed', passed: 3, failed: 0 }],
    ['# tests 3\n# pass 2\n# fail 1\n', '', 1, { status: 'failed', passed: 2, failed: 1 }],
    [pass, '', 1, { status: 'failed' }], [pass, 'FAIL private title', 0, { status: 'failed' }],
    [pass, 'Permission denied', 0, { status: 'blocked' }], [pass + pass, '', 0, { status: 'unknown' }],
    ['# tests 0\n# pass 0\n# fail 0', '', 0, { status: 'unknown' }],
    ['# tests 2\n# pass 1\n# fail 0', '', 0, { status: 'unknown' }],
    ['All tests passed', '', 0, { status: 'unknown' }],
  ]) {
    const { check, exec, result, value } = fixture('npm-test');
    value.sandbox.enforcement = 'full';
    Object.assign(value, { stdout: stream(output), stderr: stream(err), exitCode: exit });
    result.content = render(exec.arguments, value);
    assert.equal(check.allow(exec), true);
    check.result(exec, result);
    assert.deepEqual(check.evidence(), { ...expected, checks: 1, stale: false });
    assert.equal(check.allow(fixture('npm-test').exec), false);
  }
});
