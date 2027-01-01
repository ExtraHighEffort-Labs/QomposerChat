import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createAgentQueue } from '../src/agent-queue.js';

const job = (n, fields) => ({
  id: n.toString(16).padStart(32, '0'), sourceId: 'source', task: ' private task ', ...fields,
});
const run = (queue, n) => queue.list().find(item => item.id === job(n).id);

test('validates inputs before accepting any work', () => {
  const execute = () => {};
  for (const concurrency of [0, -1, 1.5, '1', 33]) {
    assert.throws(() => createAgentQueue({ execute, concurrency }), { code: 'invalid_queue' });
  }
  const queue = createAgentQueue({ execute });
  for (const [key, values, code] of [
    ['id', [undefined, 'a'.repeat(31), 'A'.repeat(32), 'g'.repeat(32), 'a'.repeat(33)], 'invalid_id'],
    ['sourceId', [null, 1, ' '], 'invalid_source'],
    ['task', [false, ' \n ', 'x'.repeat(4001)], 'invalid_task'],
    ['review', [null, 'false', 0], 'invalid_review'],
    ['requestLimit', [0, 51, 1.1, '12'], 'invalid_request_limit'],
    ['minutes', [0, 61, NaN, 1.1, '1'], 'invalid_minutes'],
  ]) {
    for (const value of values) assert.throws(() => queue.enqueue(job(1, { [key]: value })), { code });
  }
  assert.throws(() => queue.enqueue(null), { code: 'invalid_job' });
  assert.deepEqual(queue.list(), []);
  queue.enqueue(job(1, { task: 'x'.repeat(4000), requestLimit: 50, minutes: 60, review: false }));
  queue.dispose();
});

test('normalizes private input, rejects conflicting retries and exposes detached public snapshots', async () => {
  const calls = [];
  const changes = [];
  const files = ['one.js'];
  const evidence = { status: 'failed', edits: 1, failures: 1, checks: 1, passed: 0, failed: 1, stale: false };
  const queue = createAgentQueue({
    onChange: () => changes.push(queue.list()[0].status),
    execute(input, control) {
      calls.push(input);
      control.update({ status: 'running', branch: 'test', tree: 'local', workerId: 'worker',
        reviewerId: 'reviewer', evidence: { ...evidence, task: input.task }, total: 1, files,
        task: input.task, result: input.task, verified: true, requests: 100, id: 'wrong' });
      control.update({ status: 'completed', requestLimit: 100 });
      return { task: input.task, verified: true };
    },
  });
  const first = queue.enqueue(job(1, { extra: 'ignored' }));
  assert.equal(first.status, 'queued');
  assert.ok(Number.isInteger(first.updatedAt));
  const retry = job(1, { task: 'private task', minutes: 20, review: true, requestLimit: 12 });
  assert.deepEqual(queue.enqueue(retry), first);
  first.requests = 999;
  for (const conflict of [{ task: 'other' }, { sourceId: 'other' }, { review: false },
    { requestLimit: 1 }, { minutes: 1 }]) {
    assert.throws(() => queue.enqueue(job(1, conflict)), { code: 'id_conflict' });
  }
  assert.equal(calls.length, 0);
  await setImmediate();
  assert.deepEqual(calls, [retry]);
  assert.deepEqual(changes, ['queued', 'preparing', 'running', 'running', 'completed']);
  files.push('two.js');
  const completed = queue.enqueue(retry);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.requestLimit, 12);
  assert.equal(completed.requests, 0);
  assert.equal(completed.branch, 'test');
  assert.equal(completed.tree, 'local');
  assert.equal(completed.workerId, 'worker');
  assert.equal(completed.reviewerId, 'reviewer');
  assert.deepEqual(completed.evidence, evidence);
  completed.evidence.status = 'passed';
  assert.deepEqual(run(queue, 1).evidence, evidence);
  assert.equal(completed.total, 1);
  assert.deepEqual(completed.files, ['one.js']);
  completed.files.push('three.js');
  assert.deepEqual(run(queue, 1).files, ['one.js']);
  assert.doesNotMatch(JSON.stringify(queue.list()), /private task|verified|"task"|"result"/);
  await setImmediate();
  assert.equal(calls.length, 1);
});

