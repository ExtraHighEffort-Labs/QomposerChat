import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { environment, scratch, sse } from './harness.js';
import { project, runtimeName, version } from '../scripts/harness.js';

// Supply an idle Standard parent. Observe real native turns and shell results
// without replacing any of the host's tools, permissions or budget accounting.
const observer = `
  import { appendFileSync, writeFileSync } from 'node:fs';
  export const name = 'orbit-team-test';
  const profiles = process.env.DSH_PRO_PROFILES === 'on';
  export const inject = ['agents', 'agentPresets', 'webServer', 'workspaceRegistry', 'tools',
    ...(profiles ? ['sandboxPolicy', 'approval'] : [])];
  export function apply(ctx) {
    const record = row => appendFileSync(process.env.ORBIT_EVENTS, JSON.stringify(row) + '\\n');
    ctx.on('agent/status', ({ agent, status }) => record({ id: agent.id, status }));
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/end') record({ id: session.id, cwd: session.header.cwd,
        ...(profiles && { mode: ctx.sandboxPolicy.resolve({ session }).mode, approval: ctx.approval.overrideOf(session) }),
        workspace: ctx.workspaceRegistry.resolveBySession(session.id)?.id, reason: event.data.reason.kind });
    });
    ctx.on('tools/result', (exec, result) => {
      if (exec.name === 'pwsh' || exec.name === 'bash') record({ id: exec.agent.id,
        shell: exec.name, command: exec.arguments.command, ok: !result.isError });
    });
    let started = false;
    ctx.on('webserver/request', async (req, res, next) => {
      if (!started) {
        started = true;
        const cwd = process.cwd();
        const workspace = await ctx.workspaceRegistry.create(cwd);
        const { agent } = await ctx.agents.create({
          agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' },
          meta: { cwd, agentPreset: 'standard' },
          setup: async scope => { await ctx.agentPresets.mount(scope, 'standard') },
        });
        await workspace.attachSession(agent.id);
        if (profiles && process.env.ORBIT_PARENT_POLICY === '1') {
          ctx.tools.guard(exec=>exec.agent===agent && exec.arguments.file_path==='guarded.txt'
            ? 'Parent denied this file' : undefined);
          ctx.on('tools/pre-execute',async(exec,proceed)=>{
            if (exec.agent===agent && ['protected.txt','.orbit/roles.json'].includes(exec.arguments.file_path))
              return {kind:'deny',reason:'Parent file policy'};
            return proceed();
          },{prepend:true});
        }
        writeFileSync(process.env.ORBIT_OWNER, JSON.stringify({
          id: agent.id, status: agent.status, workspaceId: workspace.id,
        }));
      }
      return next();
    }, { prepend: true });
  }`;

function repository(cwd, env, files) {
  const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Fixture',
    '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + join(env.HOME, 'no-hooks'), ...args],
  { cwd: dir, env, windowsHide: true, timeout: 10000, encoding: 'utf8' }).trimEnd();
  mkdirSync(cwd, { mode: 0o700 });
  git(cwd, 'init', '-q', '-b', 'main', '--template=');
  for (const [file, text] of Object.entries(files)) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  git(cwd, 'add', '--', ...Object.keys(files));
  git(cwd, 'commit', '-qm', 'fixture');
  const base = git(cwd, 'rev-parse', 'HEAD');
  function unchanged() {
    assert.equal(git(cwd, 'branch', '--show-current'), 'main');
    assert.equal(git(cwd, 'rev-parse', 'HEAD'), base);
    assert.equal(git(cwd, 'status', '--porcelain', '--untracked-files=all'), '');
    for (const [file, text] of Object.entries(files)) assert.equal(readFileSync(join(cwd, file), 'utf8'), text);
  }
  return { git, base, unchanged };
}

async function signIn(child) {
  let output = '';
  const collect = chunk => { output += chunk };
  child.stdout.setEncoding('utf8').on('data', collect);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
    const link = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?=\s)/)?.[0];
    if (link) {
      child.stdout.off('data', collect).resume();
      const login = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(30000) });
      await login.body?.cancel();
      assert([302, 303].includes(login.status), 'login status ' + login.status);
      const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
      assert(cookie, 'missing disposable session cookie');
      return { origin: new URL(link).origin, cookie };
    }
    await wait(50);
  }
  assert.fail('No disposable loopback login URL, exit ' + child.exitCode);
}

