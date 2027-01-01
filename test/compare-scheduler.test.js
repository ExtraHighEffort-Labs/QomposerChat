import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createComparison } from '../src/compare-scheduler.js';

const base = 'c'.repeat(40);
const workspace = ({ id }) => ({ tree: 'C:/pool/' + id, branch: 'orbit/' + id, base });
const passed = { status: 'passed', passed: 3, failed: 0, checks: 1, stale: false };
const session = (id, role) => 'session-orbit-' + id.repeat(31) +
  ['architect', 'editor', 'tester', 'reviewer', 'judge'].indexOf(role) + (role === 'reviewer' ? '-review' : '-worker');
const variant = (id, mode = 'flash') => ({ id, mode, name: id, focus: 'private focus ' + id });
function execute({ id }, role, control) {
  const sessionId = session(id, role);
  control.session(sessionId);
  control.consume();
  return { sessionId, files: ['changed.js'], added: 5, removed: 0, evidence: { ...passed, output: 'private' },
    issueSummary: 'Check coverage.', recommended: 'b', reason: 'Smaller change.',
    winner: 'a', handoff: 'private', raw: 'private' };
}
function create({ plan, ...hooks } = {}) {
  return createComparison({
    plan: { id: '1'.repeat(32), title: 'Compare', sourceId: 'source', brief: 'private brief',
      files: ['changed.js', 'private.js'], check: 'node-test', review: false, requestLimit: 24,
      minutes: 1, concurrency: 2, variants: [variant('a'), variant('b')], ...plan },
    prepare: workspace, execute, ...hooks,
  });
}
async function complete(options) {
  const run = create(options);
  run.start();
  return run.done;
}

test('all allocations precede spending, free slots refill and the judge sees only checked public results', async () => {
  const first = Promise.withResolvers(), slow = Promise.withResolvers();
  const prepared = [], calls = [], revisions = [], settled = [];
  let candidates, concurrent = 0, peak = 0;
  const run = create({
    plan: { review: true, variants: [variant('a', 'architect'), variant('b'), variant('c')] },
    async prepare(input) {
      prepared.push(input.id);
      input.focus = 'mutated';
      if (input.id === 'a') await first.promise;
      return { ...workspace(input), base: 'd'.repeat(64), metadata: 'private' };
    },
    async execute(input, role, control) {
      calls.push([input.id, role, input.focus, prepared.length]);
      input.focus = 'mutated';
      const result = execute(input, role, control);
      control.usage({ inputTokens: 100, outputTokens: 0, raw: 'private' });
      if (role === 'architect') await slow.promise;
      if (input.id === 'c' && role === 'tester') result.evidence = { ...passed, stale: true };
      if (role === 'judge') {
        candidates = structuredClone(control.candidates);
        control.candidates[0].files.length = 0;
      }
      return result;
    },
    async onChange(snapshot) {
      peak = Math.max(peak, ++concurrent);
      revisions.push(snapshot.revision);
      snapshot.variants.length = 0;
      await Promise.resolve();
      concurrent--;
    },
    onSettled(value) { settled.push(value); },
  });
  assert.equal(run.start().status, 'preparing');
  run.start();
  await setImmediate();
  assert.deepEqual(prepared, ['a']);
  assert.deepEqual(calls, []);
  first.resolve();
  await setImmediate();
  assert.deepEqual(prepared, ['a', 'b', 'c']);
  assert.deepEqual(run.snapshot().variants.map(v => v.status), ['running', 'passed', 'failed']);
  assert.equal(run.snapshot().judge, undefined);
  slow.resolve();
  const final = await run.done;
  assert.equal(final.status, 'completed');
  assert.equal(final.base, 'd'.repeat(64));
  assert.deepEqual(calls.filter(([id]) => id === 'a').map(([, role]) => role),
    ['architect', 'editor', 'tester', 'reviewer', 'judge']);
  assert.ok(calls.every(([id, , focus, n]) => focus === 'private focus ' + id && n === 3));
  assert.deepEqual(candidates, final.variants.slice(0, 2));
  assert.deepEqual(final.variants.map(v => v.requests), [4, 3, 2]);
  assert.deepEqual(final.variants[0].evidence, passed);
  assert.deepEqual(final.variants[0].files, ['changed.js']);
  assert.equal(final.variants[0].added, 5);
  assert.equal(final.variants[0].removed, 0);
  assert.equal(final.variants[0].issueSummary, 'Check coverage.');
  assert.equal(final.variants[2].issueSummary, undefined);
  assert.equal(final.variants[2].stages.at(-1).status, 'cancelled');
  assert.equal(final.requests, 10);
  assert.deepEqual(final.judge, { role: 'judge', status: 'passed', requests: 1,
    sessionId: session('a', 'judge'), inputTokens: 100, outputTokens: 0 });
  assert.equal(final.recommended, 'b');
  assert.equal(final.reason, 'Smaller change.');
  assert.equal(peak, 1);
  assert.deepEqual(revisions, Array.from({ length: final.revision }, (_, i) => i + 1));
  assert.deepEqual(settled, [final]);
  assert.doesNotMatch(JSON.stringify(final), /private|winner|brief|focus|handoff/);
  assert.equal(run.busy(), false);
});

