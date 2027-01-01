import { createHash } from 'node:crypto';

const capacity = 32;
const historyLimit = 100;
const retiredLimit = 10000;
const stages = new Set(['preparing', 'running', 'reviewing']);
const checkStates = new Set(['unknown', 'passed', 'failed', 'blocked', 'timeout', 'skipped']);
const safeCodes = new Set([
  'blocked', 'source_unavailable', 'worktree_failed', 'worker_failed', 'review_failed',
  'permission_denied', 'request_limit', 'timeout', 'dirty_source', 'review_incomplete',
]);

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function publicCode(error) {
  try {
    const code = error?.code;
    if (safeCodes.has(code)) return code;
  } catch {}
  return 'execution_failed';
}

export function validateAgentJob(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('invalid_job');
  const { id, sourceId, task, review = true, requestLimit = 12, minutes = 20, worktreeId } = input;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw failure('invalid_id');
  if (typeof sourceId !== 'string' || !sourceId.trim()) throw failure('invalid_source');
  if (typeof task !== 'string' || !task.trim() || task.trim().length > 4000) throw failure('invalid_task');
  if (typeof review !== 'boolean') throw failure('invalid_review');
  if (!Number.isInteger(requestLimit) || requestLimit < 1 || requestLimit > 50) throw failure('invalid_request_limit');
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw failure('invalid_minutes');
  const job = { id, sourceId, task: task.trim(), review, requestLimit, minutes };
  // Only internal fix requests reuse a checkout. The web start route does
  // not accept a worktree ID. A reviewer needs a read and a final response.
  if (worktreeId !== undefined) {
    if (typeof worktreeId !== 'string' || !/^[0-9a-f]{32}$/.test(worktreeId) || worktreeId === id)
      throw failure('invalid_id');
    if (!review) throw failure('invalid_review');
    if (input.requestLimit === undefined || requestLimit < 3) throw failure('invalid_request_limit');
    if (input.minutes === undefined) throw failure('invalid_minutes');
    if (task.length > 4000 || !task.isWellFormed() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(task))
      throw failure('invalid_task');
    job.worktreeId = worktreeId;
  }
  return job;
}

// Only the executor supplies these public fields. Never merge a job, a model
// response, an exception or the executor's return value into a snapshot.
function metadata(fields) {
  const patch = {};
  if (stages.has(fields.status)) patch.status = fields.status;
  for (const key of ['branch', 'tree', 'workerId', 'reviewerId']) {
    if (typeof fields[key] === 'string') patch[key] = fields[key];
  }
  const { evidence } = fields;
  if (evidence && typeof evidence === 'object') {
    const summary = { status: checkStates.has(evidence.status) ? evidence.status : 'unknown' };
    for (const key of ['edits', 'failures', 'checks', 'passed', 'failed']) {
      if (Number.isSafeInteger(evidence[key]) && evidence[key] >= 0) summary[key] = evidence[key];
    }
    if (typeof evidence.stale === 'boolean') summary.stale = evidence.stale;
    patch.evidence = summary;
  }
  if (Number.isSafeInteger(fields.total) && fields.total >= 0) patch.total = fields.total;
  if (Array.isArray(fields.files) && fields.files.every(path => typeof path === 'string')) {
    patch.files = [...fields.files];
  }
  return patch;
}

const snapshot = entry => structuredClone(entry.run);

