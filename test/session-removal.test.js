import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';
import { createSessionRemoval, installSessionRemoval, sessionRemovalRoute } from '../src/session-removal.js';

const dsh = harness(process.env.DSH_ROOT ?? runtime);
const load = name => import(pathToFileURL(dsh.resolve('@deepseek-ai/' + name)));
const { Context } = await load('cordis');
const plugins = [];
for (const [name, config] of [
  ['dsh-storage'], ['dsh-storage-json', home => ({ root: join(home, 'storages') })],
  ['dsh-storage-domain', () => ({ backend: 'json' })],
  ['dsh-session-persistence-jsonl', home => ({ root: join(home, 'sessions') })],
  ['dsh-session-store'], ['dsh-session-data-persisted'], ['dsh-session-projection'],
  ['dsh-session-projection-cache', () => ({ writeEveryEvents: 200, writeIntervalMs: 5000 })],
  ['dsh-llm'], ['dsh-system-prompt', () => ({ personaPrefix: '' })], ['dsh-tools'],
  ['dsh-agent'], ['dsh-agent-loop'],
  ['dsh-session-query-sqlite', () => ({ path: ':memory:', openAt: 'never' })], ['dsh-workspace'],
]) {
  const module = await load(name);
  plugins.push([module.apply ? module : module.default, config]);
}

async function boot(home) {
  const ctx = new Context();
  for (const [plugin, config] of plugins) await ctx.plugin(plugin, config?.(home));
  return ctx;
}

async function fixture(t, groups) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'orbit-removal-'));
  const home = join(dir, 'home'), project = join(dir, 'project'), other = join(dir, 'other');
  for (const path of [home, project, other]) await fs.mkdir(path);
  await fs.writeFile(join(project, 'keep.txt'), 'project data');
  const f = { dir, home, project };
  t.after(async () => {
    try { await f.ctx?.fiber.dispose(); }
    finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  });
  f.start = async () => {
    f.ctx = await boot(home);
    // The web controller is a plugin that discards the handles it creates.
    await f.ctx.inject(['agents'], ctx => { f.owner = ctx; });
    f.remove = createSessionRemoval(f.ctx, home, groups);
  };
  f.stop = async () => { await f.ctx.fiber.dispose(); f.ctx = undefined; };
  await f.start();
  f.workspace = await f.ctx.workspaceRegistry.create(project);
  f.other = await f.ctx.workspaceRegistry.create(other);
  f.create = async (id, meta = {}, workspace = f.workspace) => {
    const handle = await f.owner.agents.create({ sessionId: id, meta: { cwd: project, ...meta } });
    await workspace.attachSession(id);
    handle.agent.session.append('session/title',
      { title: 'private title', source: { kind: 'user' }, messageSeqs: [] });
    await f.ctx.sessions.flush(handle.agent.session);
    return handle;
  };
  f.dir = async id => dirname((await f.ctx.sessionPersistence.stat(id)).location.path);
  f.delete = (sessionId, workspaceId = f.workspace.id) => f.remove({ workspaceId, sessionId });
  f.intact = async id => {
    assert(await f.ctx.sessionPersistence.stat(id));
    assert(f.ctx.workspaceRegistry.resolveBySession(id));
  };
  return f;
}

