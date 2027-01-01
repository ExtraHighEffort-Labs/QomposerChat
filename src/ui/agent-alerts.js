// Track observations, never transcripts, task text, titles or navigation handles.
const historyLimit = 40;
const watchLimit = 1024;
const requests = new Set(['approval', 'question', 'plan-review']);
const active = new Set(['queued', 'preparing', 'running', 'reviewing']);
const finished = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'blocked']);
const live = state => state === 'running' || requests.has(state);

export function observeAlerts(previous, { rows, runs = [], ready }, now) {
  const { history = [], sequence = 0 } = previous ?? {};
  if (!ready) return { history, sequence };

  const sessions = new Map(), jobs = new Map(), members = new Set();
  const fresh = [];
  function record(kind, sessionId, runId) {
    if (fresh.length < historyLimit)
      fresh.push({ id: sequence + fresh.length + 1, kind, sessionId, runId, at: now, unread: true });
  }

  // Runs and the native session list can hydrate independently. Only a
  // previously observed live turn or job can produce an outcome.
  for (const run of runs) {
    if (run.workerId) members.add(run.workerId);
    if (run.reviewerId) members.add(run.reviewerId);
    if (jobs.has(run.id)) continue;
    if (jobs.size < watchLimit) jobs.set(run.id, run.status);
    if (active.has(previous?.jobs?.get(run.id)) && finished.has(run.status))
      record(run.status, run.reviewerId ?? run.workerId, run.id);
  }
  // Reserve observation slots for active work, even in a long session list.
  for (const row of rows) {
    if (sessions.size >= watchLimit) break;
    if (row.state !== 'unknown' && (live(row.state) || live(previous?.sessions?.get(row.id))))
      sessions.set(row.id, row.state);
  }
  for (const row of rows) {
    if (sessions.size >= watchLimit) break;
    if (!sessions.has(row.id) && row.state !== 'unknown') sessions.set(row.id, row.state);
  }
  for (const [id, state] of sessions) {
    const before = previous?.sessions?.get(id);
    if (!before || before === state) continue;
    // Decisions always belong to the exact native session, including reviewers.
    if (requests.has(state)) record(state, id);
    else if (!members.has(id) && live(before) &&
        (state === 'complete' || state === 'failed'))
      record(state, id);
  }
  // An earlier question must not become the current one again when the user
  // dismisses a later question from the same session.
  const resolved = item => requests.has(item.kind) && !item.resolved &&
    sessions.get(item.sessionId) !== item.kind;
  const past = history.some(resolved)
    ? history.map(item => resolved(item) ? { ...item, resolved: true } : item)
    : history;
  return {
    sessions, jobs, sequence: sequence + fresh.length,
    history: fresh.length ? fresh.reverse().concat(past).slice(0, historyLimit) : past,
  };
}

export function updateHistory(history, action, id) {
  if (action === 'dismiss') return history.filter(item => item.id !== id);
  if (action === 'read') return history.map(item =>
    item.unread && (id === undefined || id === item.id) ? { ...item, unread: false } : item);
  return history;
}

// A stable API object identifies one host registration, even if the Agents
// panel unmounts. No cross-tab storage or global preference.
const stores = new WeakMap();
export function alertStore(api) {
  if (stores.has(api)) return stores.get(api);
  const listeners = new Set();
  let state = { history: [], sequence: 0 };
  let snapshot = { history: state.history, desktop: 'off' };
  function publish(desktop = snapshot.desktop) {
    if (snapshot.history === state.history && snapshot.desktop === desktop) return;
    snapshot = { history: state.history, desktop };
    for (const listener of listeners) listener();
  }
  const store = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => snapshot,
    desktop: publish,
    change(action, id) {
      state = { ...state, history: updateHistory(state.history, action, id) };
      publish();
    },
    observe(input) {
      const last = state.sequence;
      state = observeAlerts(state, input, Date.now());
      publish();
      return state.sequence - last;
    },
  };
  stores.set(api, store);
  return store;
}
