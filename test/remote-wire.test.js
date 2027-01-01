import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { environment, scratch } from '../bench/harness.js';
import { harness, runtime, runtimeName, version } from '../scripts/harness.js';
import { remoteRoute } from '../src/remote-route.js';

const postHeaders = origin => ({ origin, 'content-type': 'application/json', 'x-orbit-remote': '1' });

test('restart pauses for delegated work, native jobs, queued inputs and terminals in other sessions',async()=>{
  assert.equal(runtimeName,'offline-'+version);
  const {busyHost}=await import(pathToFileURL(join(runtime,'node_modules/@deepseek-ai/dsh-base/remote.js')));
  let delegated=false, terminal, job;
  const agent={id:'A',status:'idle',inbox:{nextStep:[],nextTurn:[]}};
  const services={
    orbitAgents:{busy:()=>delegated},
    terminalController:{list:id=>id==='B' && terminal?[{state:terminal}]:[]},
    jobs:{list:id=>id==='B' && job?[{status:job}]:[]},
  };
  const ctx={get:key=>services[key],agents:{list:()=>[agent]},
    workspaceRegistry:{list:()=>[{sessionIds:['A','B']}]}};
  assert.equal(busyHost(ctx),false);
  delegated=true;
  assert.equal(busyHost(ctx),true);
  delegated=false;
  terminal='running';
  assert.equal(busyHost(ctx),true);
  terminal='exited';
  assert.equal(busyHost(ctx),false);
  job='stopping';
  assert.equal(busyHost(ctx),true);
  job=undefined;
  agent.inbox.nextTurn.push({});
  assert.equal(busyHost(ctx),true);
  agent.inbox.nextTurn.length=0;
  services.jobs.list=()=>{throw Error('unavailable');};
  assert.equal(busyHost(ctx),true);
});

test('update admission rejects stale, ambiguous, or concurrent choices and rechecks active work',async()=>{
  const build='a'.repeat(16),target='b'.repeat(16),peer={principal:{kind:'owner'}};
  let busy=false, checks=0, switches=0;
  const gate=Promise.withResolvers();
  const route=remoteRoute({build,busy:()=>busy,status:async()=>{
    checks++;
    if (checks===1) busy=true;
    return {managed:true,available:target,rollback:null,updating:false};
  },commit:async()=>{switches++;return gate.promise;}});
  async function post(patch) {
    const req=Readable.from([Buffer.from(JSON.stringify({action:'update',build,target,...patch}))]);
    req.url=route.path;req.method='POST';
    req.headers={host:'localhost',...postHeaders('http://localhost')};
    let code;
    await route.handler(req,{writeHead(status){code=status;},end(){}},peer);
    return code;
  }
  assert.equal(await post({}),409);
  busy=false;
  assert.equal(await post({path:'unapproved'}),400);
  assert.equal(await post({appVersion:'0.1.1'}),400);
  assert.equal(await post({target:build}),409);
  assert.equal(await post({build:'f'.repeat(16)}),409);
  assert.equal(await post({action:'rollback'}),409);
  const pending=post({});
  await wait(15);
  assert.equal(await post({}),409);
  gate.resolve(true);
  assert.equal(await pending,202);
  assert.equal(switches,1);
});

// Stock web sign-in only issues owner logins. Exercise a member at the route
// boundary without changing the listener's authentication or adding logins.
test('a non-owner cannot read remote status, see devices or request an update', async () => {
  const build = 'a'.repeat(16), target = 'b'.repeat(16);
  const host = '127.0.0.1:12345';
  const peer = { principal: { kind: 'member' }, signal: new AbortController().signal };
  let calls = 0;
  const count = () => { calls++ };
  const route = remoteRoute({ build, busy: count, status: count, commit: count, previous: count });
  assert.equal(route.auth, 'required');
  assert.equal(route.path, '/orbit/remote');
  for (const method of ['GET', 'POST']) {
    const body = Buffer.from(JSON.stringify({ action: 'update', build, target }));
    const req = Readable.from(method === 'POST' ? [body] : []);
    req.method = method;
    req.url = route.path;
    req.headers = { host, ...postHeaders('http://' + host) };
    let code;
    await route.handler(req, { writeHead(status) { code = status; return this }, end() {} }, peer);
    assert.equal(code, 403, method);
  }
  assert.equal(calls, 0);
});

