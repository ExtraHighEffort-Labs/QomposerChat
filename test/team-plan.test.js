import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewablePath } from '../src/agent-review.js';
import { isTeamFile, teamChecks, teamRoles, validateTeam } from '../src/team-plan.js';

function task(id, role, dependsOn = [], fields = {}) {
  return {
    id, title: 'Task ' + id, role, brief: 'Check the change.',
    files: ['integrator', 'implementer'].includes(role) ? ['src/' + id + '.js'] : [],
    dependsOn, gate: role === 'reviewer' ? 'approval' : role === 'tester' ? 'tests' : 'completion',
    check: role === 'tester' ? 'node-test' : null, ...fields,
  };
}

function plan(tasks = [task('t1', 'implementer'), task('t2', 'reviewer', ['t1'])]) {
  return { id: 'a'.repeat(32), sourceId: 'source', title: 'Update totals',
    requestLimit: 2 * tasks.length, minutes: 1, concurrency: 1, tasks };
}

function reject(input, code, host) {
  assert.throws(() => validateTeam(input, host), error => {
    assert.ok(error instanceof Error);
    assert.match(error.code, /^[a-z_]+$/);
    if (code) assert.equal(error.code, code);
    assert.ok(error.message.length > 5);
    assert.doesNotMatch(error.code + error.message, /private-marker/);
    return true;
  });
}

test('the canonical plan is detached and preserves explicit IDs, order and multiline briefs', () => {
  const input = plan([
    task('t8', 'reviewer', ['t5']),
    task('t5', 'integrator', [], { title: '  Add totals ', brief: ' Add totals.\nCheck tax. ', gate: 'approval' }),
  ]);
  input.title = '  Update totals ';
  const result = validateTeam(input);
  assert.equal(result.title, 'Update totals');
  assert.equal(result.tasks[1].title, 'Add totals');
  assert.equal(result.tasks[1].brief, 'Add totals.\nCheck tax.');
  assert.deepEqual(result.tasks.map(t => t.id), ['t8', 't5']);
  assert.deepEqual(validateTeam(result), result);
  assert.equal(input.tasks[1].title, '  Add totals ');
  input.tasks[1].files[0] = 'elsewhere';
  result.tasks[0].dependsOn.pop();
  assert.deepEqual(result.tasks[1].files, ['src/t5.js']);
  assert.deepEqual(input.tasks[0].dependsOn, ['t5']);
});

test('all roles and built-in checks can share one plan at the supported limits', () => {
  assert.deepEqual(teamRoles, ['researcher', 'implementer', 'integrator', 'tester', 'reviewer']);
  assert.deepEqual(teamChecks, ['package-json', 'node-test', 'npm-test', 'pytest']);
  assert.ok(Object.isFrozen(teamRoles) && Object.isFrozen(teamChecks));
  const input = plan([
    task('t1', 'researcher', [], { gate: 'approval' }),
    task('t2', 'implementer', ['t1'], { files: Array.from({ length: 16 }, (_, i) => 'src/f' + i),
      title: 'a'.repeat(80), brief: 'a'.repeat(2000) }),
    task('t3', 'integrator', ['t2']),
    ...teamChecks.map((check, i) => task('t' + (4 + i), 'tester', ['t3'], { check })),
    task('t8', 'reviewer', ['t1', 't2', 't3', 't4', 't5', 't6', 't7']),
  ]);
  Object.assign(input, { sourceId: 'x'.repeat(256), title: 'a'.repeat(100), minutes: 60, concurrency: 4 });
  assert.deepEqual(validateTeam(input), input);
  reject({ ...input, requestLimit: 15 }, 'invalid_request_limit');
  reject(input, 'invalid_concurrency', 3);
  assert.equal(validateTeam({ ...input, requestLimit: 100 }, 10).requestLimit, 100);
  reject({ ...input, concurrency: 5 }, 'invalid_concurrency', 10);
  reject({ ...input, tasks: input.tasks.concat(input.tasks[0]) });
});