test('bad or duplicate allocations and a changed base fail before any dispatch', async () => {
  for (const invalid of [{ base: 'a'.repeat(40) }, { base: 'deadbeef' }, { base: undefined },
    { tree: ' ' }, { tree: 'C:/pool/a' }, { tree: 'c:/POOL/./A/' }, { branch: 'orbit/a' }, { branch: null }]) {
    let calls = 0;
    const final = await complete({
      prepare: input => ({ ...workspace(input), ...(input.id === 'b' && invalid) }),
      execute() { calls++; },
    });
    assert.equal(final.status, 'failed');
    assert.equal(final.code, 'worktree_failed');
    assert.equal(final.requests, 0);
    assert.equal(calls, 0);
  }
  const failed = await complete({ prepare() { throw { get code() { throw Error('private'); } }; } });
  assert.equal(failed.code, 'worktree_failed');
  assert.doesNotMatch(JSON.stringify(failed), /private/);
});

test('a refused retry is sticky, preserves a running peer and releases the unused tester allowance', async () => {
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const controls = [];
  const run = create({ plan: { requestLimit: 9 }, async execute(input, role, control) {
    if (role === 'tester') {
      control.consume();
      return execute(input, role, control);
    }
    controls.push(control);
    await gates[input.id === 'a' ? 0 : 1].promise;
    return { sessionId: session(input.id, role), files: ['changed.js'] };
  } });
  run.start();
  await setImmediate();
  const [a, b] = controls;
  assert.deepEqual([a.consume(), b.consume(), a.consume(), a.consume()], [1, 2, 3, 4]);
  assert.throws(() => a.consume(), { code: 'request_limit' });
  assert.throws(() => a.consume(), { code: 'request_limit' });
  assert.equal(a.signal.aborted, true);
  a.usage({ inputTokens: 77, outputTokens: 4 });
  assert.equal(b.signal.aborted, false);
  assert.deepEqual([b.consume(), b.consume(), b.consume()], [5, 6, 7]);
  b.usage({ inputTokens: -1, outputTokens: 42 });
  gates[1].resolve();
  await setImmediate();
  assert.equal(run.busy(), true);
  assert.throws(() => b.consume(), { code: 'finished' });
  b.usage({ inputTokens: 1, outputTokens: 1 });
  b.session('late');
  gates[0].resolve();
  const final = await run.done;
  assert.equal(final.status, 'completed');
  assert.equal(final.requests, 9);
  assert.equal(final.variants[0].code, 'request_limit');
  assert.equal(final.variants[0].stages[0].inputTokens, 77);
  assert.deepEqual(final.variants.map(v => v.requests), [3, 6]);
  assert.deepEqual(final.variants[1].stages.map(s => [s.requests, s.inputTokens, s.outputTokens]),
    [[4, null, 42], [2, null, null]]);
});

