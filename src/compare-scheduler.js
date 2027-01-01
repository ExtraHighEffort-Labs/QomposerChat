import { win32 } from 'node:path';
import { validateComparison } from './compare-plan.js';

const publicCodes = new Set([
  'blocked', 'source_unavailable', 'dirty_source', 'worktree_failed', 'permission_denied',
  'worker_failed', 'task_failed', 'review_failed', 'review_incomplete', 'request_limit', 'timeout',
  'invalid_session', 'history_unavailable', 'tests_failed',
]);
const checkStates = new Set(['passed', 'failed', 'blocked', 'timeout', 'skipped']);
const failure = code => Object.assign(new Error(code), { code });
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const active = row => row.status === 'running' || row.status === 'waiting';
const pending = role => ({ role, status: 'waiting', requests: 0, inputTokens: null, outputTokens: null });

function errorCode(error, fallback) {
  try {
    const code = error?.code;
    if (publicCodes.has(code)) return code;
  } catch {}
  return fallback;
}

function text(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.isWellFormed() &&
    !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value) && value.trim();
}

function evidence(value) {
  const status = value?.status;
  const result = { status: checkStates.has(status) ? status : 'unknown' };
  for (const key of ['passed', 'failed', 'checks']) {
    const n = value?.[key];
    if (n === undefined) continue;
    if (count(n) === null) result.status = 'unknown';
    else result[key] = n;
  }
  const stale = value?.stale;
  if (stale !== undefined) result.stale = stale !== false;
  return result;
}

// The host verifies Git registration and the clean inventory. Check the
// allocation as a group before admitting even the first model attempt.
function recordWorkspace(run, variant, { tree, branch, base }) {
  const key = path => win32.normalize(path).replace(/\\$/, '').toLowerCase().toUpperCase().normalize();
  if (typeof base !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base) || /^0+$/.test(base) ||
      (run.base && run.base !== base) || !text(tree, 4096) || tree !== tree.trim() ||
      !text(branch, 256) || branch !== branch.trim() ||
      run.variants.some(v => v.tree && (key(v.tree) === key(tree) || key(v.branch) === key(branch))))
    throw failure('worktree_failed');
  run.base = base;
  Object.assign(variant, { tree, branch });
}

