import assert from 'node:assert/strict';
import test from 'node:test';
import { alertStore, observeAlerts, updateHistory } from '../src/ui/agent-alerts.js';
import { sessionIndex } from '../src/ui/sessions.js';

const row = (id, state) => ({ id, state, pending: ['approval','question','plan-review'].includes(state) });
const run = status => ({ id: 'job', workerId: 'worker', reviewerId: 'reviewer', status });
const step = (state, rows, runs = []) => observeAlerts(state, { ready: true, rows, runs }, 123);
const kinds = state => state.history.map(item => item.kind);

test('hydration, delayed history, and reconnect are quiet and preserve local history', () => {
  const initial = step(undefined, [row('a','approval'), row('b','failed')], [run('completed')]);
  assert.deepEqual(initial.history, []);
  const hydrated = step(initial, [row('a','approval'), row('b','running'), row('c','complete')],
    [run('completed'), { id: 'old', status: 'failed' }]);
  assert.deepEqual(hydrated.history, []);
  const live = step(hydrated, [row('b','failed')], [run('running')]);
  assert.deepEqual(kinds(live), ['failed']);
  const down = observeAlerts(live, { ready: false }, 456);
  const up = step(down, [row('b','question')], [run('failed')]);
  assert.equal(up.history, live.history);
  assert.equal(step(up, [row('b','question')], [run('failed')]).history, live.history);
  assert.deepEqual(kinds(step(up, [row('b','complete')])), ['complete','failed']);
});

test('all live requests target their native child and duplicate snapshots stay silent', () => {
  const list = { phase: 'ready', ids: ['p'], byId: { p: { id:'p', title:'private title' } },
    projectionsBySession: { p: { values: { subagentCatalog: [{ id:'child', mode:'one-shot' }] } } } };
  const spaces = { items: [{ title:'private project', sessionIds:['p'] }] };
  function rows(kind) {
    return sessionIndex(list, spaces, new Map([['child', {
      running:true, pendingInteraction:kind && { kind, text:'private question' },
    }]]));
  }
  let state = step(undefined, rows());
  for (const kind of ['approval','question','plan-review']) {
    const current = rows(kind);
    state = step(state, current);
    const item = state.history[0];
    assert.equal(item.kind, kind);
    assert.equal(item.unread, true);
    assert.deepEqual(current.find(r => r.id === item.sessionId).address,
      { parentSessionId:'p', childSessionId:'child', mode:'one-shot' });
    assert.equal(step(state, [...current, ...current]).history, state.history);
  }
  assert.equal(state.history.length, 3);
  assert.doesNotMatch(JSON.stringify(state.history), /private/);
});

test('ordinary outcomes require a live turn and are repeatable across distinct turns', () => {
  let state = step(undefined, [row('a','idle'), row('b','unknown')]);
  state = step(state, [row('a','complete'), row('b','failed')]);
  assert.deepEqual(kinds(state), []);
  for (const kind of ['complete','failed','failed']) {
    state = step(state, [row('a','running')]);
    state = step(state, [row('a',kind)]);
    assert.equal(step(state, [{ ...row('a',kind), updated:999 }]).history, state.history);
  }
  assert.deepEqual(kinds(state), ['failed','failed','complete']);
  assert.deepEqual(state.history.map(item => item.id), [3,2,1]);
});

test('dismissing a new question does not attach a previous notification to it', () => {
  const asking = [row('a','question')];
  const running = [row('a','running')];
  const first = step(step(undefined, running), asking);
  const again = step(step(first, running), asking);
  const remaining = updateHistory(again.history, 'dismiss', again.history[0].id);
  assert.equal(first.history[0].resolved, undefined);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].resolved, true);
  assert.equal(step({ ...again, history:remaining }, asking).history, remaining);
});

test('worker and reviewer outcomes are counted once per run, requests stay session-specific', () => {
  let state = step(undefined, [row('worker','running')], [run('running')]);
  state = step(state, [row('worker','complete'), row('reviewer','running')], [run('reviewing')]);
  assert.deepEqual(kinds(state), []);
  state = step(state, [row('reviewer','approval')], [run('reviewing')]);
  assert.equal(state.history[0].sessionId, 'reviewer');
  assert.equal(state.history[0].runId, undefined);
  const done = step(state, [row('reviewer','complete')], [run('completed'), run('completed')]);
  assert.deepEqual(kinds(done), ['completed','approval']);
  assert.equal(done.history[0].runId, 'job');
  assert.equal(done.history[0].sessionId, 'reviewer');
  assert.equal(step(done, [], [run('completed')]).history, done.history);
});

test('failed, blocked, cancelled and interrupted runs never imply completion', () => {
  for (const status of ['failed','blocked','cancelled','interrupted']) {
    const queued = step(undefined, [], [{ id:'job', status:'queued' }]);
    const finished = step(queued, [], [{ id:'job', status }]);
    assert.deepEqual(kinds(finished), [status]);
    assert.equal(finished.history[0].sessionId, undefined);
    assert.equal(step(finished, [], [{ id:'job', status }]).history, finished.history);
  }
});

test('the notification log and observation memory are bounded, read and dismiss are local', () => {
  const rows = Array.from({ length: 1500 }, (_, id) => row(String(id),'running'));
  const state = step(undefined, rows);
  const completed = step(state, rows.map(r => row(r.id,'complete')));
  assert.equal(completed.history.length, 40);
  assert.equal(completed.sessions.size, 1024);
  const read = updateHistory(completed.history, 'read', completed.history[0].id);
  assert.equal(read.filter(item => !item.unread).length, 1);
  assert.equal(completed.history[0].unread, true);
  assert.equal(updateHistory(read, 'dismiss', read[0].id).length, 39);
  assert.ok(updateHistory(read, 'read').every(item => !item.unread));
  const idle = rows.map(r => row(r.id,'idle'));
  const active = step(undefined, [...idle, row('child','running')]);
  assert.deepEqual(kinds(step(active, [...idle, row('child','failed')])), ['failed']);
});

test('one subscription per listener and separate history and opt-in per host', () => {
  const api = {}, store = alertStore(api), other = alertStore({});
  let calls = 0;
  const stop = store.subscribe(() => calls++);
  assert.equal(store.observe({ ready:true, rows:[row('s','running')] }), 0);
  const pending = { ready:true, rows:[row('s','question')] };
  assert.equal(store.observe(pending), 1);
  assert.equal(store.observe(pending), 0);
  assert.equal(calls, 1);
  stop();
  store.desktop('on');
  assert.equal(alertStore(api), store);
  assert.deepEqual(other.snapshot(), { history:[], desktop:'off' });
  store.change('dismiss', store.snapshot().history[0].id);
  assert.equal(store.observe(pending), 0);
  assert.deepEqual(store.snapshot(), { history:[], desktop:'on' });
  assert.equal(calls, 1);
});
