import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import * as logic from '../src/ui/session-actions.js';
import * as sessions from '../src/ui/sessions.js';
import * as state from '../src/ui/studio-state.js';

const store = (read) => ({ getSnapshot: read, subscribe: () => () => {} });

function fixture() {
  const calls = [], denied = new Set(), statuses = new Map(), registered = [];
  const spaces = {
    phase: 'ready', pinnedSessionIds: [], archivedSessionIds: ['old', 'other'],
    items: [
      { workspaceId: 'w', title: 'Kite', sessionIds: ['live', 'old'] },
      { workspaceId: 'x', title: 'Moss', sessionIds: ['other'] },
    ],
  };
  const list = {
    phase: 'ready', ids: ['live', 'old', 'other', 'loose'], byId: {},
    projectionsBySession: { old: { values: { subagentCatalog: [{ id: 'old-child', mode: 'one-shot' }] } } },
  };
  for (const id of list.ids) list.byId[id] = { id, title: 'Chat ' + id, updatedAt: 5, running: false };
  const ctx = {
    sessions: { list: store(() => list), refresh: async () => { calls.push(['refresh']); } },
    workspaces: {
      list: store(() => spaces),
      archiveSession: async (...args) => { calls.push(['archive', ...args]); spaces.archivedSessionIds = [...spaces.archivedSessionIds, args[0]]; },
      unarchiveSession: async (...args) => { calls.push(['unarchive', ...args]); spaces.archivedSessionIds = spaces.archivedSessionIds.filter((id) => id !== args[0]); },
    },
    uiSession: { sessionStatus: store(() => statuses) },
    remoteAccess: {
      source: (kind, id, action) => store(() => !denied.has(action)),
      whenAccess: (action, run) => { if (!denied.has(action)) run(); return () => {}; },
    },
    contextMenus: {
      register: (entry) => { registered.push(entry); return () => calls.push(['unregister']); },
      open: (...args) => calls.push(['menu', ...args]),
      notify: (...args) => calls.push(['notify', ...args]),
    },
    layout: { selectPanel: (key) => calls.push(['panel', key]) },
    get: (name) => name === 'uiWorkspace' ? { startSession: (...args) => calls.push(['start', ...args]) } : undefined,
  };
  const row = (id) => sessions.sessionIndex(list, { ...spaces, archivedSessionIds: [] }, statuses).find((r) => r.id === id);
  return { ctx, calls, denied, statuses, registered, spaces, list, row };
}

function mockFetch(t, reply) {
  const previous = globalThis.fetch, requests = [];
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async (url, options) => {
    requests.push({ url, ...options, body: JSON.parse(options.body) });
    const { status = 200, body } = reply(requests.at(-1));
    return { ok: status < 400, status, json: async () => body };
  };
  return requests;
}

// Run the actual handlers with synthetic hooks, without a browser.
function components(globals = {}) {
  const source = readFileSync(new URL('../src/ui/session-actions.jsx', import.meta.url), 'utf8');
  const script = new Script(transformSync(source + '\nexport { MenuItems, DeleteDialog };', { loader: 'jsx', format: 'cjs' }).code);
  const module = {}, hooks = [];
  let index, nodes;
  const slot = (value) => { const i = index++; return hooks[i] ??= { value: value() }; };
  const React = {
    Fragment: 'fragment', useId: () => 'id', useCallback: (fn) => fn, useMemo: (fn) => fn(),
    useSyncExternalStore: (_, get) => get(), useLayoutEffect() {},
    useEffect(fn) { slot(fn); },
    useRef: (value) => slot(() => ({ current: value })).value,
    useState(initial) { const s = slot(() => initial); return [s.value, (v) => { s.value = v; }]; },
    createElement(type, props, ...children) {
      const node = { ...props, type, children: children.flat() };
      nodes.push(node);
      return node;
    },
  };
  script.runInNewContext({
    module, React, console, requestAnimationFrame: (fn) => fn(), document: { activeElement: null },
    require: (id) => ({ './session-actions.js': logic, './sessions.js': sessions, './studio-state.js': state })[id],
    ...globals,
  });
  return {
    api: module.exports,
    call(name, ...args) {
      index = 0;
      nodes = [];
      return { result: module.exports[name](...args), nodes };
    },
  };
}
const text = (node) => node?.children?.map((c) => typeof c === 'object' ? text(c) : c ?? '').join('') ?? '';

test('the archive lists only archived conversations of the selected project', () => {
  const { list, spaces, statuses } = fixture();
  const ids = (id, hidden) => logic.archivedRows(list, spaces, statuses, id, hidden).map((r) => r.id);
  assert.deepEqual(ids('w'), ['old']);
  assert.deepEqual(ids('x'), ['other']);
  assert.deepEqual(ids(undefined), []);
  assert.deepEqual(ids('w', new Set(['old'])), []);
  spaces.archivedSessionIds.push('loose');
  assert.deepEqual(ids(undefined), ['loose']);
  assert.deepEqual(sessions.sessionIndex(list, spaces, statuses).map((r) => r.id), ['live']);
  spaces.phase = 'pending';
  assert.deepEqual(ids('w'), []);
});