test('a lone editor cannot use the waiting alternative’s share or the potential judge’s last attempt', async () => {
  const roles = [];
  const final = await complete({
    plan: { requestLimit: 13, concurrency: 1, review: true },
    execute(input, role, control) {
      roles.push([input.id, role]);
      const result = execute(input, role, control);
      const attempts = role !== 'editor' ? 2 : input.id === 'a' ? 3 : 7;
      for (let i = 1; i < attempts; i++) control.consume();
      return result;
    },
  });
  assert.deepEqual(roles, [['a', 'editor'], ['b', 'editor'], ['b', 'tester'], ['b', 'reviewer']]);
  assert.equal(final.variants[0].code, 'request_limit');
  assert.deepEqual(final.variants.map(v => v.requests), [2, 11]);
  assert.equal(final.requests, 13);
  assert.equal(final.status, 'completed');
  assert.equal(final.judge, undefined);
});

test('each future role keeps two attempts and the last request belongs to the advisory judge', async () => {
  const attempts = [];
  let denied;
  const final = await complete({
    plan: { variants: [variant('a', 'architect'), variant('b')], requestLimit: 15, concurrency: 1, review: true },
    execute(input, role, control) {
      for (let i = 0; i < 2; i++) {
        try { attempts.push(control.consume()); } catch (error) { denied = [role, error.code]; }
      }
      return { sessionId: session(input.id, role), files: ['changed.js'], evidence: passed,
        recommended: 'b', reason: 'Should be ignored.' };
    },
  });
  assert.deepEqual(attempts, Array.from({ length: 15 }, (_, i) => i + 1));
  assert.deepEqual(denied, ['judge', 'request_limit']);
  assert.equal(final.requests, 15);
  assert.equal(final.judge.requests, 1);
  assert.equal(final.judge.status, 'failed');
  assert.equal(final.status, 'completed');
  assert.equal(final.recommended, undefined);
  assert.equal(final.reason, undefined);
  assert.deepEqual(final.variants.map(v => v.status), ['passed', 'passed']);
});

test('incomplete, stale or contradictory evidence cannot earn review or a passing result', async () => {
  for (const evidence of [undefined, {}, { ...passed, status: 'private' }, { ...passed, passed: 0 },
    { ...passed, passed: '1' }, { ...passed, failed: undefined }, { ...passed, failed: 1 },
    { ...passed, stale: true }, { ...passed, stale: 'false' }, { ...passed, checks: '1' },
    { ...passed, checks: 0 }, { ...passed, checks: 2 }]) {
    const final = await complete({ plan: { review: true }, execute(input, role, control) {
      return { ...execute(input, role, control), evidence };
    } });
    assert.equal(final.status, 'failed');
    assert.equal(final.judge, undefined);
    assert.equal(final.requests, 4);
    assert.ok(final.variants.every(v => v.code === 'tests_failed' && v.stages.at(-1).status === 'cancelled'));
    assert.doesNotMatch(JSON.stringify(final), /private/);
  }
});

test('a new stage cannot claim the source or another stage’s native session', async () => {
  for (const used of [session('a', 'editor'), session('c', 'editor')]) {
    const final = await complete({
      plan: { sourceId: session('c', 'editor'), concurrency: 1 },
      execute(input, role, control) {
        if (input.id === 'b') control.session(used);
        return execute(input, role, control);
      },
    });
    assert.equal(final.variants[0].status, 'passed');
    assert.equal(final.variants[1].code, 'invalid_session');
    assert.equal(final.variants[1].requests, 0);
    assert.equal(final.variants[1].stages[0].sessionId, undefined);
  }
});