// Arrival order between siblings is deliberately unspecified. Match each
// script to its own brief and leave the first responses open until released.
function script(plan, steps) {
  const calls = Object.fromEntries(plan.tasks.map(task => [task.id, []]));
  const order = [], held = new Map();
  let released = false;
  function respond(body, res, index) {
    const prompt = body.messages.filter(m => m.role === 'user').flatMap(m => m.content);
    const matches = plan.tasks.filter(task => prompt.some(block => block.text?.includes(task.brief)));
    assert.equal(matches.length, 1, 'expected one identifiable task brief');
    const [{ id }] = matches;
    const reply = steps[id]?.[calls[id].length];
    assert(reply, 'unexpected request for ' + id);
    calls[id].push(body);
    order.push(id);
    const send = () => res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sse(reply, index));
    if (released) return send();
    assert(!held.has(id), 'duplicate held request for ' + id);
    held.set(id, send);
    res.once('close', () => held.delete(id));
  }
  function release(ids = [...held.keys()]) {
    released = true;
    for (const id of ids) {
      const send = held.get(id);
      held.delete(id);
      send();
    }
  }
  return { calls, order, held, respond, release };
}

// Share the disposable owner, real web host and instrumented loopback transport.
// Each suite owns its request script and must check its expected wire model.
export async function withAgentWeb(files, {
  compare = false, profiles = false, teams = true, readOnly = false, concurrency = 2, respond,
  parentPolicy = false, extension, navigationTrace = false,
}, run) {
  assert.equal(runtimeName, 'offline-' + version, 'requires DSH_PRO_OFFLINE=1');
  const dir = realpathSync.native(scratch()), cwd = join(dir, 'workspace'), pool = join(dir, 'pool');
  let child, closed, failure, attempts = 0, stderrBytes = 0;
  const server = createServer(async (req, res) => {
    const index = attempts++;
    try {
      assert(req.method === 'POST' && req.url === '/v1/messages' && !req.headers.authorization &&
        !req.headers['x-dsh-auth-token'] && req.headers['x-api-key'] === 'offline-dsh-credential',
        'expected a synthetic Messages request');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = Buffer.concat(chunks);
      const body = JSON.parse(payload);
      assert(respond, 'unexpected model request');
      respond(body, res, index, payload.length);
    } catch (error) {
      failure ??= error;
      res.writeHead(403).end();
    }
  });
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const env = {
      ...environment(dir, origin), DSH_PRO_OFFLINE: '1', npm_config_offline: 'true',
      DSH_PERMISSION_MODE: readOnly ? 'read-only' : 'workspace-write',
      DSH_PRO_AGENTS: 'on', DSH_PRO_AGENT_POOL: pool, DSH_PRO_AGENT_CONCURRENCY: String(concurrency),
      ...(teams && { DSH_PRO_TEAMS: 'on' }),
      ...(profiles && { DSH_PRO_PROFILES: 'on' }),
      ...(parentPolicy && { ORBIT_PARENT_POLICY: '1' }),
      ...(navigationTrace && { DSH_PRO_MODE:'hybrid', DSH_PRO_SEARCH:'smart', DSH_PRO_TRACE:'1' }),
      ...(compare && { DSH_PRO_COMPARE: 'on' }),
      DSH_PRO_CHECKPOINTS: 'on', DSH_PRO_VERIFY: 'on',
      ORBIT_OWNER: join(dir, 'owner.json'), ORBIT_EVENTS: join(dir, 'events.jsonl'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'no-global'),
      GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
    };
    if (process.platform === 'win32') env.ProgramFiles = process.env.ProgramFiles;
    const repo = repository(cwd, env, files);
    mkdirSync(pool, { mode: 0o700 });
    mkdirSync(env.DSH_HOME, { mode: 0o700 });
    if (extension) {
      const folder=join(env.DSH_HOME,'pro','extensions');
      mkdirSync(folder,{mode:0o700,recursive:true});
      writeFileSync(join(folder,'roles.wasm'),extension.bytes,{flag:'wx'});
      env.DSH_PRO_ROLE_EXTENSIONS='on';
      env.DSH_PRO_ROLE_EXTENSION_SHA256=extension.approved;
    }
    const plugin = join(dir, 'observer.mjs');
    writeFileSync(plugin, observer);
    writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
      { id: 'llm-deepseek', config: { baseURL: origin } },
      { id: 'llm-deepseek-account', disabled: true },
      { id: 'llm-retry', disabled: true },
      { id: 'session-title-llm', disabled: true },
      { insert: [{ id: 'orbit-team-test', name: plugin.replaceAll('\\', '/') }] },
    ]));

    async function boot() {
      child = spawn(process.execPath, [join(project, 'scripts/qomposerchat.js'), 'web',
        '--host', '127.0.0.1', '--port', '0', '--no-open'],
      { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stderr.on('data', chunk => { stderrBytes += chunk.length });
      closed = new Promise(resolve => child.once('close', resolve));
      await once(child, 'spawn');
      const login = await signIn(child);
      async function request(route, body = { action: 'list' }, expected = 200, headers = {}) {
        const action = route + ' ' + (body?.action ?? 'GET');
        const response = await fetch(login.origin + '/orbit/' + route, {
          method: body ? 'POST' : 'GET', redirect: 'manual', body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(10000),
          headers: { origin: login.origin, cookie: login.cookie, 'content-type': 'application/json',
            ['x-orbit-' + route]: '1', ...headers },
        });
        if (Array.isArray(expected)) {
          await response.body?.cancel();
          assert(expected.includes(response.status), action + ' status ' + response.status);
          return;
        }
        assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/,
          action + ' expected JSON, status ' + response.status);
        const data = await response.json();
        if (failure) throw failure;
        assert.equal(response.status, expected, action + ' status ' + response.status + ' ' + (data.error ?? ''));
        assert.match(response.headers.get('cache-control') ?? '', /no-store/);
        if (expected === 200) assert.equal(route === 'profiles' ? data.unavailable : data.historyUnavailable, false);
        return data;
      }
      const post = request.bind(null, 'teams');
      const agents = (body = null, ...args) => request('agents', body, ...args);
      async function profilesAdvertised() {
        const page = await fetch(login.origin, { headers: { cookie: login.cookie },
          redirect: 'manual', signal: AbortSignal.timeout(10000) });
        assert.equal(page.status, 200);
        return (await page.text()).includes('<meta name="orbit-profiles" content="on">');
      }
      const initial = teams ? await post() : await agents();
      const { id: sourceId, status, workspaceId } = JSON.parse(readFileSync(env.ORBIT_OWNER, 'utf8'));
      assert.equal(status, 'idle');
      if (teams) assert.equal(initial.busy, false);
      assert.equal(initial.concurrency, concurrency);
      assert.deepEqual(initial.sources, readOnly ? [] : [sourceId]);
      return { initial, sourceId, workspaceId, agents, post, profilesAdvertised, postCompare: request.bind(null, 'compare'),
        postProfiles: request.bind(null, 'profiles') };
    }

    const result = await run({ ...await boot(), ...repo, cwd, pool, attempts: () => attempts,
      traces: () => {
        const dir=join(env.DSH_HOME,'pro','reports');
        return readdirSync(dir).filter(name=>name.endsWith('.jsonl')).map(name=>
          readFileSync(join(dir,name),'utf8').trim().split('\n').map(line=>JSON.parse(line)));
      },
      events: () => readFileSync(env.ORBIT_EVENTS, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
      async restart() { await stop(); return boot(); },
    });
    await stop();
    if (failure) throw failure;
    assert.equal(stderrBytes, 0);
    repo.unchanged();
    return result;
  } finally {
    await stop();
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function withTeamWeb(files, run, { profiles = false } = {}) {
  let wire;
  function respond(body, res, index) {
    assert.equal(body.model, 'deepseek-flash');
    assert(wire, 'unexpected model request outside a team');
    wire.respond(body, res, index);
  }
  return withAgentWeb(files, { respond, profiles }, web => {
    function team({ initial, sourceId, post }) {
      wire = undefined;
      async function until(id, ready) {
        const deadline = Date.now() + 30000;
        let team;
        do {
          const snapshot = await post();
          team = snapshot.teams.find(row => row.id === id);
          assert(team, 'missing team');
          if (ready(team, snapshot)) return team;
          if (team.status === 'failed' && !snapshot.busy) break;
          await wait(50);
        } while (Date.now() < deadline);
        const details = team.tasks.map(t => [t.id, t.status, t.code, t.requests, t.evidence?.status].join('/'));
        assert.fail('unexpected team state ' + team.status + ' ' + (team.code ?? '') + ' ' + details.join(' '));
      }
      async function start(plan, steps, repairBrief, bindings) {
        const tasks=repairBrief ? [...plan.tasks,{id:'repair',brief:repairBrief}] : plan.tasks;
        wire = script({tasks}, steps);
        await post({ action: 'start', plan, ...(bindings && { profiles: bindings }) });
        const team = await until(plan.id, row =>
          wire.held.size === plan.concurrency && row.requests === plan.concurrency);
        return { team, ...wire };
      }
      return { initial, sourceId, post, until, start };
    }
    return run({ ...web, ...team(web), async restart() { return team(await web.restart()); } });
  });
}