test('deletion sends the exact confirmation, hides the family and leaves an open chat', async (t) => {
  const { ctx, calls, list, row } = fixture();
  const requests = mockFetch(t, ({ body }) => ({ body: { ok: true, sessionId: body.sessionId } }));
  const old = row('old');
  list.byId['old-child'] = { id: 'old-child', retainedBy: { mainView: 1 } };
  await logic.removeForever(ctx, old);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/orbit/session-removal');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers['X-Orbit-Session'], '1');
  assert.deepEqual(requests[0].body, { action: 'delete', workspaceId: 'w', sessionId: 'old', confirm: 'old' });
  assert.ok(logic.removed.getSnapshot().has('old') && logic.removed.getSnapshot().has('old-child'));
  assert.deepEqual(calls, [['start', 'w', { clearPreviousDraft: false }], ['refresh']]);
});

test('a device that cannot create chats returns to the room, and a closed chat needs no navigation', async (t) => {
  const { ctx, calls, denied, list, row } = fixture();
  mockFetch(t, ({ body }) => ({ body: { ok: true, sessionId: body.sessionId } }));
  denied.add('session/create');
  await logic.removeForever(ctx, row('other'));
  assert.deepEqual(calls, [['refresh']]);
  list.byId.live.retainedBy = { mainView: 1 };
  await logic.removeForever(ctx, row('live'));
  assert.deepEqual(calls.slice(1), [['panel', 'qomposer-room'], ['refresh']]);
});

test('busy chats and rejected or mismatched replies never look deleted', async (t) => {
  const { ctx, calls, statuses, row } = fixture();
  let reply = { status: 409, body: { error: 'busy' } };
  const requests = mockFetch(t, () => reply);
  const target = { ...row('live'), id: 'kept', address: 'kept' };
  await assert.rejects(logic.removeForever(ctx, target), (e) => /still working/.test(logic.failure(e)));
  reply = { status: 403, body: {} };
  await assert.rejects(logic.removeForever(ctx, target), (e) => /This device/.test(logic.failure(e)));
  reply = { status: 500, body: { error: 'Close the terminal first.' } };
  await assert.rejects(logic.removeForever(ctx, target), (e) => logic.failure(e) === 'Close the terminal first.');
  reply = { status: 500, body: { error: 'E_UNKNOWN' } };
  await assert.rejects(logic.removeForever(ctx, target), (e) => logic.failure(e) === undefined);
  reply = { body: { ok: true, sessionId: 'someone-else' } };
  await assert.rejects(logic.removeForever(ctx, target));
  assert.equal(requests.length, 5);
  for (const status of [{ running: true }, { pendingInteraction: { kind: 'approval' } }]) {
    statuses.set('kept', status);
    await assert.rejects(logic.removeForever(ctx, target), { code: 'busy' });
    await assert.rejects(logic.setArchived(ctx, target, true), { code: 'busy' });
  }
  statuses.clear();
  statuses.set('old-child', { running: true });
  assert.equal(logic.isBusy(ctx, 'old'), true);
  assert.equal(requests.length, 5);
  assert.deepEqual(calls, []);
  assert.ok(!logic.removed.getSnapshot().has('kept'));
});

test('archive uses the native command without stopping work, and its notice can undo it', async () => {
  const { ctx, calls, row } = fixture();
  const changes = [], { call } = components();
  const { result } = call('useSessionActions', ctx, (change) => changes.push({ ...change }));
  await result.archive(row('live'), true, null);
  assert.deepEqual(calls[0], ['archive', 'live']);
  const [, message, success, undo] = calls[1];
  assert.deepEqual([message, success, undo.label], ['Chat archived.', true, 'Undo']);
  await undo.run();
  assert.deepEqual(calls.at(-1), ['unarchive', 'live']);
  assert.deepEqual(changes, [{ sessionId: 'live', action: 'archive' }, { sessionId: 'live', action: 'unarchive' }]);
  ctx.workspaces.archiveSession = async () => { throw { rpcError: { code: 'workspace/session-active' } }; };
  await result.archive(row('live'), true, null);
  assert.match(calls.at(-1)[1], /still working/);
  assert.equal(calls.at(-1)[2], false);
});

test('inside a modal feedback stays in the list instead of a covered toast', async () => {
  const { ctx, calls, row } = fixture(), { call } = components();
  const opener = { isConnected: true, focus() {}, closest: () => ({}) };
  await call('useSessionActions', ctx).result.archive(row('old'), false, opener);
  assert.deepEqual(calls, [['unarchive', 'old']]);
  assert.equal(call('useSessionActions', ctx).result.message, 'Chat restored.');
});