test('IDs, text and hard limits are checked without coercion or truncation', () => {
  for (const [key, values] of [
    ['id', ['A'.repeat(32), 'z'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), ['a'.repeat(32)]]],
    ['sourceId', [0, null, ' ', 'x '.repeat(10), 'x'.repeat(257), 'bad\nid']],
    ['title', ['', ' ', false, 'a'.repeat(101), 'a\nb', '\u200b', '\ud800', 'bad\u202e']],
    ['minutes', [0, 61, 1.1, '5', null, NaN]],
    ['requestLimit', [3, 101, 4.1, '4', Infinity, true]],
    ['concurrency', [0, 5, 1.5, '1', NaN, null]],
    ['tasks', [[], [task('t1', 'implementer')], {}, null]],
  ]) {
    for (const value of values) reject({ ...plan(), [key]: value });
  }
  for (const host of [0, -1, 1.5, '2', NaN, Infinity, null]) reject(plan(), 'invalid_concurrency', host);
  for (const [key, values] of [
    ['id', ['t0', 't9', 't01', 'repair', 'constructor', ['t1']]],
    ['role', [null, 'private-marker', 'constructor', ['implementer']]],
    ['title', ['', ' ', 'x'.repeat(81), 'bad\u0000', '\ud800']],
    ['brief', [false, '\r\t\n', 'bad\u007f', 'x'.repeat(2001), '\udc00']],
    ['files', [null, {}, [], [42], Array.from({ length: 17 }, (_, i) => 'f' + i)]],
  ]) {
    for (const value of values) {
      const input = plan();
      input.tasks[0][key] = value;
      reject(input);
    }
  }
});

test('only exact, dense JSON records and lists are accepted and errors never echo input', () => {
  for (const input of [null, false, [], Object.create(plan()), new Proxy(plan(), {
    ownKeys() { throw new Error('private-marker'); },
  })]) reject(input, 'invalid_plan');
  for (const mutate of [
    p => { delete p.minutes; p['minutes '] = 1; },
    p => { delete p.tasks[1].check; p.tasks[1].Check = null; },
    p => { delete p.tasks[0].gate; Object.setPrototypeOf(p.tasks[0], { gate: 'completion' }); },
    p => { p.tasks[0].command = 'private-marker'; },
    p => { p.tasks[0].files['01'] = 'extra'; },
    p => { p.tasks[1].dependsOn[Symbol.iterator] = null; },
    p => { p.tasks[0].dependsOn = new Array(1); },
    p => { delete p.tasks[0].files[0]; },
    p => { delete p.tasks[0]; },
    p => { Object.defineProperty(p, 'hidden', { value: true }); },
    p => { Object.defineProperty(p.tasks[0], 'role', { get() { throw new Error('private-marker'); } }); },
    p => { Object.defineProperty(p.tasks, 0, { get() { throw new Error('private-marker'); } }); },
  ]) {
    const input = plan();
    mutate(input);
    reject(input, 'invalid_plan');
  }
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'private-marker']) {
    const input = plan();
    input.tasks[0] = { ...input.tasks[0], [key]: true };
    reject(input, 'invalid_plan');
    reject({ ...plan(), [key]: true }, 'invalid_plan');
  }
});

test('references must be unique, known and acyclic, including disconnected tasks', () => {
  for (const [dependsOn, code] of [
    [['t1', 't1'], 'invalid_dependency'], [['t3'], 'invalid_dependency'], [['t2'], 'dependency_cycle'],
    [['t1 '], 'invalid_dependency'], [[['t1']], 'invalid_dependency'], [['__proto__'], 'invalid_dependency'],
  ]) reject(plan([task('t1', 'implementer'), task('t2', 'reviewer', dependsOn)]), code);
  reject(plan([task('t1', 'implementer'), task('t1', 'reviewer')]), 'duplicate_task');
  reject(plan([task('t1', 'implementer'), task('t2', 'reviewer', ['t1']),
    task('t3', 'researcher', ['t4']), task('t4', 'researcher', ['t5']),
    task('t5', 'researcher', ['t3'])]), 'dependency_cycle');
});

test('writers precede every test and a single owner approval follows every task', () => {
  const input = plan([
    task('t1', 'implementer'), task('t2', 'integrator', ['t1']),
    task('t3', 'tester', ['t2']), task('t4', 'reviewer', ['t3']),
  ]);
  assert.deepEqual(validateTeam(input), input);
  for (const [index, fields, code] of [
    [0, { check: 'pytest' }, 'invalid_gate'], [1, { gate: 'tests' }, 'invalid_gate'],
    [1, { gate: 'private-marker' }, 'invalid_gate'], [2, { dependsOn: ['t1'] }, 'test_order'],
    [2, { check: null }, 'invalid_check'], [2, { check: 'npm test private-marker' }, 'invalid_check'],
    [2, { gate: 'approval' }, 'invalid_check'], [2, { gate: 'completion' }, 'invalid_check'],
    [2, { files: ['test.js'] }, 'invalid_files'], [3, { files: ['src.js'] }, 'invalid_files'],
    [3, { gate: 'completion' }, 'invalid_reviewer'], [3, { dependsOn: ['t2'] }, 'invalid_reviewer'],
    [3, { role: 'researcher' }, 'invalid_reviewer'], [3, { check: 'node-test' }, 'invalid_gate'],
  ]) {
    const copy = structuredClone(input);
    Object.assign(copy.tasks[index], fields);
    reject(copy, code);
  }
  reject(plan([task('t1', 'researcher'), task('t2', 'reviewer', ['t1'])]), 'missing_writer');
  reject(plan([...input.tasks, task('t5', 'researcher')]), 'invalid_reviewer');
  reject(plan([...input.tasks, task('t5', 'reviewer', ['t4'])]), 'invalid_reviewer');
});