test('FIFO holds both slots through cancellation and suppresses late updates', async () => {
  const started = [];
  const queue = createAgentQueue({ execute(input, control) {
    const gate = Promise.withResolvers();
    started.push({ id: input.id, control, gate });
    return gate.promise;
  } });
  const ids = [1, 2, 3, 4, 5].map(n => queue.enqueue(job(n)).id);
  assert.deepEqual(queue.list().map(item => item.id), ids.toReversed());
  await setImmediate();
  assert.deepEqual(started.map(item => item.id), ids.slice(0, 2));
  assert.equal(queue.cancel(ids[2]).status, 'cancelled');
  const cancelled = queue.cancel(ids[0]);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(queue.cancel(ids[0]), cancelled);
  assert.equal(queue.cancel('missing'), null);
  const { control, gate } = started[0];
  assert.equal(control.signal.aborted, true);
  control.update({ status: 'running', branch: 'late' });
  assert.throws(() => control.consume(), { code: 'cancelled' });
  await setImmediate();
  assert.equal(started.length, 2);
  started[1].gate.resolve();
  await setImmediate();
  assert.equal(started[2].id, ids[3]);
  assert.equal(started.length, 3);
  gate.reject(new Error('late failure'));
  await setImmediate();
  assert.deepEqual(run(queue, 1), cancelled);
  assert.equal(started[3].id, ids[4]);
  assert.equal(queue.cancel(ids[1]).status, 'completed');
  assert.throws(() => started[1].control.consume());
  started[2].gate.resolve();
  started[3].gate.resolve();
  await setImmediate();
  assert.equal(run(queue, 5).status, 'completed');
});

test('consume synchronously limits all attempts across worker and reviewer, even if caught', async () => {
  let control;
  const gate = Promise.withResolvers();
  const queue = createAgentQueue({ execute(input, current) {
    control = current;
    return gate.promise;
  } });
  queue.enqueue(job(1, { requestLimit: 2 }));
  await setImmediate();
  control.update({ status: 'running' });
  assert.equal(control.consume(), 1);
  control.update({ status: 'reviewing', requests: 0, requestLimit: 50 });
  assert.equal(run(queue, 1).status, 'reviewing');
  assert.equal(control.consume(), 2);
  assert.equal(control.signal.aborted, false);
  assert.throws(() => control.consume(), { code: 'request_limit' });
  assert.equal(control.signal.aborted, true);
  assert.throws(() => control.consume(), { code: 'request_limit' });
  gate.resolve();
  await setImmediate();
  assert.equal(run(queue, 1).requests, 2);
  assert.equal(run(queue, 1).status, 'blocked');
  assert.equal(run(queue, 1).code, 'request_limit');
});

test('deadlines start at dispatch and timeout does not release a busy slot', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const gate = Promise.withResolvers();
  const controls = [];
  const queue = createAgentQueue({ concurrency: 1, execute(input, control) {
    controls.push(control);
    return gate.promise;
  } });
  queue.enqueue(job(1, { minutes: 1 }));
  queue.enqueue(job(2, { minutes: 1 }));
  await setImmediate();
  t.mock.timers.tick(59999);
  assert.equal(controls[0].signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(controls[0].signal.aborted, true);
  assert.throws(() => controls[0].consume(), { code: 'timeout' });
  assert.equal(run(queue, 1).code, 'timeout');
  assert.equal(run(queue, 2).status, 'queued');
  gate.resolve();
  await setImmediate();
  assert.equal(run(queue, 1).status, 'failed');
  assert.equal(run(queue, 2).status, 'completed');
  assert.equal(run(queue, 2).startedAt, 61000);
});

