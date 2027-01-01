import assert from 'node:assert/strict';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { canMutateTeamFile, installTeamOwnership } from '../src/team-ownership.js';

const file = 'src/main.js', fresh = 'new/sub/index.js';
const target = path => ({ targetKey: path, displayPath: path });
const noPolicy = () => undefined;
const junction = process.platform === 'win32' ? 'junction' : 'dir';

function fixture(t) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'orbit-ownership-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const tree = join(dir, 'team tree'), path = join(tree, file);
  mkdirSync(join(tree, 'src'), { recursive: true });
  writeFileSync(path, 'before\n');
  const info = lstatSync(tree, { bigint: true });
  const agent = { id: 'worker', session: { header: { cwd: tree } } };
  const role = { agent, tree, identity: [info.dev, info.ino, info.birthtimeNs].join('/'),
    team: { role: 'implementer', files: [file, fresh] }, control: new AbortController(),
    observations: new Map(), current: () => true };
  const active = new Map([[agent.id, role]]);
  const content = [{ type: 'text', text: '1: before' }];
  const definitions = { read: { output: { render: () => content } }, edit: {}, write: {} };
  const hooks = {};
  installTeamOwnership({
    fs: { processPath: item => item.targetKey },
    tools: { get: name => definitions[name] },
    on(event, callback, options) {
      if (event.endsWith('-intent')) assert.equal(options.prepend, true);
      hooks[event] = callback;
    },
  }, active);
  const call = (name, file_path = file) => ({ agent, name, arguments: { file_path }, definition: definitions[name] });
  const intent = (exec, next = noPolicy, item = target(join(tree, exec.arguments.file_path))) =>
    hooks['fs/' + exec.name + '-intent'](item, exec, next);
  function observe(exec = call('read'), version = 'v1', changes = {}) {
    const item = target(join(tree, exec.arguments.file_path));
    hooks['fs/observed'](item, { kind: 'present', version }, exec);
    hooks['tools/result'](exec, { isError: false, value: { path: item.targetKey, lines: [] }, content, ...changes });
  }
  return { dir, tree, path, role, active, hooks, call, intent, observe };
}

test('only the live assigned implementer or integrator can request direct local writes', t => {
  const { role, call } = fixture(t);
  const write = call('write', fresh);
  assert.equal(canMutateTeamFile(role, write), true);
  assert.equal(canMutateTeamFile(role, call('edit')), true);
  role.team.role = 'integrator';
  assert.equal(canMutateTeamFile(role, write), true);
  for (const exec of [call('edit', fresh), call('delete'), call('apply_patch'), call('pwsh'), call('bash'),
    { ...write, agent: { ...role.agent } }, { ...write, host: {} }, { ...write, parent: {} },
    { ...write, signal: AbortSignal.abort() },
    { ...write, arguments: { file_path: fresh, sandbox_permissions: 'require_escalated' } }])
    assert.equal(canMutateTeamFile(role, exec), false);
  for (const name of ['researcher', 'reviewer', 'tester', 'worker', undefined]) {
    role.team.role = name;
    assert.equal(canMutateTeamFile(role, write), false);
  }
  role.team.role = 'implementer';
  role.control.abort();
  assert.equal(canMutateTeamFile(role, write), false);
});

test('reject alternate spellings, unsafe assignments and wrong native targets before continuing', async t => {
  const { role, tree, path, call, intent, hooks } = fixture(t);
  let calls = 0;
  const next = () => { calls++; };
  for (const name of ['src/other.js', 'src/MAIN.js', 'SRC/main.js', '../other.js', './src/main.js',
    'src//main.js', 'new/../src/main.js', 'src\\main.js', 'src/main.js:stream', 'src/main.js.',
    '.git/config', 'src/con.txt', 'src/main.js/child', path, '', null]) {
    const write = call('write', name);
    assert.equal(canMutateTeamFile(role, write), false, String(name));
    await assert.rejects(intent(write, next, target(path)), /Unavailable/);
    if (name !== 'src/other.js') {
      const invalid = { ...role, team: { ...role.team, files: [name] } };
      assert.equal(canMutateTeamFile(invalid, write), false, String(name));
    }
  }
  const write = call('write', fresh), real = join(tree, fresh);
  for (const item of [target(path), { targetKey: real, displayPath: path }, { targetKey: path, displayPath: real }])
    await assert.rejects(intent(write, next, item), /Unavailable/);
  for (const exec of [call('apply_patch', fresh), call('edit', fresh), { ...write, agent: { ...role.agent } }])
    await assert.rejects(hooks['fs/write-intent'](target(real), exec, next), /Unavailable/);
  await assert.rejects(hooks['fs/delete-intent'](target(path), call('delete'), next), /Unavailable/);
  role.team.role = 'reviewer';
  await assert.rejects(intent(write, next), /Unavailable/);
  assert.equal(calls, 0);
  assert.equal(existsSync(join(tree, 'new')), false);
  assert.equal(readFileSync(path, 'utf8'), 'before\n');
});

