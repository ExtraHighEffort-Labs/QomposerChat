import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { profileRoute } from '../src/profile-route.js';
import { defaults } from '../src/profile-schema.js';

const owner = () => ({ principal: { kind: 'owner' }, signal: new AbortController().signal });
const headers = { host: 'localhost:7111', origin: 'http://localhost:7111', 'sec-fetch-site': 'same-origin',
  'content-type': 'application/json; charset=UTF-8', 'x-orbit-profiles': '1' };
const revision = 5, sourceId = 'session-a', sourceRevision = 'b'.repeat(32), digest = 'c'.repeat(64);
const template = { name: 'Fee editor', instructions: 'Update "fee: total".\nCheck ☀.', preset: 'write' };
const role = { id: 'a'.repeat(32), ...template };
const source = { id: sourceId, revision: sourceRevision, route: 'account', writable: true,
  tools: ['read','grep','glob','edit','write'] };
const entry = { ...role, origin: 'personal', enabled: true };
const snapshot = { revision, roles: [...defaults.map(r => ({ ...r, origin: 'builtin', enabled: true })), entry],
  disabledPresets: ['research'], unavailable: false, sources: [source], extension: 'ready', busy: false };
const list = { action: 'list' };
const save = { action: 'save', revision, role };
const toggle = { action: 'toggle', revision, id: 'builtin-reader', enabled: false };
const preset = { action: 'preset', revision, preset: 'edit', enabled: true };
const remove = { action: 'remove', revision, id: role.id };
const project = { action: 'preview', kind: 'project', sourceId };
const extension = { action: 'preview', kind: 'extension' };
const fromProject = { action: 'import', kind: 'project', sourceId, digest, index: 0, revision };
const fromExtension = { action: 'import', kind: 'extension', digest, index: 11, revision };
const delegate = { action: 'delegate', id: 'd'.repeat(32), confirmed: true, revision, roleId: role.id,
  sourceId, sourceRevision, task: 'Update fees.\nVerify totals.', files: ['src/fee.js'],
  requestLimit: 3, minutes: 60, review: true };
const read = { ...delegate, roleId: 'builtin-reader', files: [], requestLimit: 1, minutes: 1, review: false };
const actions = [list, save, toggle, preset, remove, project, extension, fromProject, fromExtension, delegate];

function response(input) {
  if (input.action === 'delegate') return { ...snapshot, started: input.id };
  if (input.action !== 'preview') return snapshot;
  const preview = { kind: input.kind, digest, roles: [template] };
  if (input.kind === 'project') preview.sourceId = input.sourceId;
  return { ...snapshot, preview };
}

async function request(handle, options = {}) {
  const { input = list, chunks = [Buffer.from(JSON.stringify(input))], peer = owner(), ...rest } = options;
  const req = Object.assign(Readable.from(chunks), { url: '/orbit/profiles', method: 'POST', headers }, rest);
  const res = {
    writeHead(status, head) { this.status = status; this.headers = head; },
    end(json) { this.body = JSON.parse(json); },
  };
  const route = profileRoute(handle);
  assert.deepEqual([route.kind, route.path, route.auth], ['exact','/orbit/profiles','required']);
  await route.handler(req, res, peer);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
  assert.match(res.headers['Content-Type'], /^application\/json; charset=utf-8$/i);
  return { status: res.status, body: res.body };
}

async function rejected(options, status = 400) {
  let calls = 0;
  const actual = await request(() => { calls++; return snapshot; }, options);
  assert.equal(calls, 0);
  assert.deepEqual(actual, { status, body: { error: status === 400 ? 'invalid' : 'forbidden' } });
}

test('the exact owner actions reach the host with the peer, current admission and canonical role', async () => {
  for (const input of [...actions, read, { ...toggle, id: role.id, enabled: true },
    { ...delegate, roleId: 'builtin-implementer', requestLimit: 50 }]) {
    const peer = owner();
    let received;
    const result = await request((value, actual, admitted) => {
      received = { value, actual, admitted: admitted() };
      return response(value);
    }, { input, peer });
    assert.deepEqual(result, { status: 200, body: response(input) });
    assert.equal(received.actual, peer);
    assert.equal(received.admitted, true);
    assert.deepEqual(received.value, input);
  }
  let canonical;
  await request(value => { canonical = value; return snapshot; },
    { input: { ...save, role: { ...role, name: ' Fee editor ' } } });
  assert.deepEqual(canonical, save);
});