test('invalid sessions, file claims and exceptions fail only the affected lane, with no judge for one pass', async () => {
  for (const [code, bad] of [
    ['invalid_session', c => c.session(session('a', 'editor'))],
    ['invalid_session', c => c.session(session('b', 'reviewer'))],
    ['invalid_session', c => c.session('private')],
    ['invalid_session', () => ({ sessionId: session('c', 'editor') })],
    ['task_failed', () => ({ files: [] })],
    ['task_failed', () => ({ files: ['private.other'] })],
    ['task_failed', () => ({ files: ['changed.js', 'changed.js'] })],
    ['permission_denied', () => { throw { code: 'permission_denied', message: 'private' }; }],
    ['execution_failed', () => { throw { code: 'private' }; }],
  ]) {
    const final = await complete({ plan: { review: true, concurrency: 1 }, execute(input, role, control) {
      const result = execute(input, role, control);
      if (input.id === 'b' && role === 'editor') return { ...result, ...bad(control) };
      return result;
    } });
    assert.equal(final.status, 'completed');
    assert.equal(final.variants[1].code, code);
    assert.equal(final.variants[1].requests, 1);
    assert.equal(final.judge, undefined);
    assert.doesNotMatch(JSON.stringify(final), /private/);
  }
});

test('missing, invalid or failed advice never selects a winner or disqualifies checked alternatives', async () => {
  for (const bad of [undefined, { recommended: 'c' }, { reason: ' ' }, { reason: 'x'.repeat(501) }, null]) {
    const final = await complete({ plan: { review: true }, execute(input, role, control) {
      const result = execute(input, role, control);
      if (role !== 'judge') return result;
      if (bad === null) throw Error('private');
      return bad && { ...result, ...bad };
    } });
    assert.equal(final.status, 'completed');
    assert.equal(final.judge.status, 'failed');
    assert.equal(final.judge.requests, 1);
    assert.deepEqual(final.variants.map(v => v.status), ['passed', 'passed']);
    assert.doesNotMatch(JSON.stringify(final), /recommended|reason|winner|private/);
  }
});

test('cancellation before dispatch is permanent, including disposal before start', async () => {
  for (const before of [true, false]) {
    let prepared = 0, settled = 0;
    const run = create({ prepare() { prepared++; }, onSettled() { settled++; } });
    if (before) run.dispose();
    else { run.start(); run.cancel(); }
    run.start();
    const final = await run.done;
    run.cancel();
    run.dispose();
    assert.equal(final.status, before ? 'interrupted' : 'cancelled');
    assert.ok(final.variants.every(v => v.stages.every(s => s.status === final.status)));
    assert.equal(prepared, 0);
    assert.equal(settled, 1);
  }
});

test('cancel signals preparation, active and pending work, or judging, and holds the slot until cleanup', async () => {
  for (const phase of ['prepare', 'editor', 'judge']) {
    const gate = Promise.withResolvers(), settled = [];
    const controls = [];
    const run = create({
      plan: { review: true, variants: [variant('a'), variant('b'), variant('c')] },
      prepare(input, control) {
        if (phase !== 'prepare') return workspace(input);
        controls.push(control);
        return gate.promise;
      },
      execute(input, role, control) {
        if (phase !== role) return execute(input, role, control);
        controls.push(control);
        return gate.promise;
      },
      onSettled(value) { settled.push(value); },
    });
    run.start();
    await setImmediate();
    const stopped = run.cancel();
    assert.equal(controls.length, phase === 'editor' ? 2 : 1);
    for (const control of controls) {
      assert.equal(control.signal.aborted, true);
      if (control.consume) assert.throws(() => control.consume(), { code: 'cancelled' });
    }
    assert.equal(run.busy(), true);
    assert.deepEqual(settled, []);
    if (phase === 'editor') assert.equal(stopped.variants[2].status, 'cancelled');
    if (phase === 'judge') assert.equal(stopped.judge.status, 'cancelled');
    run.dispose();
    gate.reject(Error('private'));
    assert.deepEqual(await run.done, stopped);
    assert.deepEqual(settled, [stopped]);
    assert.equal(run.busy(), false);
  }
});

