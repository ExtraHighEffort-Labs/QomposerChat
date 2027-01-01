import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { environment, scratch, sse } from './harness.js';
import { harness, project, runtime, runtimeName, version } from '../scripts/harness.js';

// Supplies two ordinary projects and private user turns. Group messages, named
// agents and deletion always go through the owner's HTTP routes instead.
const observer = `
  import { writeFileSync } from 'node:fs';
  import { homedir } from 'node:os';
  import { dirname, join } from 'node:path';
  export const name = 'orbit-group-test';
  export const inject = ['agents', 'agentPresets', 'workspaceRegistry', 'webServer', 'sessions',
    'sessionController', 'sessionPersistence', 'sessionTitle', 'tools','llm'];
  export async function apply(ctx) {
    if (process.env.ORBIT_PI_FIXTURE === '1') {
      // Mirror the local Pi snapshot. No transport is available for this route.
      const { LlmAdapter } = await import(process.env.ORBIT_LLM);
      class LocalProfile extends LlmAdapter {
        config={profiles:{'opencode-go':{}}};
        current() {
          return {profiles:new Set(['opencode-go']),models:{getModels:()=>[{id:'deepseek-v4.1-flash-1214'}]}};
        }
        modelInfo() { return {name:'DeepSeek V4.1 Flash 1214',reasoning:{efforts:[{id:'high'}]}}; }
        async listModels() { throw Error('Remote catalog unavailable'); }
        async *stream() { throw Error('No transport'); }
      }
      ctx.llm.registerAdapter(['opencode-go'],new LocalProfile());
    }
    if (process.env.ORBIT_CATALOG === '1') {
      // An offline, display-only catalog to exercise routing labels and lab marks.
      const { LlmAdapter } = await import(process.env.ORBIT_LLM);
      class PreviewCatalog extends LlmAdapter {
        async listModels(provider) {
          return ['glm-5.3-flash','DeepSeek V4.1 Flash 1214','DeepSeek V4 Pro','glm-5.3'].map(id=>({
            provider,id,name:id,inputModalities:['text']
          }));
        }
        async *stream() { throw Error('Display-only catalog'); }
      }
      ctx.llm.registerAdapter(['local-preview'],new PreviewCatalog());
    }
    ctx.tools.guard(exec => exec.name === 'pwsh' || exec.name === 'bash' ? 'No shell commands in this fixture.' : undefined);
    const registry = ctx.workspaceRegistry;
    async function ask(agent, text) {
      const { createUserMessage } = await import(process.env.ORBIT_LLM);
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', rpcId:crypto.randomUUID() } }));
      await agent.whenIdle();
      await ctx.sessions.flush(agent.session);
    }
    async function create(cwd, preset = 'standard') {
      const workspace = await registry.create(cwd);
      const { agent } = await ctx.agents.create({
        agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' },
        meta: { cwd, agentPreset: preset },
        setup: async scope => { await ctx.agentPresets.mount(scope, preset) },
      });
      await workspace.attachSession(agent.id);
      return { agent, workspaceId: workspace.id, sessionId: agent.id };
    }
    const actions = {
      async helpers({sessionId,labels}) {
        const {agent:parent}=await ctx.sessionController.resolveAgent(sessionId);
        const ids=[];
        for (const label of labels) {
          const child=await ctx.get('subagents').startActivation({parent,provider:'spawn',label,
            prompt:[{type:'text',text:'Inspect '+label}],delivery:'caller',signal:AbortSignal.timeout(9000)});
          try { await child.result; ids.push(child.childId); }
          finally { await child.dispose(); }
        }
        return ids;
      },
      async access({sessionId, preset, plan}) {
        const { agent }=await ctx.sessionController.resolveAgent(sessionId);
        const permissions=ctx.get('permissionPresets');
        if (preset) permissions.set(agent.session,preset);
        if (plan!==undefined) agent.session.append('plan/mode',{active:plan});
        return {preset:permissions.current(agent.session),model:agent.model.current(),
          defaultModel:ctx.get('agentDefaultModel').currentSelection(),
          plan:ctx.get('sessionProjections').getProjections(agent.session,['plan']).values.plan};
      },
      async state() {
        return { archived: [...registry.archivedSessionIds],
          workspaces: Object.fromEntries(registry.list().map(item => [item.id, [...item.sessionIds]])),
          agents: Object.fromEntries(ctx.agents.list().map(agent => [agent.id, agent.status])) };
      },
      async stored({ sessionId }) { return await ctx.sessionPersistence.stat(sessionId) !== undefined; },
      async flush() { for (const session of ctx.sessions.list()) await ctx.sessions.flush(session); return true; },
      async archive({ sessionId }) { await registry.archiveSession(sessionId); return true; },
      async unarchive({ sessionId }) { await registry.unarchiveSession(sessionId); return true; },
      async open({ sessionId }) {
        const { agent } = await ctx.sessionController.resolveAgent(sessionId);
        return ctx.agentPresets.presetForSession(agent.session);
      },
      async ask({ sessionId, text }) {
        const found = await ctx.sessionController.resolveAgent(sessionId);
        if (found.error) throw found.error;
        await ask(found.agent, text);
        return true;
      },
    };
    let started = false;
    ctx.on('webserver/request', async (req, res, next) => {
      if (!started) {
        started = true;
        const cwd = process.cwd();
        if (homedir() !== dirname(cwd) || process.env.DSH_HOME !== join(homedir(), 'home')) throw Error('Unexpected fixture profile');
        if (process.env.ORBIT_FRESH === '1') {
          const creator = process.env.ORBIT_EXISTING === 'cordis';
          const { agent, ...main } = await create(cwd, creator ? 'cordis' : 'standard');
          await ask(agent, 'Start the synthetic project chat.');
          const previous = {};
          if (process.env.ORBIT_EXISTING) {
            // These chats predate groups. Create them through the same command
            // as New Session, with no group record and no preassigned handles.
            ctx.sessionTitle.rename(agent.session, 'Backend API');
            for (const [key, title] of [['used','Frontend polish'],['named','Release checklist'],
              ['blank',null],['hidden','Archived desk']]) {
              if (creator && key === 'named') continue;
              const { sessionId } = await ctx.sessionController.create({
                workspaceId:main.workspaceId, ...(creator && {agentPreset:'cordis'}),
              });
              const { agent: chat } = await ctx.sessionController.resolveAgent(sessionId);
              if (key === 'used') await ask(chat, 'Private fixture prompt.');
              if (title) ctx.sessionTitle.rename(chat.session, title);
              if (key === 'hidden') await registry.archiveSession(sessionId);
              previous[key] = sessionId;
            }
            // The fixture stops its child immediately. Include title events
            // in the same durable projection cut as a normal host shutdown.
            for (const session of ctx.sessions.list()) await ctx.get('sessionProjectionCache').write(session);
          }
          const { agent: other, ...outside } = await create(join(homedir(), 'other'));
          await ctx.sessions.flush(other.session);
          writeFileSync(process.env.ORBIT_OWNER, JSON.stringify({ main, outside, previous }));
        }
      }
      if (req.url !== '/__fixture') return next();
      if (req.headers['x-fixture'] !== process.env.ORBIT_CONTROL) return res.writeHead(403).end();
      let status = 200, value;
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { action, ...input } = JSON.parse(Buffer.concat(chunks));
        value = await actions[action](input);
      } catch (error) { status = 500; value = { error: String(error?.message ?? error) }; }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    }, { prepend: true });
  }`;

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
  assert.fail('No loopback login URL, exit ' + child.exitCode);
}