async function withWeb(cwd, env, port, inspect) {
  const child = spawn(process.execPath, [harness(runtime).bin, 'web', '--host', '127.0.0.1',
    '--port', port, '--no-open'], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  let stdout = '', stderrBytes = 0;
  const collect = chunk => { stdout += chunk };
  child.stdout.setEncoding('utf8').on('data', collect);
  child.stderr.on('data', chunk => { stderrBytes += chunk.length });
  try {
    await once(child, 'spawn');
    const deadline = Date.now() + 30000;
    let link;
    while (!link && Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      await wait(50);
      link = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?=\s)/)?.[0];
    }
    assert(link, 'No disposable loopback listener, exit ' + child.exitCode);
    child.stdout.off('data', collect).resume();
    stdout = '';
    await inspect(new URL(link));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
  assert.equal(stderrBytes, 0);
}

function request(url, headers = {}, body) {
  return fetch(url, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
}

async function signIn(link) {
  const login = await request(link);
  await login.body?.cancel();
  assert.equal(login.status, 303);
  const cookies = login.headers.getSetCookie();
  assert.equal(cookies.length, 1);
  const [cookie, ...attributes] = cookies[0].split(/;\s*/);
  assert(cookie && attributes.includes('HttpOnly') && attributes.includes('SameSite=Strict') &&
    attributes.some(value => /^Max-Age=[1-9]\d*$/.test(value)), 'expected a persistent private login');
  return cookie;
}

async function checkOwner(origin, cookie, build, appVersion) {
  const page = await request(origin + '/', { cookie });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert(html.includes('<meta name="orbit-remote" content="on"'), 'missing remote opt-in');
  assert(html.includes('<meta name="orbit-build" content="' + build + '"'), 'wrong web build');
  assert(html.includes('<meta name="orbit-version" content="' + appVersion + '"'), 'wrong app version');

  const endpoint = origin + '/orbit/remote';
  async function status() {
    const response = await request(endpoint, { cookie });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
    const state = await response.json().catch(() => assert.fail('Invalid remote status JSON'));
    assert.equal(state.build, build);
    assert.equal(state.appVersion, appVersion);
    assert.equal(state.managed, false);
    assert.equal(state.available, null);
    assert.equal(state.rollback, null);
    assert.equal(typeof state.busy, 'boolean');
    assert.equal(state.updating, false);
  }
  async function denied(headers, body, expected) {
    const response = await request(endpoint, headers, body);
    await response.body?.cancel();
    assert(expected.includes(response.status), 'unexpected remote status ' + response.status);
  }

  await status();
  const headers = postHeaders(origin);
  const target = build === 'a'.repeat(16) ? 'b'.repeat(16) : 'a'.repeat(16);
  const update = { action: 'update', build, target };
  await denied({}, undefined, [401, 403]);
  await denied(headers, update, [401, 403]);
  await denied({ ...headers, cookie, origin: 'https://example.invalid' }, update, [403]);
  await denied({ ...headers, cookie, 'x-orbit-remote': '' }, update, [403]);
  await denied({ ...headers, cookie }, update, [409]);
  await denied({ ...headers, cookie }, { ...update, action: 'rollback' }, [409]);
  await status();
}

test('remote owner returns after a same-port restart without another login or a model call',
  { timeout: 120000 }, async () => {
    assert.equal(runtimeName, 'offline-' + version, 'requires DSH_PRO_OFFLINE=1');
    const { buildId, appVersion } = await import(pathToFileURL(join(runtime,
      'node_modules/@deepseek-ai/dsh-base/intelligence/version.js')));
    assert.match(buildId, /^[a-f0-9]{16}$/);
    const dir = realpathSync.native(scratch()), cwd = join(dir, 'workspace');
    let requests = 0;
    const model = createServer((_req, res) => {
      requests++;
      res.writeHead(403).end();
    });
    try {
      await once(model.listen(0, '127.0.0.1'), 'listening');
      const baseURL = 'http://127.0.0.1:' + model.address().port;
      const env = { ...environment(dir, baseURL), DSH_PRO_OFFLINE: '1', DSH_PRO_REMOTE: 'on' };
      mkdirSync(cwd, { mode: 0o700 });
      mkdirSync(env.DSH_HOME, { mode: 0o700 });
      writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
        { id: 'llm-deepseek', config: { baseURL } },
        { id: 'llm-deepseek-account', disabled: true },
        { id: 'llm-retry', disabled: true },
        { id: 'session-title-llm', disabled: true },
      ]));

      // Let the first listener reserve the ephemeral port. Only exchange its
      // launch URL once. The second URL is a readiness signal, never fetched.
      let origin, cookie;
      await withWeb(cwd, env, '0', async link => {
        origin = link.origin;
        cookie = await signIn(link);
        await checkOwner(origin, cookie, buildId, appVersion);
      });
      await withWeb(cwd, env, new URL(origin).port, async link => {
        assert.equal(link.origin, origin);
        await checkOwner(origin, cookie, buildId, appVersion);
      });
    } finally {
      const closed = new Promise(resolve => model.close(resolve));
      model.closeAllConnections();
      await closed;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
    assert.equal(requests, 0);
  });