const exists = path => fs.stat(path).then(() => true, () => false);
async function contents(root) {
  let text = '';
  for (const entry of await fs.readdir(root, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) text += entry.name + '\n' + await fs.readFile(join(entry.parentPath, entry.name), 'latin1');
  return text;
}

test('a live idle session is removed durably and stays gone after a restart', async t => {
  const forgotten = [];
  const f = await fixture(t, { busy: () => false, forget: async (...args) => { forgotten.push(args); } });
  await f.create('session-live');
  await f.create('session-kept');
  const path = await f.dir('session-live');
  await f.delete('session-live');
  assert.equal(await exists(path), false);
  assert.equal(f.ctx.agents.get('session-live'), undefined);
  assert.equal(f.ctx.sessions.get('session-live'), undefined);
  assert.deepEqual(forgotten, [[f.workspace.id, 'session-live']]);
  await assert.rejects(f.delete('session-live'), { code: 'stale' });
  await f.stop();
  assert(!(await contents(join(f.home, 'storages'))).includes('session-live'));
  await f.start();
  assert.equal(await f.ctx.sessionPersistence.stat('session-live'), undefined);
  assert.deepEqual(f.ctx.workspaceRegistry.list().find(w => w.id === f.workspace.id).sessionIds, ['session-kept']);
  await assert.rejects(f.ctx.agents.resume({ resumeSessionId: 'session-live' }));
  assert.equal(await fs.readFile(join(f.project, 'keep.txt'), 'utf8'), 'project data');
  assert.deepEqual(await fs.readdir(f.project), ['keep.txt']);
});

test('an archived cold session is removed with its archive entry', async t => {
  const f = await fixture(t);
  await f.create('session-cold');
  await f.ctx.workspaceRegistry.archiveSession('session-cold');
  await f.stop();
  await f.start();
  assert.equal(f.ctx.agents.get('session-cold'), undefined);
  await f.delete('session-cold');
  assert.deepEqual(f.ctx.workspaceRegistry.archivedSessionIds, []);
  assert.equal(await f.ctx.sessionPersistence.stat('session-cold'), undefined);
});

test('side conversations go with their parent while ordinary forks stay', async t => {
  const f = await fixture(t);
  await f.create('session-root');
  await f.create('session-side', { parentSession: 'session-root', origin: 'side' });
  await f.create('session-fork', { parentSession: 'session-root' });
  await assert.rejects(f.delete('session-side'), { code: 'forbidden' });
  await f.delete('session-root');
  assert.equal(await f.ctx.sessionPersistence.stat('session-side'), undefined);
  await f.intact('session-fork');
});

test('ownership is checked for the session and its descendants', async t => {
  const f = await fixture(t);
  await f.create('session-root');
  await assert.rejects(f.delete('session-root', f.other.id), { code: 'forbidden' });
  await assert.rejects(f.delete('session-missing'), { code: 'stale' });
  await f.create('session-side', { parentSession: 'session-root', origin: 'side' }, f.other);
  await assert.rejects(f.delete('session-root'), { code: 'forbidden' });
  await f.intact('session-root');
  await f.intact('session-side');
});

test('activity, queued input and pinned groups refuse without changing anything', async t => {
  let grouped = false;
  const f = await fixture(t, { busy: () => grouped, forget: async () => assert.fail() });
  const { agent } = await f.create('session-busy');
  const refused = async () => {
    await assert.rejects(f.delete('session-busy'), { code: 'busy' });
    assert.equal(f.ctx.agents.get('session-busy'), agent);
    await f.intact('session-busy');
  };
  grouped = true;
  await refused();
  grouped = false;
  const off = f.ctx.on('workspace/session-activity', async (_, next) => [{ kind: 'schedule' }, ...await next()]);
  await refused();
  off();
  const running = t.mock.getter(agent, 'status', () => 'running');
  await refused();
  running.mock.restore();
  const queued = t.mock.getter(agent.inbox, 'nextTurn', () => [{}]);
  await refused();
  queued.mock.restore();
  // Work that begins during the asynchronous checks is seen by the last one.
  const late = f.ctx.on('workspace/session-activity', async (_, next) => { grouped = true; return next(); });
  await refused();
  late();
});

test('input queued in a cold session refuses', async t => {
  const f = await fixture(t);
  await f.create('session-queued');
  await f.stop();
  await f.start();
  const observe = f.ctx.sessionQuery.observeSession;
  assert.deepEqual((await f.ctx.sessionQuery.observeSession('session-queued')).projections.values.inbox,
    { 'next-turn': [], 'next-step': [] });
  const service = f.ctx.sessionQuery[Symbol.for('cordis.original')] ?? f.ctx.sessionQuery;
  service.observeSession = async function (...args) {
    const view = await observe.apply(this, args);
    return { projections: { values: { inbox: { 'next-turn': [{}], 'next-step': [] } } },
      [Symbol.dispose]: () => view[Symbol.dispose]() };
  };
  await assert.rejects(f.delete('session-queued'), { code: 'busy' });
  await f.intact('session-queued');
});

test('a writer held elsewhere refuses and leaves the session usable', async t => {
  const f = await fixture(t);
  await f.create('session-held');
  await f.stop();
  await f.start();
  const writer = await f.ctx.sessionPersistence.open('session-held', 'write');
  await assert.rejects(f.delete('session-held'), { code: 'busy' });
  await writer.close();
  await f.intact('session-held');
  const { agent } = await f.ctx.agents.resume({ resumeSessionId: 'session-held' });
  assert.equal(agent.id, 'session-held');
});

test('a resume during removal cannot bring the session back, and removals do not overlap', async t => {
  const f = await fixture(t);
  await f.create('session-race');
  // An Agent created directly on the root context has no plugin runtime.
  await f.ctx.agents.create({ sessionId: 'session-next', meta: { cwd: f.project } });
  await f.workspace.attachSession('session-next');
  let resumed;
  f.ctx.on('agent/disposed', ({ agent }) => {
    if (agent.id === 'session-race' && !resumed)
      resumed = f.ctx.agents.resume({ resumeSessionId: agent.id }).then(() => 'live', () => 'rejected');
  });
  const removal = f.delete('session-race');
  await assert.rejects(f.delete('session-next'), { code: 'busy' });
  await removal;
  assert.equal(await resumed, 'rejected');
  assert.equal(f.ctx.agents.get('session-race'), undefined);
  assert.equal(await f.ctx.sessionPersistence.stat('session-race'), undefined);
  await f.delete('session-next');
});

test('linked storage is refused and its target survives', async t => {
  const f = await fixture(t);
  await f.create('session-link');
  const path = await f.dir('session-link');
  await fs.symlink(f.project, join(path, 'linked'), 'junction');
  await assert.rejects(f.delete('session-link'), { code: 'unavailable' });
  await f.intact('session-link');
  await fs.rm(join(path, 'linked'));
  await f.stop();
  const moved = join(f.home, 'moved');
  await fs.rename(path, moved);
  await fs.symlink(moved, path, 'junction');
  await f.start();
  await assert.rejects(f.delete('session-link'));
  assert.equal(await exists(moved), true);
  assert((await fs.readdir(moved)).length > 0);
  assert.equal(await fs.readFile(join(f.project, 'keep.txt'), 'utf8'), 'project data');
});

test('install registers the route and removes it with the plugin', async t => {
  const f = await fixture(t), routes = new Set();
  f.ctx.provide('sessionController', {});
  f.ctx.provide('webServer', { register(route) { routes.add(route); return () => routes.delete(route); } });
  const plugin = f.ctx.plugin({ name: 'removal-host', apply: ctx => installSessionRemoval(ctx, f.home) });
  await plugin;
  await new Promise(setImmediate);
  assert.deepEqual([...routes].map(r => [r.kind, r.path, r.auth]), [['exact', '/orbit/session-removal', 'required']]);
  await plugin.dispose();
  assert.equal(routes.size, 0);
});

const ids = { workspaceId: '3f0c8a52-6c55-4a43-9f0f-0a7f7b0f8f11', sessionId: 'session-one' };
const valid = { action: 'delete', ...ids, confirm: ids.sessionId };
async function request(remove, { raw = JSON.stringify(valid), headers = {}, method = 'POST', peer } = {}) {
  const req = Object.assign(Readable.from([Buffer.from(raw)]), { method, url: '/orbit/session-removal',
    headers: { host: 'localhost:1', origin: 'http://localhost:1', 'content-type': 'application/json',
      'x-orbit-session': '1', ...headers } });
  const res = Object.assign(new EventEmitter(), {
    writeHead(status, head) { Object.assign(this, { status, head }); },
    end(text) { this.value = JSON.parse(text); this.writableEnded = true; },
  });
  await sessionRemovalRoute(remove).handler(req, res,
    peer ?? { principal: { kind: 'owner' }, signal: new AbortController().signal });
  assert.equal(res.head['Cache-Control'], 'private, no-store');
  return [res.status, res.value];
}

test('the route admits one exact owner request', async () => {
  let seen;
  assert.deepEqual(await request(async value => { seen = value; }), [200, { ok: true, sessionId: ids.sessionId }]);
  assert.deepEqual(seen, ids);
  const never = () => assert.fail('must not remove');
  for (const change of [{ method: 'GET' }, { headers: { origin: 'http://evil.test' } }, { headers: { origin: undefined } },
    { headers: { 'x-orbit-session': '0' } }, { headers: { 'sec-fetch-site': 'cross-site' } },
    { peer: { principal: { kind: 'guest' }, signal: new AbortController().signal } },
    { peer: { principal: { kind: 'owner' }, signal: AbortSignal.abort() } }])
    assert.deepEqual(await request(never, change), [403, { error: 'forbidden' }]);
  const json = value => ({ raw: JSON.stringify({ ...valid, ...value }) });
  for (const change of [json({ confirm: 'session-two' }), json({ action: 'archive' }), json({ extra: 1 }),
    json({ sessionId: '../x', confirm: '../x' }), json({ sessionId: 'a/b', confirm: 'a/b' }),
    json({ sessionId: ['session-one'] }), json({ workspaceId: '' }), json({ sessionId: 'a'.repeat(201), confirm: 'a'.repeat(201) }),
    { raw: JSON.stringify(valid).replace('{', '{"action":"delete",') }, { raw: 'null' }, { raw: '{' },
    { raw: ' '.repeat(1025) }, { headers: { 'content-type': 'text/plain' } }, { headers: { 'content-encoding': 'gzip' } }])
    assert.deepEqual(await request(never, change), [400, { error: 'invalid' }]);
});

test('the route reports only public error codes', async () => {
  for (const code of ['busy', 'stale', 'unavailable'])
    assert.deepEqual(await request(async () => { throw Object.assign(Error(), { code }); }), [409, { error: code }]);
  assert.deepEqual(await request(async () => { throw Error('C:/private/path'); }), [409, { error: 'unavailable' }]);
  const controller = new AbortController();
  assert.deepEqual(await request(async (_, guard) => { controller.abort(); guard(); },
    { peer: { principal: { kind: 'owner' }, signal: controller.signal } }), [403, { error: 'forbidden' }]);
});