function client({ origin, cookie }) {
  const headers = { origin, cookie, 'content-type': 'application/json' };
  const routes = { group: 'x-orbit-group', 'session-removal': 'x-orbit-session' };
  const request = (route, body, extra, method = 'POST') => fetch(origin + '/orbit/' + route, {
    method, body: method === 'GET' ? undefined : JSON.stringify(body), redirect: 'manual',
    signal: AbortSignal.timeout(15000), headers: { ...headers, [routes[route]]: '1', ...extra },
  });
  async function accepted(route, body) {
    const response = await request(route, body), label = route + ' ' + body.action + ' status ' + response.status;
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/, label);
    const data = await response.json();
    assert.equal(response.status, 200, label + ' ' + (data.error ?? ''));
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return data;
  }
  async function rejected(route, body, extra, method) {
    const response = await request(route, body, extra, method);
    const text = await response.text();
    assert(response.status >= 400 && response.status < 500, route + ' ' + body?.action + ' status ' + response.status);
    try { return JSON.parse(text).error; } catch {}
  }
  return { accepted, rejected };
}

// One reply per scripted request. Turns run one at a time, so order is exact.
const reply = ({ calls = [], text = 'Done.' }, body, index) =>
  sse(typeof calls === 'function' ? calls(body) : calls, index)
    .replace('"text":"Done."', () => '"text":' + JSON.stringify(text));

export function tree(dir) {
  return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [path.slice(dir.length + 1).replaceAll('\\', '/'), entry.isFile() ? readFileSync(path, 'utf8') : null];
  }).sort(([a], [b]) => a < b ? -1 : 1));
}