test('sync throws and rejections expose only safe codes and keep the queue moving', async () => {
  const queue = createAgentQueue({ concurrency: 1, execute(input) {
    if (input.id === job(1).id) throw Object.assign(new Error(input.task), { code: input.task });
    if (input.id === job(3).id) throw { get code() { throw new Error(input.task); } };
    return Promise.reject(Object.assign(new Error(input.task), { code: 'review_failed' }));
  } });
  queue.enqueue(job(1));
  queue.enqueue(job(2));
  queue.enqueue(job(3));
  await setImmediate();
  assert.equal(run(queue, 1).status, 'failed');
  assert.equal(run(queue, 1).code, 'execution_failed');
  assert.equal(run(queue, 2).code, 'review_failed');
  assert.equal(run(queue, 3).code, 'execution_failed');
  assert.doesNotMatch(JSON.stringify(queue.list()), /private task/);
});

test('observer failures cannot change the budget or release a busy slot', async () => {
  let changes = 0;
  const gate = Promise.withResolvers();
  const queue = createAgentQueue({
    concurrency: 1,
    onChange() {
      if (++changes % 2) throw new Error('sync');
      return Promise.reject(new Error('async'));
    },
    execute(input, control) {
      control.consume();
      return gate.promise;
    },
  });
  queue.enqueue(job(1));
  queue.enqueue(job(2));
  await setImmediate();
  assert.equal(run(queue, 1).requests, 1);
  assert.equal(run(queue, 2).status, 'queued');
  gate.resolve();
  await setImmediate();
  assert.equal(run(queue, 2).status, 'completed');
  assert.equal(run(queue, 2).requests, 1);
});

test('consume rejects an elapsed deadline before the timer callback runs', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let control;
  const gate = Promise.withResolvers();
  const queue = createAgentQueue({ execute(input, current) {
    control = current;
    return gate.promise;
  } });
  queue.enqueue(job(1, { minutes: 1 }));
  await setImmediate();
  t.mock.timers.setTime(61001);
  assert.throws(() => control.consume(), { code: 'timeout' });
  assert.equal(control.signal.aborted, true);
  gate.resolve();
  await setImmediate();
  assert.equal(run(queue, 1).requests, 0);
  assert.equal(run(queue, 1).status, 'failed');
});

test('dispose interrupts all jobs without draining or accepting new work', async () => {
  const gate = Promise.withResolvers();
  const signals = [];
  const queue = createAgentQueue({ execute(input, { signal }) {
    signals.push(signal);
    return gate.promise;
  } });
  for (let n = 0; n < 32; n++) queue.enqueue(job(n));
  assert.throws(() => queue.enqueue(job(32)), { code: 'queue_full' });
  assert.equal(queue.enqueue(job(0)).status, 'queued');
  await setImmediate();
  queue.dispose();
  queue.dispose();
  gate.resolve();
  await setImmediate();
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true]);
  assert.ok(queue.list().every(item => item.status === 'interrupted'));
  assert.throws(() => queue.enqueue(job(32)), { code: 'disposed' });
});

test('bounded history keeps active jobs and rejects stale retries after eviction', async () => {
  const gate = Promise.withResolvers();
  const queue = createAgentQueue({ execute: () => gate.promise });
  queue.enqueue(job(0));
  await setImmediate();
  for (let n = 1; n <= 101; n++) queue.cancel(queue.enqueue(job(n)).id);
  assert.equal(queue.list().length, 100);
  assert.equal(queue.list().at(-1).id, job(0).id);
  assert.equal(queue.list()[0].id, job(101).id);
  assert.throws(() => queue.enqueue(job(1)), { code: 'stale_id' });
  assert.throws(() => queue.enqueue(job(2, { task: 'changed' })), { code: 'stale_id' });
  gate.resolve();
  await setImmediate();
  assert.equal(run(queue, 0).status, 'completed');
});