test('a bare provider gets conditional creation, replacement and edits from this role only', async t => {
  const { tree, call, role, active, observe, intent } = fixture(t);
  const write = call('write', fresh);
  assert.deepEqual(await intent(write), { kind: 'createIfAbsent' });
  assert.equal(existsSync(join(tree, 'new')), false);
  for (const name of ['edit', 'write']) await assert.rejects(intent(call(name)), /Read the assigned file/);
  observe();
  assert.equal(role.observations.size, 0);
  assert.deepEqual(await intent(call('edit')), { version: 'v1' });
  assert.deepEqual(await intent(call('write')), { kind: 'replaceIfVersion', version: 'v1' });
  mkdirSync(join(tree, 'new', 'sub'), { recursive: true });
  writeFileSync(join(tree, fresh), 'created');
  observe(write, 'v2');
  const edit = call('edit', fresh);
  assert.deepEqual([...role.observations], [[fresh, 'v2']]);
  assert.deepEqual(await intent(edit), { version: 'v2' });
  observe(edit, 'v3');
  observe(call('read', fresh), 'v4');
  assert.deepEqual([...role.observations], [[fresh, 'v3']]);
  assert.deepEqual(await intent(call('edit', fresh)), { version: 'v4' });
  assert.deepEqual(await intent(call('edit')), { version: 'v1' });
  active.set(role.agent.id, { ...role });
  await assert.rejects(intent(call('edit')), /Read the assigned file/);
});

test('failed, hidden, unrelated or incomplete reads cannot authorize an edit', async t => {
  const { hooks, path, observe, intent, call } = fixture(t);
  const edit = call('edit');
  hooks['fs/observed'](target(path), { kind: 'present', version: 'v1' }, call('read'));
  await assert.rejects(intent(edit), /Read the assigned file/);
  for (const changes of [{ isError: true }, { value: { path, lines: null } }, { content: [] },
    { content: [{ type: 'text', text: 'blocked' }] }]) {
    observe(call('read'), 'v1', changes);
    await assert.rejects(intent(edit), /Read the assigned file/);
  }
  for (const exec of [call('grep'), { ...call('read'), definition: {} }, { ...call('read'), host: {} }]) {
    observe(exec);
    await assert.rejects(intent(edit), /Read the assigned file/);
  }
});

test('preserve native guards and refusals, rejecting incompatible or malformed decisions', async t => {
  const { call, observe, intent } = fixture(t);
  observe();
  for (const [exec, guard] of [[call('write', fresh), { kind: 'createIfAbsent' }],
    [call('write'), { kind: 'replaceIfVersion', version: 'v1' }], [call('edit'), { version: 'v1' }]]) {
    assert.equal(await intent(exec, async () => guard), guard);
    const failure = Error('native refusal');
    await assert.rejects(intent(exec, async () => { throw failure; }), error => error === failure);
    for (const bad of [null, {}, { ...guard, version: 'other' }])
      await assert.rejects(intent(exec, () => bad), /Unavailable/);
  }
  await assert.rejects(intent(call('write'), () => ({ kind: 'createIfAbsent' })), /Unavailable/);
});

test('reject a link, a multi-link file, a directory as a file, or a replaced checkout', t => {
  const { dir, tree, path, role, call } = fixture(t);
  const outside = join(dir, 'other');
  mkdirSync(outside);
  symlinkSync(outside, join(tree, 'new'), junction);
  assert.equal(canMutateTeamFile(role, call('write', fresh)), false);
  linkSync(path, join(outside, 'hardlink'));
  assert.equal(canMutateTeamFile(role, call('write')), false);
  role.team.files.push('src');
  assert.equal(canMutateTeamFile(role, call('write', 'src')), false);
  renameSync(tree, join(dir, 'original'));
  mkdirSync(tree);
  assert.equal(canMutateTeamFile(role, call('write')), false);
});

test('disk entries and assignments must agree under the planner’s Unicode case folding', t => {
  const { tree, role, call } = fixture(t);
  for (const [existing, assigned] of [['ß.txt', 'ẞ.txt'], ['ı.js', 'I.js'], ['Ａ.css', 'A.css']]) {
    writeFileSync(join(tree, existing), 'existing');
    role.team.files.push(assigned);
    assert.equal(canMutateTeamFile(role, call('write', assigned)), false);
  }
});

test('recheck ownership, cancellation and path components across a suspended native hook', async t => {
  const { tree, dir, call, role, active, intent } = fixture(t);
  const exec = call('write', fresh);
  await assert.rejects(intent(exec, async () => { active.delete(role.agent.id); }), /Unavailable/);
  active.set(role.agent.id, role);
  await assert.rejects(intent(exec, async () => { role.current = () => false; }), /Unavailable/);
  role.current = () => true;
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  await assert.rejects(intent(exec, async () => {
    symlinkSync(outside, join(tree, 'new'), junction);
  }), /Unavailable/);
  assert.equal(existsSync(join(outside, 'sub')), false);
  await assert.rejects(intent(call('write', 'src/new.js'), noPolicy), /Unavailable/);
  role.team.files.push('src/new.js');
  await assert.rejects(intent(call('write', 'src/new.js'), async () => { role.control.abort(); }), /Unavailable/);
});

test('non-team and actorless intents keep the native waterfall unchanged', async t => {
  const { active, role, hooks, call } = fixture(t);
  active.set(role.agent.id, { agent: role.agent });
  for (const name of ['write', 'edit', 'delete']) {
    const hook = hooks['fs/' + name + '-intent'];
    const guard = { version: 'native' };
    assert.equal(await hook({}, call(name), () => guard), guard);
    assert.equal(await hook({}, undefined, noPolicy), undefined);
    await assert.rejects(hook({}, call(name), async () => { throw Error('denied'); }), /denied/);
  }
});