export function createAgentQueue({ execute, concurrency = 2, onChange }) {
  if (typeof execute !== 'function' || (onChange !== undefined && typeof onChange !== 'function') ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > capacity) {
    throw failure('invalid_queue');
  }
  const entries = new Map();
  const waiting = [];
  const active = new Set();
  const retired = new Set();
  let disposed = false;

  async function notify() {
    // An observer failure must never release a slot or undo a request debit.
    try { await onChange(); } catch {}
  }

  function change(entry, fields) {
    Object.assign(entry.run, fields, { updatedAt: Date.now() });
    if (onChange) void notify();
  }

  function finish(entry, status, code) {
    if (entry.done) return;
    entry.done = true;
    clearTimeout(entry.timer);
    const finishedAt = Date.now();
    change(entry, code ? { status, code, finishedAt } : { status, finishedAt });
    if (status !== 'completed') entry.controller?.abort(failure(code ?? status));
  }

  async function start(entry) {
    active.add(entry);
    const { job, run } = entry;
    delete entry.job;
    const controller = entry.controller = new AbortController();
    const startedAt = Date.now();
    const deadline = startedAt + job.minutes * 60000;
    const timeout = () => finish(entry, 'failed', 'timeout');
    entry.timer = setTimeout(timeout, job.minutes * 60000);
    entry.timer.unref();

    // Timers can run late if the executor was busy in synchronous code.
    function live() {
      if (!entry.done && Date.now() >= deadline) timeout();
      return !entry.done && !disposed;
    }
    const control = {
      signal: controller.signal,
      update(fields) {
        if (live()) change(entry, metadata(fields));
      },
      // Call immediately before every attempt, including retries and review.
      consume(review = false) {
        if (!live()) throw failure(run.code ?? (run.status === 'completed' ? 'finished' : run.status));
        const reserve = (job.worktreeId || (run.preset && job.review)) && review !== true ? 2 : 0;
        if (run.requests >= run.requestLimit - reserve) {
          finish(entry, 'blocked', 'request_limit');
          throw failure('request_limit');
        }
        change(entry, { requests: run.requests + 1 });
        return run.requests;
      },
    };
    try {
      change(entry, { status: 'preparing', startedAt });
      const result = live() && await execute(job, control);
      if (live()) {
        // Retain private worktree pins only for the lifetime of this queue
        // entry. They are never part of a dashboard or journal snapshot.
        entry.result = result;
        finish(entry, 'completed');
      }
    } catch (error) {
      if (live()) {
        const code = publicCode(error);
        finish(entry, code === 'blocked' ? 'blocked' : 'failed', code);
      }
    } finally {
      // Cancellation is cooperative. The executor may still be cleaning up.
      active.delete(entry);
      delete entry.controller;
      delete entry.timer;
      if (waiting.length) queueMicrotask(drain);
    }
  }

  function drain() {
    while (!disposed && active.size < concurrency && waiting.length) {
      void start(waiting.shift());
    }
  }

  function enqueue(input,preset) {
    if (disposed) throw failure('disposed');
    const job = validateAgentJob(input);
    const fingerprint = createHash('sha256').update(JSON.stringify([job,preset])).digest('hex');
    const existing = entries.get(job.id);
    if (existing) {
      if (job.worktreeId) throw failure('stale_id');
      if (existing.fingerprint !== fingerprint) throw failure('id_conflict');
      return snapshot(existing);
    }
    if (retired.has(job.id)) throw failure('stale_id');
    if (waiting.length + active.size >= capacity) throw failure('queue_full');
    if (entries.size >= historyLimit) {
      // Keep a bounded ID ledger so an old retry cannot schedule fresh work.
      if (retired.size >= retiredLimit) throw failure('history_full');
      const oldest = [...entries.values()].find(entry => entry.done && !active.has(entry));
      entries.delete(oldest.run.id);
      retired.add(oldest.run.id);
    }
    const { task, ...settings } = job;
    const createdAt = Date.now();
    const run = { ...settings, ...(preset && {preset}),status: 'queued', requests: 0, createdAt, updatedAt: createdAt };
    const entry = { job, run, fingerprint };
    entries.set(job.id, entry);
    waiting.push(entry);
    change(entry, {});
    queueMicrotask(drain);
    return snapshot(entry);
  }

  function cancel(id) {
    const entry = entries.get(id);
    if (!entry) return null;
    if (!entry.done) {
      const index = waiting.indexOf(entry);
      if (index !== -1) waiting.splice(index, 1);
      delete entry.job;
      finish(entry, 'cancelled');
    }
    return snapshot(entry);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of waiting.splice(0)) {
      delete entry.job;
      finish(entry, 'interrupted');
    }
    for (const entry of active) finish(entry, 'interrupted');
  }

  return { enqueue, cancel, list: () => [...entries.values()].reverse().map(snapshot), dispose,
    completed: id => disposed ? undefined : entries.get(id)?.result,
    busy: () => active.size > 0 || waiting.length > 0 };
}