test('team paths respect review exclusions and reject ambiguous Windows and Unicode spellings', () => {
  for (const file of ['Makefile', '.gitignore', '.gitattributes', '.github/workflows/ci.yml',
    'src/fee totals.js', 'docs/résumé.md', 'a'.repeat(255) + '/b/' + 'c'.repeat(254)]) {
    assert.equal(reviewablePath(file), true, file);
    assert.equal(isTeamFile(file), true, file);
  }
  for (const file of [null, undefined, 0, {}, ['foo'], '', '/', 'src/', './src', '../x', 'a/../b',
    'a/./b', '/outside', 'a//b', 'C:relative', 'C:/foo', 'a\\b', '\\\\server\\share', 'a:b',
    'a/../', 'a./b', 'a /b', ' a', 'a/ b', 'a/b.', 'foo ', 'foo|bar', 'a<b', 'a>b', 'a"b',
    '-option', 'src/*.js', 'a?b', '~/x', 'GIT~1/config', 'src/FOOBA~12.JS', 'foo\u0000', 'foo\n',
    'foo\u2028bar', 'foo\u2029bar', 'a\u200db', 'foo\ud800', 're\u0301sume\u0301', 'a／b',
    'a'.repeat(256), 'a'.repeat(255) + '/b/' + 'c'.repeat(255), 'a/CON', 'NuL.txt', 'PRN .js',
    'AUX/file', 'conin$.txt', 'conout$', 'COM9', 'lpt1.csv', 'com¹', 'LPT².txt', '.git/config',
    'x/.GIT/hooks', 'node_modules/p/a', 'a/NODE_MODULES/b', '.ssh/config', '.env', 'a/.npmrc',
    'a/ENV.local', 'a/credentials.json', 'secret-store/file', 'api_key.md', 'db-passwords.txt',
    'private-key', 'id_ed25519.pub', 'id_rsa', 'a.pem', 'b.key', 'c.p12', 'a.PFX', 'a.jks',
    'vault.kdbx', 'tokens.json', 'private-marker/.env']) {
    assert.equal(isTeamFile(file), false, String(file));
    const input = plan();
    input.tasks[0].files = [file];
    reject(input, 'invalid_files');
  }
});

test('aliases and file/directory collisions are invalid even between ordered writers', () => {
  for (const [a, b] of [['a', 'a/b'], ['a/b', 'a'], ['A', 'a/b'], ['src/a', 'src/A'],
    ['Src/a', 'src/b'], ['docs/É.md', 'docs/é.md'], ['fıle', 'FILE'], ['straße', 'STRAẞE']]) {
    const input = plan([task('t1', 'implementer', [], { files: [a] }),
      task('t2', 'integrator', ['t1'], { files: [b] }), task('t3', 'reviewer', ['t2'])]);
    reject(input, 'ambiguous_path');
    const single = plan();
    single.tasks[0].files = [a, b];
    reject(single, 'ambiguous_path');
  }
  const input = plan();
  input.tasks[0].files = ['a', 'a'];
  reject(input, 'duplicate_file');
});

test('every pair sharing an exact file must be ordered, even across a common join', () => {
  const file = { files: ['src/totals.js'] };
  const input = plan([
    task('t2', 'implementer', ['t1'], file), task('t5', 'integrator', ['t2', 't4'], file),
    task('t4', 'implementer', ['t3'], file), task('t1', 'implementer', [], file),
    task('t3', 'researcher', ['t1']), task('t6', 'reviewer', ['t5']),
  ]);
  // t2 and t4 share a predecessor and successor but neither waits for the other.
  reject(input, 'file_conflict');
  input.tasks[4].dependsOn = ['t2'];
  assert.deepEqual(validateTeam(input), input);
  input.tasks[4].dependsOn = ['t1'];
  input.tasks[2].files = ['src/totals-extra.js'];
  assert.deepEqual(validateTeam(input), input);
});
