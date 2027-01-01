import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createTeamRun } from '../src/team-scheduler.js';

const workspace = { tree: 'isolated', branch: 'orbit/test' };
const passed = { status: 'passed', passed: 3, failed: 0, stale: false, checks: 1 };
const task = (id, role, dependsOn = [], fields) => ({
  id, role, title: id, brief: 'private brief ' + id, dependsOn,
  files: role === 'implementer' ? [id + '.js'] : [],
  gate: role === 'reviewer' ? 'approval' : role === 'tester' ? 'tests' : 'completion',
  check: role === 'tester' ? 'node-test' : null, ...fields,
});
const writer = task('t1', 'implementer');
const review = (...ids) => task('t8', 'reviewer', ids);
const checked = [writer, task('t2', 'tester', ['t1']), review('t2')];
const pair = [writer, task('t3', 'implementer'), review('t1', 't3')];
const find = (run, id) => run.snapshot().tasks.find(item => item.id === id);
const revision = run => run.snapshot().revision;
const result = (task, control) => ({ sessionId: task.id + '-' + control.round });
const create = ({ tasks = [writer, review('t1')], requestLimit = 24, ...options } = {}) =>
  createTeamRun({
    plan: { id: 'a'.repeat(32), title: 'Team', sourceId: 'source', concurrency: 2, minutes: 1, requestLimit, tasks },
    prepare: async () => workspace, execute: result, ...options,
  });

test('bounded waves await both tree checks and all siblings before publishing gates or starting successors', async () => {
  const before = Promise.withResolvers(), after = Promise.withResolvers(), slow = Promise.withResolvers();
  const calls = [], sessions = [], changes = [];
  const run = create({
    tasks: [review('t1', 't3', 't5'), task('t3', 'implementer', ['t2']),
      task('t2', 'researcher'), task('t1', 'implementer', [], { gate: 'approval' }), task('t5', 'researcher')],
    prepare() { calls.push('prepare'); return { ...workspace, secret: 'private' }; },
    beforeWave(tasks) {
      calls.push('before ' + tasks.map(t => t.id));
      tasks[0].brief = 'changed';
      return before.promise;
    },
    async execute(input, control) {
      calls.push(input.id);
      sessions.push({ input, control });
      control.session(input.id);
      control.consume();
      if (input.id === 't1') await slow.promise;
      return { sessionId: input.id, handoff: 'private ' + input.id + 'x'.repeat(600), raw: 'private' };
    },
    afterWave(tasks) { calls.push('after ' + tasks.map(t => t.id)); return after.promise; },
    onChange(team) { changes.push(team.revision); team.tasks.length = 0; },
  });
  const start = run.start();
  run.start();
  assert.equal(start.status, 'preparing');
  assert.deepEqual(calls, []);
  await setImmediate();
  assert.deepEqual(calls, ['prepare', 'before t2,t1']);
  before.resolve();
  await setImmediate();
  assert.deepEqual(calls.slice(2), ['t2', 't1']);
  assert.equal(sessions[0].input.brief, 'private brief t2');
  assert.throws(() => sessions[0].control.consume(), { code: 'finished' });
  slow.resolve();
  await setImmediate();
  assert.equal(calls.at(-1), 'after t2,t1');
  assert.equal(find(run, 't1').status, 'running');
  assert.throws(() => run.approve('t1', revision(run)), { code: 'invalid_approval' });
  after.resolve();
  await setImmediate();
  assert.deepEqual(calls.slice(5), ['before t3,t5', 't3', 't5', 'after t3,t5']);
  assert.deepEqual(sessions[2].control.handoffs, [{ id: 't2', text: 'private t2' + 'x'.repeat(590) }]);
  assert.equal(run.snapshot().status, 'waiting');
  assert.equal(run.snapshot().canRepair, false);
  assert.equal(run.busy(), true);
  const old = revision(run);
  run.note(' owner note ', old);
  assert.throws(() => run.approve('t1', old), { code: 'stale_revision' });
  run.approve('t1', revision(run));
  await setImmediate();
  const reviewer = sessions.at(-1).control;
  assert.deepEqual(reviewer.handoffs.map(item => item.id), ['t1', 't3', 't5']);
  assert.deepEqual(reviewer.notes, run.snapshot().notes);
  reviewer.notes[0].text = 'private';
  assert.equal(find(run, 't8').status, 'approval');
  run.approve('t8', revision(run));
  const final = await run.done;
  assert.equal(final.status, 'completed');
  assert.equal(final.requests, 5);
  assert.equal(final.notes[0].text, 'owner note');
  assert.doesNotMatch(JSON.stringify(final), /private|brief|handoff/);
  assert.deepEqual(changes, Array.from({ length: final.revision }, (_, i) => i + 1));
  assert.equal(run.busy(), false);
});