export function createComparison({ plan, prepare, execute, onChange, onSettled, clock = Date.now }) {
  const { id, sourceId, title, check, review, requestLimit, minutes, concurrency,
    variants: inputs, files } = validateComparison(plan);
  const definitions = new Map(inputs.map(input => [input.id, input]));
  const variants = inputs.map(({ id, name, mode }) => {
    const stages = [pending('editor'), pending('tester')];
    if (mode === 'architect') stages.unshift(pending('architect'));
    if (review) stages.push(pending('reviewer'));
    return { id, name, mode, status: 'waiting', requests: 0, stages };
  });
  const sessions = new Set([sourceId]);
  const controller = new AbortController();
  const done = Promise.withResolvers();
  const createdAt = clock();
  const run = { id, sourceId, title, check, review, requestLimit, minutes, concurrency,
    variants, status: 'preparing', createdAt, updatedAt: createdAt,
    deadline: createdAt + minutes * 60000, revision: 0, requests: 0 };
  const snapshot = () => structuredClone(run);
  let started = false, settled = false, timer, next = 0;
  let writing = Promise.resolve(), unavailable = false;

  // Transport hooks are synchronous. Queue immutable revisions in debit
  // order and wait for the journal before dispatching or releasing a slot.
  function change() {
    run.revision++;
    run.updatedAt = clock();
    if (!onChange || unavailable) return;
    const value = snapshot();
    writing = writing.then(async () => {
      if (unavailable) return;
      try { if (await onChange(value) !== false) return; } catch {}
      unavailable = true;
      finish('failed', 'history_unavailable');
    });
  }

  async function drain() {
    let last;
    do { last = writing; await last; } while (last !== writing);
  }

  function finish(status, code) {
    // An unacknowledged completion must never make a winner selectable.
    if (run.finishedAt !== undefined && !(run.status === 'completed' && code === 'history_unavailable')) return;
    clearTimeout(timer);
    run.finishedAt = clock();
    run.status = status;
    if (code) run.code = code;
    if (status !== 'completed') {
      delete run.recommended;
      delete run.reason;
      const stopped = status === 'interrupted' ? status : 'cancelled';
      for (const variant of variants.filter(active)) {
        variant.status = status === 'failed' && variant.status === 'running' ? 'failed' : stopped;
        if (variant.status === 'failed') variant.code = code;
        variant.finishedAt = run.finishedAt;
        for (const stage of variant.stages.filter(active))
          stage.status = stage.status === 'running' ? variant.status : stopped;
      }
      if (run.judge && active(run.judge)) run.judge.status = status;
      // Advice is optional. At the deadline, drain in-flight work and
      // preserve alternatives that already passed every required stage.
      if (code==='timeout' && variants.some(v=>v.status==='passed')) run.status='completed';
      controller.abort(failure(code ?? status));
    }
    change();
    if (!started) start(); // Cancellation before admission also needs to drain.
  }

  function live() {
    if (run.finishedAt === undefined && clock() >= run.deadline) finish('failed', 'timeout');
    return run.finishedAt === undefined;
  }

  // Reserve the unused part of each peer's first two attempts, including
  // later stages in this lane. Failed lanes release their remaining share.
  function allowance(current) {
    let remaining = run.requestLimit - run.requests;
    for (const variant of variants) {
      for (const stage of variant.stages) {
        if (stage !== current && active(stage)) remaining -= Math.max(0, 2 - stage.requests);
      }
    }
    if (run.review && current.role !== 'judge' && variants.filter(v => active(v) || v.status === 'passed').length >= 2)
      remaining--;
    return remaining;
  }

  function recordResult(variant, role, result, candidates) {
    if (role === 'editor') {
      const paths = result.files;
      if (!Array.isArray(paths) || !paths.length || paths.length > files.length) throw failure('task_failed');
      const changed = [...paths];
      if (new Set(changed).size !== changed.length || changed.some(file => !files.includes(file)))
        throw failure('task_failed');
      Object.assign(variant, { files: changed, added: count(result.added), removed: count(result.removed) });
    } else if (role === 'tester') {
      const check = evidence(result.evidence);
      variant.evidence = check;
      if (check.status !== 'passed' || !check.passed || check.failed !== 0 || check.stale ||
          (check.checks !== undefined && check.checks !== 1)) throw failure('tests_failed');
    } else if (role === 'reviewer') {
      const summary = text(result.issueSummary, 500);
      if (summary) variant.issueSummary = summary;
    } else if (role === 'judge') {
      const { recommended, reason } = result;
      if (!candidates.some(v => v.id === recommended) || !text(reason, 500)) throw failure('review_incomplete');
      Object.assign(run, { recommended, reason: reason.trim() });
    }
  }

  async function runStage(variant, stage, candidates) {
    const { role } = stage;
    const local = new AbortController();
    const signal = AbortSignal.any([controller.signal, local.signal]);
    let open = true;
    function reject(code) {
      stage.status = 'failed';
      if (!candidates) {
        Object.assign(variant, { status: 'failed', code, finishedAt: clock() });
        for (const other of variant.stages.filter(active)) other.status = 'cancelled';
      }
      local.abort(failure(code));
      change();
    }
    function register(id) {
      const valid = typeof id === 'string' && /^session-orbit-[a-f0-9]{32}-(worker|review)$/.test(id) &&
        id.endsWith('-review') === (role === 'reviewer');
      if (!valid || (stage.sessionId ? stage.sessionId !== id : sessions.has(id))) {
        reject('invalid_session');
        throw signal.reason;
      }
      if (!stage.sessionId) {
        stage.sessionId = id;
        sessions.add(id);
        change();
      }
    }
    const control = {
      signal,
      consume() {
        if (!open) throw failure('finished');
        if (!live()) throw controller.signal.reason;
        signal.throwIfAborted();
        if (allowance(stage) <= 0) {
          reject('request_limit');
          throw signal.reason;
        }
        stage.requests++;
        stage.inputTokens = stage.outputTokens = null;
        if (!candidates) variant.requests++;
        const charged = ++run.requests;
        change();
        return charged;
      },
      session(id) { if (open && live() && !signal.aborted) register(id); },
      usage(value) {
        // Native cleanup can still report the attempts completed before a
        // refused retry. No late callbacks after execute returns or cancellation.
        if (!open || !live() || !stage.requests) return;
        stage.inputTokens = count(value?.inputTokens);
        stage.outputTokens = count(value?.outputTokens);
        change();
      },
    };
    if (candidates) control.candidates = structuredClone(candidates);
    stage.status = 'running';
    change();
    await drain();
    if (!live()) return;
    try {
      const result = await execute({ ...definitions.get(variant.id) }, role, control);
      open = false;
      if (!live() || signal.aborted) return;
      register(result?.sessionId);
      recordResult(variant, role, result, candidates);
      stage.status = 'passed';
      if (stage === variant.stages.at(-1)) Object.assign(variant, { status: 'passed', finishedAt: clock() });
      change();
    } catch (error) {
      if (live() && !signal.aborted) reject(errorCode(error, 'execution_failed'));
    } finally {
      open = false;
      await drain();
    }
  }

  async function worker() {
    while (live() && next < variants.length) {
      const variant = variants[next++];
      variant.startedAt = clock();
      variant.status = 'running';
      for (const stage of variant.stages) {
        if (!live() || !active(variant)) break;
        await runStage(variant, stage);
      }
    }
  }

  async function drive() {
    try {
      await drain();
      for (const variant of variants) {
        if (!live()) return;
        const work = await prepare({ ...definitions.get(variant.id) }, { signal: controller.signal });
        if (!live()) return;
        recordWorkspace(run, variant, work);
        change();
        await drain();
      }
      if (!live()) return;
      run.status = 'running';
      const workers = Array.from({ length: run.concurrency }, worker);
      const results = await Promise.allSettled(workers);
      if (!live()) return;
      if (results.some(r => r.status === 'rejected')) return finish('failed', 'execution_failed');
      const passed = variants.filter(v => v.status === 'passed');
      if (!passed.length) {
        const code = variants[0].code;
        return finish('failed', code && variants.every(v => v.code === code) ? code : 'no_passes');
      }
      if (run.review && passed.length > 1) {
        run.judge = pending('judge');
        await runStage(passed[0], run.judge, passed);
      }
      if (live()) finish('completed');
    } catch (error) {
      if (live()) finish('failed', errorCode(error, 'worktree_failed'));
    } finally {
      await drain();
      try { await onSettled?.(snapshot()); } catch {}
      settled = true;
      done.resolve(snapshot());
    }
  }

  function start() {
    if (!started) {
      started = true;
      if (live()) {
        timer = setTimeout(() => finish('failed', 'timeout'), run.deadline - clock());
        timer.unref?.();
        change();
      }
      queueMicrotask(drive);
    }
    return snapshot();
  }

  return { start, snapshot, done: done.promise, busy: () => !settled,
    cancel() { finish('cancelled'); return snapshot(); },
    dispose() { finish('interrupted'); },
  };
}