test('no missing or extra fields, editable built-ins, internal store imports or arbitrary paths', async () => {
  for (const input of actions) {
    await rejected({ input: { ...input, path: 'other.json' } });
    for (const key of Object.keys(input)) await rejected({ input: { ...input, [key]: undefined } });
  }
  for (const input of [null, [], {}, 'save', { action: 'constructor' }, { action: ['list'] },
    { ...save, revision: -1 }, { ...save, revision: 0.5 }, { ...save, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...save, revision: '5' }, { ...toggle, id: 'builtin-other' }, { ...toggle, enabled: 0 },
    { ...preset, preset: ['read'] }, { ...preset, enabled: 'false' }, { ...preset, preset: 'shell' },
    { ...remove, id: 'builtin-reader' }, { ...remove, id: [role.id] }, { ...project, sourceId: ' ' },
    { ...project, sourceId: 'x'.repeat(257) }, { ...extension, sourceId }, { ...extension, kind: 'personal' },
    { ...fromProject, digest: digest.toUpperCase() }, { ...fromProject, digest: [digest] },
    { ...fromExtension, index: -1 }, { ...fromExtension, index: 12 }, { ...fromExtension, index: 1.1 },
    { ...fromExtension, sourceId }, { action: 'import', revision, origin: 'project', role }]) {
    await rejected({ input });
  }
  for (const bad of [null, [], template, defaults[0], entry, { ...role, enabled: true },
    { ...role, name: 'x'.repeat(61) }, { ...role, instructions: 'x'.repeat(2001) },
    { ...role, preset: 'shell' }, { ...role, instructions: { text: 'nested' } },
    { ...role, tools: ['write'] }, { ...role, model: 'override' }]) {
    await rejected({ input: { ...save, role: bad } });
  }
});

test('a delegation requires explicit consent, pinned revisions, an exact assignment and a bounded budget', async () => {
  for (const patch of [
    { confirmed: false }, { confirmed: 1 }, { confirmed: 'true' }, { confirmed: [true] },
    { id: 'builtin-reader' }, { id: [delegate.id] }, { roleId: 'builtin-other' }, { roleId: role.id.toUpperCase() },
    { sourceId: 'session\nb' }, { sourceRevision: 'b'.repeat(31) }, { sourceRevision: [sourceRevision] },
    { task: ' \n\t' }, { task: '\ud800' }, { task: '\x00x' }, { task: 'x'.repeat(4001) },
    { files: 'src/fee.js' }, { files: [null] }, { files: ['../private'] }, { files: ['a.js','A.js'] },
    { files: Array.from({ length: 17 }, (_, i) => i + '.js') }, { roleId: 'builtin-reader' },
    { roleId: 'builtin-implementer', files: [], review: false }, { files: [] },
    { review: 'true' }, { requestLimit: 2 }, { requestLimit: 0, review: false }, { requestLimit: 51 },
    { requestLimit: 3.1 }, { minutes: 0 }, { minutes: 61 }, { minutes: '5' }, { worktreeId: role.id },
  ]) await rejected({ input: { ...delegate, ...patch } });
});

test('duplicate JSON names cannot override consent, a nested preset or an import choice', async () => {
  for (const raw of [
    JSON.stringify(delegate).replace('"confirmed":', '"conf\\u0069rmed":false,"confirmed":'),
    JSON.stringify(save).replace('"preset":', '"pres\\u0065t":"read","preset":'),
    JSON.stringify(fromProject).replace('"index":', '"index":1,"index":'),
    '{"action":"save","action":"list"}',
  ]) await rejected({ chunks: [raw] });
});

test('only a live owner using the exact same-origin POST and profile header is admitted', async () => {
  for (const options of [
    { method: 'GET' }, { url: '/orbit/profiles/' }, { url: '/orbit/profiles?list' }, { aborted: true },
    { socket: { destroyed: true } }, { peer: null }, { peer: { principal: { kind: 'owner' } } },
    { peer: { ...owner(), principal: { kind: 'guest' } } }, { peer: { ...owner(), signal: AbortSignal.abort() } },
    { peer: { get principal() { throw Error('private'); } } },
    { headers: { ...headers, host: undefined } }, { headers: { ...headers, origin: 'https://other.invalid' } },
    { headers: { ...headers, 'sec-fetch-site': 'same-site' } },
    { headers: { ...headers, 'x-orbit-profiles': undefined, 'x-orbit-compare': '1' } },
    { headers: { ...headers, 'x-orbit-profiles': '0' } },
    { headersDistinct: { 'x-orbit-profiles': ['1','1'] } }, { headersDistinct: { origin: ['a','b'] } },
  ]) await rejected(options, 403);
  const secure = { ...headers, origin: 'https://' + headers.host, 'sec-fetch-site': undefined };
  assert.equal((await request(response, { headers: secure })).status, 200);
});

test('bounded UTF-8 JSON counts streamed bytes, split characters and the declared length', async () => {
  const json = Buffer.from(JSON.stringify(save));
  const split = json.indexOf('☀') + 1;
  const chunks = [json.subarray(0, split), json.subarray(split), Buffer.alloc(65536 - json.length, 32)];
  assert.equal((await request(response, { chunks, headers: { ...headers, 'content-length': '65536' } })).status, 200);
  await rejected({ chunks: [...chunks, ' '] });
  await rejected({ chunks: [json.subarray(0, split), Buffer.from([255]), json.subarray(split)] });
  await rejected({ chunks: ['{'] });
  await rejected({ chunks: [] });
  for (const patch of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/json;charset=utf-16' },
    { 'content-encoding': 'gzip' }, { 'content-length': '1' }, { 'content-length': '65537' },
    { 'content-length': 'invalid' }]) await rejected({ headers: { ...headers, ...patch } });
});