test('a writer can spend the surplus on coding loops and retries while preserving two review requests', async () => {
  const charges = [];
  const run = create({ requestLimit: 8, execute(task, control) {
    for (let i = 0; i < (task.id === 't1' ? 6 : 2); i++) charges.push(control.consume());
    return result(task, control);
  } });
  run.start();
  await setImmediate();
  assert.deepEqual(charges, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(run.snapshot().tasks.map(t => t.requests), [6, 2]);
  assert.equal(run.snapshot().canRepair, false);
  run.approve('t8', revision(run));
  assert.equal((await run.done).requests, 8);
});

test('a refused debit aborts the whole wave immediately, even if caught, and holds the slot through cleanup', async () => {
  const work = Promise.withResolvers(), controls = [], settled = [];
  const run = create({ tasks: pair, requestLimit: 8,
    async execute(task, control) { controls.push(control); await work.promise; return result(task, control); },
    onChange() { throw Error('observer'); }, onSettled(team) { settled.push(team); },
  });
  run.start();
  await setImmediate();
  const [first, second] = controls;
  for (let i = 1; i <= 4; i++) assert.equal(first.consume(), i);
  assert.throws(() => first.consume(), { code: 'request_limit' });
  assert.throws(() => second.consume(), { code: 'request_limit' });
  assert.equal(second.signal.aborted, true);
  assert.equal(run.busy(), true);
  run.dispose();
  assert.deepEqual(settled, []);
  work.resolve();
  const final = await run.done;
  assert.equal(final.code, 'request_limit');
  assert.equal(final.requests, 4);
  assert.equal(final.tasks[2].status, 'blocked');
  assert.deepEqual(settled, [final]);
  assert.equal(run.busy(), false);
});

test('test gates require positive, current, unambiguous passing counts and expose only safe evidence', async () => {
  for (const evidence of [undefined, { ...passed, status: 'private' }, { ...passed, passed: 0 },
    { ...passed, passed: '1' }, { ...passed, failed: undefined }, { ...passed, failed: 1 },
    { ...passed, stale: true }, { ...passed, status: 'blocked', output: 'private' }]) {
    const run = create({ tasks: checked, execute: (task, control) => ({ ...result(task, control), evidence }) });
    run.start();
    await setImmediate();
    assert.equal(find(run, 't2').status, 'failed');
    assert.equal(find(run, 't8').status, 'blocked');
    assert.equal(run.snapshot().status, 'waiting');
    assert.equal(run.snapshot().canRepair, true);
    assert.doesNotMatch(JSON.stringify(run.snapshot()), /private/);
    assert.throws(() => run.approve('t2', revision(run)), { code: 'invalid_approval' });
    run.cancel();
    assert.equal(find(run, 't2').status, 'failed');
  }
});

test('failed tests only block successors, then owner repair reruns every test and review in the original budget', async () => {
  const calls = [], waves = [], controls = [], retry = Promise.withResolvers();
  const tasks = [writer, task('t2', 'integrator', ['t1'], { files: ['t1.js', 'new.js'] }),
    task('t3', 'tester', ['t2']), task('t4', 'tester', ['t2']), task('t5', 'tester', ['t3']),
    task('t6', 'researcher', ['t4'], { gate: 'approval' }), review('t5', 't6')];
  const run = create({ tasks, requestLimit: 15,
    beforeWave(tasks) { waves.push('before ' + tasks.map(t => t.id)); },
    afterWave(tasks) { waves.push('after ' + tasks.map(t => t.id)); },
    async execute(task, control) {
      calls.push(task);
      controls.push(control);
      control.session(result(task, control).sessionId);
      control.consume();
      if (control.round) control.consume();
      if (task.id === 't3' && control.round) await retry.promise;
      const failed = task.id === 't3' && !control.round;
      return { ...result(task, control), handoff: failed ? 'old failure' : 'current',
        evidence: failed ? { status: 'failed', failed: 1 } : passed };
    },
  });
  const { deadline } = run.start();
  await setImmediate();
  assert.deepEqual(calls.map(t => t.id), ['t1', 't2', 't3', 't4', 't6']);
  assert.equal(find(run, 't3').status, 'failed');
  assert.equal(find(run, 't5').status, 'blocked');
  assert.equal(run.snapshot().canRepair, false);
  run.approve('t6', revision(run));
  assert.equal(run.snapshot().canRepair, true);
  const rev = revision(run);
  assert.throws(() => run.repair(' ', rev), { code: 'invalid_feedback' });
  assert.throws(() => run.repair('x'.repeat(1601), rev), { code: 'invalid_feedback' });
  assert.throws(() => run.repair('feedback', rev - 1), { code: 'stale_revision' });
  const next = run.repair('private feedback', rev);
  assert.equal(next.tasks.at(-1).id, 'repair');
  assert.equal(find(run, 't3').evidence, undefined);
  assert.equal(find(run, 't4').sessionId, undefined);
  await setImmediate();
  assert.deepEqual(calls[5], task('repair', 'integrator', ['t1', 't2'],
    { title: 'Repair', brief: 'private feedback', files: ['t1.js', 'new.js'] }));
  assert.equal(find(run, 't3').sessionId, 't3-1');
  assert.throws(() => controls[2].consume(), { code: 'finished' });
  controls[2].session('stale');
  assert.equal(find(run, 't3').sessionId, 't3-1');
  assert.equal(find(run, 't5').status, 'waiting');
  retry.resolve();
  await setImmediate();
  assert.deepEqual(calls.slice(5).map(t => t.id), ['repair', 't3', 't4', 't5', 't8']);
  assert.deepEqual(waves.slice(-8), ['before repair', 'after repair', 'before t3,t4', 'after t3,t4',
    'before t5', 'after t5', 'before t8', 'after t8']);
  assert.equal(controls[8].handoffs.find(item => item.id === 't3').text, 'current');
  assert.equal(find(run, 't8').status, 'approval');
  assert.throws(() => run.repair('again', revision(run)), { code: 'repair_unavailable' });
  run.approve('t8', revision(run));
  const final = await run.done;
  assert.equal(final.status, 'completed');
  assert.equal(final.deadline, deadline);
  assert.equal(final.requests, 15);
  assert.equal(final.tasks.reduce((sum, task) => sum + task.requests, 0), 15);
  assert.doesNotMatch(JSON.stringify(final), /private|old failure/);
});

test('repair during review retires old sessions and requires fresh independent inspection', async () => {
  for (const reuse of [false, true]) {
    const run = create({ execute(task, control) {
      if (reuse && task.role === 'reviewer') return { sessionId: 'same-reviewer' };
      return result(task, control);
    } });
    run.start();
    await setImmediate();
    assert.equal(run.snapshot().canRepair, true);
    run.repair('one more pass', revision(run));
    await setImmediate();
    assert.equal(run.snapshot().canRepair, false);
    if (reuse) assert.equal((await run.done).code, 'invalid_session');
    else {
      assert.equal(find(run, 't8').sessionId, 't8-1');
      assert.equal(find(run, 't8').status, 'approval');
      run.approve('t8', revision(run));
      assert.equal((await run.done).status, 'completed');
    }
  }
});

test('insufficient remaining budget or a second failed gate ends the run without review', async () => {
  for (const requestLimit of [6, 20]) {
    const run = create({ tasks: checked, requestLimit, execute(task, control) {
      control.consume();
      return result(task, control);
    } });
    run.start();
    await setImmediate();
    if (requestLimit === 20) {
      run.repair('fix it', revision(run));
      await setImmediate();
    }
    assert.equal(run.snapshot().status, 'failed');
    assert.equal((await run.done).code, 'tests_failed');
    assert.equal(find(run, 't2').status, 'failed');
    assert.equal(find(run, 't8').sessionId, undefined);
  }
});

test('abort during preparation, wave checks or execution keeps the run busy until that operation exits', async () => {
  for (const phase of ['prepare', 'beforeWave', 'execute', 'afterWave']) {
    const gate = Promise.withResolvers();
    let signal, settled = 0;
    const run = create({ [phase]: (...args) => { signal = args.at(-1).signal; return gate.promise; },
      onSettled() { settled++; } });
    run.start();
    await setImmediate();
    if (phase === 'prepare') run.dispose();
    else run.cancel();
    assert.equal(signal.aborted, true);
    assert.equal(run.busy(), true);
    assert.equal(settled, 0);
    gate.reject(Error('late failure'));
    const final = await run.done;
    assert.equal(final.status, phase === 'prepare' ? 'interrupted' : 'cancelled');
    run.cancel();
    run.dispose();
    assert.equal(settled, 1);
    assert.equal(run.busy(), false);
    assert.equal(find(run, 't8').sessionId, undefined);
  }
});

test('observer failures are isolated, hook failures suppress gates, and thrown diagnostics stay private', async () => {
  for (const phase of ['prepare', 'beforeWave', 'execute', 'afterWave']) {
    const run = create({
      [phase]() { throw { get code() { throw Error('private diagnostic'); } }; },
      onChange: async () => { throw Error('observer'); },
    });
    run.start();
    const final = await run.done;
    assert.equal(final.code, phase === 'execute' ? 'execution_failed' : 'worktree_failed');
    assert.equal(final.status, 'failed');
    assert.equal(find(run, 't8').status, 'blocked');
    assert.doesNotMatch(JSON.stringify(final), /private/);
  }
});

test('cancelling before dispatch never prepares the worktree or replays a later start', async () => {
  let preparations = 0;
  const run = create({ prepare() { preparations++; return workspace; } });
  assert.equal(run.busy(), true);
  run.start();
  run.cancel();
  assert.equal((await run.done).status, 'cancelled');
  run.start();
  await setImmediate();
  assert.equal(preparations, 0);
  assert.equal(run.busy(), false);
});

test('one wall deadline includes owner waits and adding notes cannot extend it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const run = create();
  run.start();
  await setImmediate();
  const rev = revision(run);
  for (const text of [' ', 'x'.repeat(501), '\0']) {
    assert.throws(() => run.note(text, rev), { code: 'invalid_note' });
  }
  for (let i = 0; i < 12; i++) run.note('note', revision(run));
  assert.throws(() => run.note('extra', revision(run)), { code: 'invalid_note' });
  t.mock.timers.tick(59999);
  assert.equal(run.snapshot().status, 'waiting');
  t.mock.timers.tick(1);
  assert.equal((await run.done).code, 'timeout');
  assert.throws(() => run.approve('t8', revision(run)), { code: 'inactive' });
});

test('a delayed timer cannot authorize another attempt or accept a late result', async () => {
  const gate = Promise.withResolvers();
  let now = 0, control;
  const run = create({ clock: () => now, execute(task, current) { control = current; return gate.promise; } });
  run.start();
  await setImmediate();
  now = 60000;
  assert.throws(() => control.consume(), { code: 'timeout' });
  assert.equal(control.signal.aborted, true);
  assert.equal(run.busy(), true);
  gate.resolve({ sessionId: 'late' });
  assert.equal((await run.done).requests, 0);
  assert.equal(find(run, 't1').sessionId, undefined);
});
