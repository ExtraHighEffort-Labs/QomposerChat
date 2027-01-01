import { validateTeam } from './team-plan.js';

const publicCodes = new Set([
  'blocked', 'source_unavailable', 'dirty_source', 'worktree_failed', 'permission_denied',
  'worker_failed', 'task_failed', 'review_failed', 'review_incomplete', 'request_limit', 'timeout',
  'invalid_session', 'history_unavailable',
]);
const checkStates = new Set(['passed', 'failed', 'blocked', 'timeout', 'skipped']);
const failure = code => Object.assign(new Error(code), { code });
const rerun = task => task.role === 'tester' || task.role === 'reviewer';

function errorCode(error, fallback) {
  try {
    const code = error?.code;
    if (publicCodes.has(code)) return code;
  } catch {}
  return fallback;
}

function ownerText(text, limit, code) {
  if (typeof text !== 'string' || !text.trim() || text.length > limit || !text.isWellFormed() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw failure(code);
  return text.trim();
}

function summary(value) {
  const status = value?.status;
  const result = { status: checkStates.has(status) ? status : 'unknown' };
  for (const key of ['passed', 'failed', 'checks']) {
    const count = value?.[key];
    if (Number.isSafeInteger(count) && count >= 0) result[key] = count;
  }
  if (value?.stale !== undefined) result.stale = value.stale !== false;
  return result;
}

export function createTeamRun({ plan, prepare, execute, beforeWave, afterWave, onChange, onSettled, clock = Date.now }) {
  const { tasks, ...settings } = validateTeam(plan);
  const definitions = new Map(tasks.map(task => [task.id, task]));
  const sessions = new Set([settings.sourceId]);
  const handoffs = new Map();
  const reserved = new Map();
  const controller = new AbortController();
  const { signal } = controller;
  const done = Promise.withResolvers();
  let started = false, working = false, settled = false, timer;

  function pending({ brief, ...task }, round = 0, requests = 0) {
    reserved.set(task.id, 2);
    return { ...task, status: 'waiting', round, requests };
  }
  const createdAt = clock();
  const team = { ...settings, tasks: tasks.map(task => pending(task)), status: 'preparing',
    createdAt, updatedAt: createdAt, deadline: createdAt + settings.minutes * 60000,
    revision: 0, round: 0, requests: 0, notes: [], canRepair: false };
  const snapshot = () => structuredClone(team);
  const row = id => team.tasks.find(task => task.id === id);

  function notify(observer) {
    // An observer cannot change the run or undo a charge.
    try { if (observer) Promise.resolve(observer(snapshot())).catch(() => {}); } catch {}
  }

  function change() {
    team.revision++;
    team.updatedAt = clock();
    notify(onChange);
  }

  function settle() {
    if (working || settled) return;
    settled = true;
    notify(onSettled);
    done.resolve(snapshot());
  }

  function finish(status, code, culprit) {
    if (team.finishedAt !== undefined) return;
    clearTimeout(timer);
    team.status = status;
    team.canRepair = false;
    team.finishedAt = clock();
    if (code) team.code = code;
    for (const task of team.tasks) {
      if (task === culprit || (status === 'failed' && task.status === 'running' && !culprit)) {
        task.status = 'failed';
        task.code = code;
      } else if (['waiting', 'running', 'approval'].includes(task.status)) {
        task.status = status === 'failed' ? 'blocked' : status;
      }
    }
    if (status !== 'completed') controller.abort(failure(code ?? status));
    change();
    settle();
  }

  // A busy event loop can delay the timer past the next transport callback.
  function live() {
    if (team.finishedAt === undefined && clock() >= team.deadline) finish('failed', 'timeout');
    return team.finishedAt === undefined;
  }

  async function runTask(task) {
    if (!live()) return;
    let open = true;
    const { id } = task;
    function register(sessionId) {
      if (typeof sessionId !== 'string' || !/^[\w.-]{1,256}$/.test(sessionId) ||
          (task.sessionId ? task.sessionId !== sessionId : sessions.has(sessionId))) {
        finish('failed', 'invalid_session', task);
        throw failure('invalid_session');
      }
      if (!task.sessionId) {
        sessions.add(sessionId);
        task.sessionId = sessionId;
        change();
      }
    }
    function consume() {
      if (!open) throw failure('finished');
      if (!live()) throw signal.reason;
      // A fast sibling cannot spend another task's first two attempts.
      let limit = team.requestLimit;
      for (const [other, count] of reserved) if (other !== id) limit -= count;
      if (team.requests >= limit) {
        finish('failed', 'request_limit', task);
        throw failure('request_limit');
      }
      reserved.set(id, Math.max(0, reserved.get(id) - 1));
      task.requests++;
      const charged = ++team.requests;
      change();
      return charged;
    }
    try {
      const result = await execute(structuredClone(definitions.get(id)), {
        signal, consume, session(id) { if (open && live()) register(id); },
        round: task.round, notes: structuredClone(team.notes),
        handoffs: task.dependsOn.filter(key => handoffs.has(key)).map(id => ({ id, text: handoffs.get(id) })),
      });
      open = false;
      if (!live()) return;
      register(result?.sessionId);
      const { evidence, handoff } = result;
      if (typeof handoff === 'string' && handoff) handoffs.set(id, handoff.slice(0, 600).toWellFormed());
      if (evidence || task.gate === 'tests') return summary(evidence);
    } catch (error) {
      if (live()) finish('failed', errorCode(error, 'execution_failed'), task);
    } finally {
      open = false;
      reserved.delete(id);
    }
  }

  function gate(task, evidence) {
    if (evidence) task.evidence = evidence;
    if (task.gate === 'tests' &&
        (evidence.status !== 'passed' || !evidence.passed || evidence.failed !== 0 || evidence.stale)) {
      task.status = 'failed';
      task.code = 'tests_failed';
    } else task.status = task.gate === 'approval' ? 'approval' : 'passed';
  }

  async function drive(wave) {
    try {
      if (!live()) return;
      if (!wave) {
        const { tree, branch } = await prepare({ signal });
        if (!live()) return;
        if (typeof tree !== 'string' || !tree || typeof branch !== 'string' || !branch) throw failure('worktree_failed');
        Object.assign(team, { tree, branch });
        return;
      }
      const inputs = () => wave.map(task => structuredClone(definitions.get(task.id)));
      if (beforeWave) await beforeWave(inputs(), { signal });
      if (!live()) return;
      // Each executor handles its own failure and aborts its siblings. Wait
      // for every cleanup before checking the tree or releasing this run.
      const results = await Promise.all(wave.map(runTask));
      if (!live()) return;
      if (afterWave) await afterWave(inputs(), { signal });
      if (live()) wave.forEach((task, index) => gate(task, results[index]));
    } catch (error) {
      if (live()) finish('failed', errorCode(error, 'worktree_failed'));
    } finally {
      working = false;
      if (live()) dispatch();
      else settle();
    }
  }

  // An already completed intermediate task can sit between two testers
  // that must run again in order after a repair.
  function prerequisites(task, prior = new Set()) {
    for (const id of task.dependsOn) {
      const dependency = row(id);
      if (prior.has(dependency)) continue;
      prior.add(dependency);
      prerequisites(dependency, prior);
    }
    return prior;
  }

  function ready(task) {
    if (task.status !== 'waiting') return false;
    const prior = [...prerequisites(task)];
    if (prior.some(other => other.status === 'failed')) task.status = 'blocked';
    return prior.every(other => other.status === 'passed');
  }

  function pause() {
    if (team.tasks.every(task => task.status === 'passed')) return finish('completed');
    const approvals = team.tasks.filter(task => task.status === 'approval');
    const failed = team.tasks.some(task => task.status === 'failed');
    const repairCost = 2 * (1 + team.tasks.filter(task => rerun(task) || task.status === 'blocked').length);
    team.canRepair = !team.round && team.requestLimit - team.requests >= repairCost &&
      (approvals.some(task => task.role === 'reviewer') || (failed && !approvals.length));
    if (!approvals.length && !team.canRepair) return finish('failed', 'tests_failed');
    team.status = 'waiting';
    change();
  }

  function dispatch() {
    if (!live()) return;
    if (working) return change(); // Approval during another independent wave.
    const wave = team.tree && team.tasks.filter(ready).slice(0, team.concurrency);
    if (wave) {
      if (!wave.length) return pause();
      team.status = 'running';
      for (const task of wave) task.status = 'running';
    }
    working = true;
    queueMicrotask(() => drive(wave));
    change();
  }

  function start() {
    if (!started && live()) {
      started = true;
      timer = setTimeout(() => finish('failed', 'timeout'), team.deadline - clock());
      timer.unref?.();
      dispatch();
    }
    return snapshot();
  }

  function check(revision) {
    if (!started || !live()) throw failure('inactive');
    if (revision !== team.revision) throw failure('stale_revision');
  }

  function approve(taskId, revision) {
    check(revision);
    const task = row(taskId);
    if (task?.status !== 'approval') throw failure('invalid_approval');
    task.status = 'passed';
    dispatch();
    return snapshot();
  }

  function repair(feedback, revision) {
    check(revision);
    if (!team.canRepair) throw failure('repair_unavailable');
    const brief = ownerText(feedback, 1600, 'invalid_feedback');
    const writers = tasks.filter(task => task.files.length);
    const fix = { id: 'repair', role: 'integrator', title: 'Repair', brief, gate: 'completion', check: null,
      dependsOn: writers.map(task => task.id), files: [...new Set(writers.flatMap(task => task.files))] };
    definitions.set(fix.id, fix);
    team.canRepair = false;
    team.round = 1;
    // Replace rerun rows entirely, retaining only their cumulative charges.
    // Session IDs stay retired even when the row no longer displays them.
    team.tasks = team.tasks.map(task => {
      if (!rerun(task) && task.status !== 'blocked') return task;
      handoffs.delete(task.id);
      const next = definitions.get(task.id);
      if (rerun(task)) next.dependsOn.push(fix.id);
      return pending(next, 1, task.requests);
    });
    team.tasks.push(pending(fix, 1));
    dispatch();
    return snapshot();
  }

  function note(text, revision) {
    check(revision);
    if (team.notes.length >= 12) throw failure('invalid_note');
    team.notes.push({ text: ownerText(text, 500, 'invalid_note'), at: clock() });
    change();
    return snapshot();
  }

  return { start, snapshot, approve, repair, note, busy: () => !settled, done: done.promise,
    cancel() { finish('cancelled'); return snapshot(); },
    dispose() { finish('interrupted'); },
  };
}