test('revocation prevents dispatch and suppresses both success and error details during async work', async () => {
  const controller = new AbortController();
  async function* chunks() {
    yield Buffer.from(JSON.stringify(delegate));
    controller.abort();
  }
  await rejected({ chunks: chunks(), peer: { ...owner(), signal: controller.signal } }, 403);
  const forbidden = { status: 403, body: { error: 'forbidden' } };
  for (const fail of [false, true]) {
    const checks = [];
    const result = await request(async (_, peer, admitted) => {
      checks.push(admitted());
      await Promise.resolve();
      peer.principal.kind = 'guest';
      checks.push(admitted());
      if (fail) throw Object.assign(Error('private'), { code: 'busy' });
      return snapshot;
    }, { input: save });
    assert.deepEqual(checks, [true, false]);
    assert.deepEqual(result, forbidden);
  }
  const late = await request((_, peer) => ({
    ...snapshot, get roles() { peer.principal.kind = 'guest'; return snapshot.roles; },
  }));
  assert.deepEqual(late, forbidden);
  const failure = await request((_, peer) => {
    throw { get code() { peer.principal.kind = 'guest'; return 'stale_revision'; } };
  });
  assert.deepEqual(failure, forbidden);
});

test('owner responses project only library, source and explicitly requested preview or run fields', async () => {
  const extra = { path: 'private', model: 'private', prompt: 'private', toJSON: () => 'private' };
  const value = {
    ...snapshot, ...extra, started: delegate.id, roles: snapshot.roles.map(r => ({ ...r, ...extra })),
    sources: [{ ...source, ...extra }],
    preview: { ...response(project).preview, ...extra, roles: [{ ...template, ...extra }] },
  };
  for (const input of [list, project, delegate]) {
    assert.deepEqual(await request(() => value, { input }), { status: 200, body: response(input) });
  }
  const result = await request(input => { Object.assign(input, project); return value; });
  assert.deepEqual(result, { status: 200, body: snapshot });
  const offline = { ...snapshot, revision: 0, roles: [], disabledPresets: [], unavailable: true };
  assert.deepEqual(await request(() => offline), { status: 200, body: offline });
});

test('malformed snapshots and mismatched previews or run IDs fail closed', async () => {
  const unavailable = { status: 409, body: { error: 'unavailable' } };
  for (const patch of [
    { error: 'private' }, { revision: -1 }, { extension: 'private' }, { unavailable: 'no' }, { busy: 0 },
    { unavailable: true }, { roles: Array(36).fill(entry) }, { roles: [entry, entry] },
    { roles: [entry, { ...entry, id: delegate.id, name: 'FEE EDITOR' }] }, { roles: [{ ...entry, origin: 'unknown' }] },
    { roles: [{ ...entry, instructions: { text: 'private' } }] }, { roles: [{ ...entry, enabled: 1 }] },
    { roles: [{ ...snapshot.roles[0], preset: 'write' }] }, { disabledPresets: ['private'] },
    { sources: Array(4097).fill(source) }, { sources: [{ ...source, id: { root: 'private' } }] },
    { sources: [{ ...source, route: 'private' }] }, { sources: [{ ...source, revision: 'private' }] },
    { sources: [{ ...source, writable: 1 }] }, { sources: [{ ...source, tools: ['private'] }] },
  ]) assert.deepEqual(await request(() => ({ ...snapshot, ...patch })), unavailable);
  for (const patch of [{ kind: 'extension' }, { sourceId: 'other' }, { digest: 'private' },
    { roles: [] }, { roles: Array(13).fill(template) }, { roles: [{ ...template, preset: 'private' }] }]) {
    const preview = { ...response(project).preview, ...patch };
    assert.deepEqual(await request(() => ({ ...snapshot, preview }), { input: project }), unavailable);
  }
  assert.deepEqual(await request(() => response(project), { input: extension }), unavailable);
  assert.deepEqual(await request(() => ({ ...response(project), sources: [] }), { input: project }), unavailable);
  assert.deepEqual(await request(() => ({ ...response(extension), extension: 'off' }), { input: extension }), unavailable);
  assert.deepEqual(await request(() => ({ ...snapshot, started: role.id }), { input: delegate }), unavailable);
});

test('only allowlisted host error codes leave the route', async () => {
  for (const code of ['stale_revision','stale_id','source_unavailable','profile_unavailable','duplicate_name',
    'library_full','storage_unavailable','permission_denied','invalid_pack','untrusted','stale_preview','busy',
    'queue_full','invalid','unavailable','forbidden']) {
    const result = await request(() => { throw Object.assign(Error('private'), { code }); });
    assert.deepEqual(result, { status: code === 'forbidden' ? 403 : 409, body: { error: code } });
  }
  for (const error of [Error('private'), { code: 'private' }, { code: ['busy'] }, { get code() { throw Error(); } }]) {
    const result = await request(() => { throw error; });
    assert.deepEqual(result, { status: 409, body: { error: 'unavailable' } });
  }
});