test('menus follow archive, activity, permission and rename state', () => {
  const { ctx, denied, statuses, row } = fixture(), { call } = components();
  const picked = [];
  const items = (id, extra) => call('MenuItems', {
    ctx, row: row(id), trigger: { current: 'button' }, hide: () => picked.push('hide'),
    actions: { archive: (r, value) => picked.push([r.id, value]), ask: (r) => picked.push(['ask', r.id]) }, ...extra,
  }).nodes.filter((n) => n.type === 'button');
  assert.deepEqual(items('live').map(text), ['Archive', 'Delete…']);
  assert.deepEqual(items('old').map(text), ['Restore', 'Delete…']);
  // Without a project there is no workspace to confirm against.
  assert.deepEqual(items('loose').map(text), ['Archive']);
  assert.deepEqual(items('live', { onRename: () => picked.push('rename') }).map(text), ['Rename', 'Archive', 'Delete…']);
  for (const button of items('live')) button.onClick();
  items('old')[0].onClick();
  assert.deepEqual(picked, ['hide', ['live', true], 'hide', ['ask', 'live'], 'hide', ['old', false]]);
  statuses.set('live', { running: true });
  assert.ok(items('live').every((n) => n.disabled));
  denied.add('workspace/archiveSession');
  assert.deepEqual(items('live'), []);
  const child = { id: 'c', title: 'Helper', address: { parentSessionId: 'live', childSessionId: 'c' } };
  assert.equal(call('SessionMenu', { ctx, row: child }).result, null);
});

test('list triggers are native inputs, so row buttons keep their selectors', () => {
  const { ctx, row } = fixture(), { call } = components();
  const { nodes } = call('SessionMenu', { ctx, row: row('live') });
  assert.deepEqual(nodes.filter((n) => n.type === 'button'), []);
  const trigger = nodes.find((n) => n.type === 'input');
  assert.deepEqual([trigger.type, trigger['aria-label'], trigger['aria-expanded']], ['input', 'Actions for Chat live', false]);
});

test('the desk menu uses the host popup for pointer and keyboard and drops its registration', () => {
  const { ctx, calls, registered, statuses, row } = fixture(), { call } = components();
  const entered = [], items = [row('live'), { id: 'c', title: 'Helper', canOpen: true, address: {} }];
  const { result } = call('useDeskMenu', ctx, items, (r) => entered.push(r.id), () => entered.push('tip'));
  const [menu] = registered;
  let prevented = 0;
  const event = (x, y) => ({ clientX: x, clientY: y, preventDefault: () => prevented++, stopPropagation() {},
    currentTarget: { focus() {}, getBoundingClientRect: () => ({ left: 7, bottom: 9 }) } });
  result.bind(items[0]).onContextMenu(event(30, 40));
  result.bind(items[0]).onContextMenu(event(0, 0));
  assert.equal(prevented, 2);
  assert.deepEqual(calls.map(([, target, point]) => [target.kind, target.value.sessionId, point.x, point.y]),
    [[menu.target, 'live', 30, 40], [menu.target, 'live', 7, 9]]);
  const resolve = (id) => menu.resolve({ sessionId: id });
  assert.deepEqual(Array.from(resolve('live'), (a) => a.id), ['open', 'archive', 'delete']);
  resolve('live')[0].run();
  assert.equal(entered.at(-1), 'live');
  assert.deepEqual(Array.from(resolve('c'), (a) => a.id), ['open']);
  assert.equal(resolve('missing').length, 0);
  statuses.set('live', { running: true });
  assert.deepEqual(Array.from(resolve('live'), (a) => !!a.disabled), [false, true, true]);
  assert.equal(call('useDeskMenu', undefined, items).result.bind(items[0]), undefined);
});

test('the confirmation names what is deleted and kept, and stays open on failure', async () => {
  const { row } = fixture(), { call } = components();
  let closed = 0, fail = true;
  const props = { row: row('live'), close: () => closed++, remove: async () => { if (fail) throw Error('offline'); } };
  const render = () => call('DeleteDialog', props).nodes;
  const copy = text(render().find((n) => n.type === 'dialog'));
  for (const phrase of ['Chat live', 'subagents and side conversations', 'can’t be undone', 'Branched chats', 'shared group messages', 'project files stay'])
    assert.ok(copy.includes(phrase), phrase);
  const button = (name) => render().find((n) => n.type === 'button' && text(n) === name);
  await button('Delete permanently').onClick();
  assert.match(text(render().find((n) => n.role === 'alert')), /Couldn’t confirm/);
  assert.equal(closed, 0);
  fail = false;
  const pending = button('Delete permanently').onClick();
  assert.equal(button('Cancel').disabled, true);
  render().find((n) => n.type === 'dialog').onCancel({ preventDefault() {} });
  assert.equal(closed, 0);
  await pending;
});

test('a removed chat leaves visible items immediately', () => {
  const { call } = components(), items = [{ id: 'gone-1' }, { id: 'stays' }];
  logic.removed.add(['gone-1']);
  assert.deepEqual(Array.from(call('useVisible', items).result, (r) => r.id), ['stays']);
});