test('journal failure prevents admission, aborts in-flight work, and revokes unacknowledged completion', async () => {
  for (const phase of ['preparing', 'running', 'completed']) {
    let prepared = 0, dispatched = 0;
    const final = await complete({
      prepare(input) { prepared++; return workspace(input); },
      execute(...args) { dispatched++; return execute(...args); },
      async onChange(value) {
        if (value.status !== phase) return;
        if (phase === 'running') throw Error('private');
        return false;
      },
    });
    assert.equal(final.status, 'failed');
    assert.equal(final.code, 'history_unavailable');
    assert.equal(prepared, phase === 'preparing' ? 0 : 2);
    assert.equal(dispatched, phase === 'completed' ? 4 : 0);
  }
  const gate = Promise.withResolvers(), journal = Promise.withResolvers();
  const signals = [];
  const run = create({
    execute(input, role, control) { signals.push(control.signal); control.consume(); return gate.promise; },
    onChange(value) { if (value.requests) return journal.promise; },
  });
  run.start();
  await setImmediate();
  journal.resolve(false);
  await setImmediate();
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(run.busy(), true);
  gate.resolve();
  const final = await run.done;
  assert.equal(final.requests, 2);
  assert.equal(final.code, 'history_unavailable');
});

test('an unresolved final write holds the reservation and settlement receives a detached snapshot once', async () => {
  const write = Promise.withResolvers();
  let calls = 0;
  const run = create({
    onChange(value) { if (value.status === 'completed') return write.promise; },
    async onSettled(value) {
      calls++;
      value.variants.length = 0;
      throw Error('private');
    },
  });
  run.start();
  await setImmediate();
  assert.equal(run.busy(), true);
  assert.equal(calls, 0);
  write.resolve(true);
  const final = await run.done;
  run.cancel();
  assert.equal(final.status, 'completed');
  assert.equal(final.variants.length, 2);
  assert.equal(calls, 1);
  assert.equal(run.busy(), false);
});

test('a timed-out judge drains without disqualifying verified alternatives or publishing late advice',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const held=Promise.withResolvers();
  let signal;
  const run=create({plan:{review:true},execute:(variant,role,control)=>{
    const result=execute(variant,role,control);
    if (role!=='judge') return result;
    signal=control.signal;
    return held.promise.then(()=>result);
  }});
  run.start();
  await setImmediate();
  t.mock.timers.tick(60000);
  assert(signal.aborted);
  assert(run.busy());
  held.resolve();
  const final=await run.done;
  assert.equal(final.status,'completed');
  assert.equal(final.judge.status,'failed');
  assert.equal(final.recommended,undefined);
  assert(final.variants.every(v=>v.status==='passed'));
});

test('the deadline includes preparation and cannot be bypassed by a delayed timer or late result', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const gate = Promise.withResolvers();
  let signal;
  const run = create({ prepare(_, control) { signal = control.signal; return gate.promise; } });
  run.start();
  await setImmediate();
  t.mock.timers.tick(60000);
  assert.equal(signal.aborted, true);
  assert.equal(run.busy(), true);
  gate.resolve(workspace(variant('a')));
  assert.equal((await run.done).code, 'timeout');
  let now = 0, current;
  const late = Promise.withResolvers();
  const second = create({ clock: () => now, plan: { concurrency: 1 },
    execute(input, role, control) { current = control; return late.promise; } });
  second.start();
  await setImmediate();
  now = 60000;
  assert.throws(() => current.consume(), { code: 'timeout' });
  late.resolve({ sessionId: session('a', 'editor'), files: ['changed.js'] });
  const final = await second.done;
  assert.equal(final.code, 'timeout');
  assert.equal(final.requests, 0);
  assert.equal(final.variants[0].files, undefined);
});