// checkClient runs after login on every boot. Without a script its model turns
// receive a fixed synthetic reply, up to a small cap. Strict runs leave it out.
export async function withGroupWeb({ checkClient, autoReply = !!checkClient, deadlineMs = 150000, localProfile=false, editorial=false,
  remote = false, existing = false, pluginTabs = false } = {}, run) {
  assert.equal(runtimeName, 'offline-' + version, 'requires DSH_PRO_OFFLINE=1');
  const dir = realpathSync.native(scratch()), cwd = join(dir, 'workspace'), other = join(dir, 'other');
  const parentHome = [homedir(), process.env.DSH_HOME];
  const requests = [], script = [{ expect: ['Start the synthetic project chat.'], text: 'Ready.' }];
  if (existing) script.push({ expect: ['Private fixture prompt.'], text: 'Private fixture reply.' });
  let child, closed, failure, stderr = '', automatic = 0, replied = 0;
  const server = createServer(async (req, res) => {
    try {
      assert(req.method === 'POST' && req.url === '/v1/messages' && !req.headers.authorization &&
        !req.headers['x-dsh-auth-token'] && req.headers['x-api-key'] === 'offline-dsh-credential',
        'expected a synthetic Messages request');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const index = requests.push(body) - 1;
      let step = script.shift();
      if (!step) {
        assert(autoReply && automatic++ < 20, 'unexpected model request ' + index);
        step = { text: 'Synthetic reply.' };
      }
      const wire = JSON.stringify(body);
      for (const text of step.expect ?? []) assert(wire.includes(text), 'request ' + index + ' is missing ' + text);
      if (step.model) assert.equal(body.model, step.model, 'request ' + index + ' model');
      const data = reply(step, body, index);
      await step.hold;
      if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(data);
      replied++;
    } catch (error) {
      failure ??= error;
      if (!res.headersSent) res.writeHead(403).end();
    }
  });
  async function stop() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.race([closed, wait(10000, undefined, { ref: false })]);
  }
  const watchdog = setTimeout(() => {
    failure ??= Error('Group fixture exceeded ' + deadlineMs + ' ms');
    child?.kill('SIGKILL');
    server.closeAllConnections();
  }, deadlineMs);
  async function until(label, check) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      assert(child.exitCode === null && child.signalCode === null, 'web server exited while waiting for ' + label);
      const value = await check();
      if (value) return value;
      await wait(50);
    }
    assert.fail('Timed out waiting for ' + label + ', requests ' + requests.length + ', scripted left ' + script.length);
  }
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const env = {
      ...environment(dir, origin), DSH_PRO_OFFLINE: '1', DSH_PERMISSION_MODE: 'workspace-write', DSH_PRO_AGENTS: 'on',
      ...(editorial && {
        DSH_PRO_COMPARE:'on', DSH_PRO_TEAMS:'on', DSH_PRO_PROFILES:'on', DSH_PRO_PERFORMANCE:'on',
        DSH_PRO_VERIFY:'on', DSH_PRO_TEST_SETUP:'on', DSH_PRO_CHECKPOINTS:'on', DSH_PRO_REVIEW:'on', DSH_PRO_DEMO:'on',
      }),
      // Remote clients use the in-browser folder picker, never an OS dialog.
      ...(remote && { DSH_PRO_REMOTE: 'on', SSH_TTY: 'synthetic-remote-display' }),
      ORBIT_LLM: pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-llm')).href, ORBIT_PI_FIXTURE:localProfile?'1':'0',
      ORBIT_OWNER: join(dir, 'owner.json'), ORBIT_CONTROL: randomUUID(), ORBIT_CATALOG:checkClient?'1':'0',
    };
    assert(env.DSH_HOME === join(dir, 'home') && !parentHome.includes(env.DSH_HOME) && !parentHome.includes(dir));
    mkdirSync(env.DSH_HOME, { mode: 0o700 });
    for (const folder of [cwd, other]) {
      mkdirSync(join(folder, 'src'), { recursive: true });
      writeFileSync(join(folder, 'notes.txt'), 'synthetic notes\n');
      writeFileSync(join(folder, 'src/index.js'), 'export const ready = true;\n');
    }
    const plugin = join(dir, 'observer.mjs');
    writeFileSync(plugin, observer);
    writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
      { id: 'llm-deepseek', config: { baseURL: origin } },
      { id: 'llm-deepseek-account', disabled: true },
      { id: 'llm-retry', disabled: true },
      { id: 'session-title-llm', disabled: true },
      // Exercise the native Installed / Discover header without any index sources.
      ...(pluginTabs ? [{insert:[
        {id:'plugin-market',name:'@deepseek-ai/dsh-plugin-market',config:{indexes:[]}},
        {id:'ui-plugin-market',name:'@deepseek-ai/dsh-client-ui-plugin-market'},
      ]}] : []),
      { insert: [{ id: 'orbit-group-test', name: plugin.replaceAll('\\', '/') }] },
    ]));

    async function boot(fresh) {
      const seed = fresh && existing;
      child = spawn(process.execPath, [join(project, 'scripts/qomposerchat.js'), 'web',
        '--host', '127.0.0.1', '--port', '0', '--no-open'], {
        cwd, env: { ...env, ORBIT_FRESH: fresh ? '1' : '0', ORBIT_EXISTING: seed ? (existing === 'cordis' ? 'cordis' : 'standard') : '',
          DSH_PRO_AGENTS: seed ? 'off' : 'on' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000) });
      closed = new Promise(resolve => child.once('close', resolve));
      await once(child, 'spawn');
      const login = await signIn(child);
      if (failure) throw failure;
      const { main, outside, previous } = JSON.parse(readFileSync(env.ORBIT_OWNER, 'utf8'));
      const { workspaceId, sessionId } = main;
      const { accepted, rejected } = client(login);
      const post = body => accepted('group', { workspaceId, ...body });
      async function native(action, input = {}) {
        const response = await fetch(login.origin + '/__fixture', {
          method: 'POST', body: JSON.stringify({ action, ...input }), signal: AbortSignal.timeout(30000),
          headers: { 'x-fixture': env.ORBIT_CONTROL },
        });
        const value = await response.json();
        if (failure) throw failure;
        assert.equal(response.status, 200, 'fixture ' + action + ' ' + value?.error);
        return value;
      }
      // Finished means every scripted reply was sent, every live agent is idle
      // and the group service has no delivery left.
      const settled = () => until('idle group', async () => {
        if (script.length || replied !== requests.length) return;
        const { agents } = await native('state');
        if (Object.values(agents).some(status => status !== 'idle')) return;
        const snapshot = await post({ action: 'snapshot' });
        const { busy } = snapshot;
        return (Array.isArray(busy) ? !busy.length : !busy) && snapshot;
      });
      if (seed) {
        await native('flush');
        await stop();
        return boot(false);
      }
      if (existing === 'cordis') {
        // Match a restored workspace with one cold chat, one open chat and an unused composer.
        for (const id of [previous.used, previous.blank])
          assert.equal(await native('open', { sessionId: id }), 'cordis');
      }
      if (checkClient) await checkClient({ ...login, fixtureHome: dir, workspaceId, sessionId, previous, post, native, settled,
        expect: (...steps) => script.push(...steps) });
      return { workspaceId, sessionId, outside, previous, post, rejected, native, settled,
        remove: body => accepted('session-removal', { action: 'delete', workspaceId, ...body }) };
    }

    const first = await boot(true);
    const result = await run?.({ ...first, env, cwd, other, requests, until,
      expect: (...steps) => { script.push(...steps) },
      async restart() {
        await first.native('flush');
        await stop();
        return boot(false);
      },
    });
    await stop();
    if (failure) throw failure;
    assert.equal(script.length, 0, 'unused scripted replies');
    assert.equal(stderr, '');
    assert.deepEqual([homedir(), process.env.DSH_HOME], parentHome);
    return result;
  } catch (error) {
    // A rejected scripted request explains later timeouts and closed sockets.
    throw failure ?? error;
  } finally {
    clearTimeout(watchdog);
    await stop();
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

// A direct invocation verifies a real owner route and conversation instead of
// only loading the fixture module. Use the same isolated host as browser QA.
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  await withGroupWeb({},async({sessionId,post,settled,expect,requests})=>{
    const start=await post({action:'snapshot'});
    assert.equal(start.leadSessionId,sessionId);
    expect({calls:[['group_chat_post',{message:'I’ll ask for a review.'}]]},
      {calls:[['create_group_agent',{handle:'Reviewer',role:'Code reviewer'}]]},
      {calls:[['ping_agent',{agent:'Reviewer',message:'Check the plan.'}]]},
      {text:'Reviewed.'},{text:'Reviewed.'});
    await post({action:'post',text:'Create a reviewer and check the plan.'});
    const result=await settled();
    assert.equal(result.members.length,2);
    assert.equal(result.messages[1].replyTo,result.messages[0].seq);
    assert.equal(result.messages[3].kind,'handoff');
    assert.equal(new Set(result.messages.slice(-2).map(m=>m.sessionId)).size,2);
    assert.equal(requests.length,6);
    console.log('Group host passed · lead reply, agent creation, handoff, two replies on loopback');
  });
}
