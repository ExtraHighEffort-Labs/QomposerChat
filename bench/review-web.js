import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { environment, scratch, sse } from '../bench/harness.js';
import { harness, project, runtime, runtimeName, version } from '../scripts/harness.js';

// The fixture only supplies an ordinary web conversation. All inspection,
// confirmation, restore and configuration go through the owner's HTTP route.
const observer = `
  import { writeFileSync } from 'node:fs';
  import { homedir } from 'node:os';
  import { dirname, join } from 'node:path';
  export const name = 'orbit-review-test';
  export const inject = ['agents', 'agentPresets', 'workspaceRegistry', 'webServer', 'sessions',
    'tools', 'sandboxPolicy', 'approval', 'workingDirectory', 'permissionPresets'];
  export function apply(ctx) {
    ctx.tools.guard(exec => {
      if (exec.name !== 'pwsh' && exec.name !== 'bash') return;
      writeFileSync(process.env.ORBIT_SHELL, exec.name);
      return 'No shell commands in this fixture.';
    });
    let started = false;
    ctx.on('webserver/request', async (req, res, next) => {
      if (!started) {
        started = true;
        const cwd = process.cwd();
        if (homedir() !== dirname(cwd) || process.env.DSH_HOME !== join(homedir(), 'home') ||
            process.env.DSH_PRO_VERIFY_RULES !== undefined) throw Error('Unexpected fixture profile');
        const resumeSessionId = process.env.ORBIT_RESUME;
        const workspace = resumeSessionId ? undefined : await ctx.workspaceRegistry.create(cwd);
        const options = {
          agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' },
          setup: async scope => { await ctx.agentPresets.mount(scope, 'standard') },
        };
        const { agent } = resumeSessionId ? await ctx.agents.resume({...options,resumeSessionId}) :
          await ctx.agents.create({...options,meta:{cwd,agentPreset:'standard'}});
        if (workspace) await workspace.attachSession(agent.id);
        const { session } = agent;
        const policy = ctx.sandboxPolicy.resolve({ session });
        if (ctx.workingDirectory.host(session) || ctx.workingDirectory.get(session) !== cwd ||
            policy.workspaceRoot !== cwd || policy.mode !== 'workspace-write' ||
            ctx.permissionPresets.current(session) !== 'workspace-write' ||
            ctx.approval.overrideOf(session) !== 'ask') throw Error('Unexpected fixture permissions');
        const turns = [];
        ctx.on('session/event', (owner, event) => {
          if (owner === session && event.type === 'turn/end') turns.push(event.data.reason.kind);
        });
        if (process.env.ORBIT_EDIT === '1') {
          const { createUserMessage } = await import(process.env.ORBIT_LLM);
          if (process.env.ORBIT_QUEUE_CHAT === '1') {
            ctx.on('session/event', (owner, event) => {
              if (owner === session && turns.length === 1 && event.type === 'user/message' &&
                  event.data.source.orbitReviewFix) queueMicrotask(() => agent.followup(createUserMessage({
                content: [{ type: 'text', text: 'Ordinary next chat.' }], source: { kind: 'user' },
              })));
            });
          }
          ctx.on('agent/status', ({ agent: current, status }) => {
            if (agent === current && status === 'idle') writeFileSync(process.env.ORBIT_OWNER,
              JSON.stringify({ sessionId: agent.id, turns, status }));
          });
          agent.followup(createUserMessage({
            content: [{ type: 'text', text: 'Update both fixture values.' }], source: { kind: 'user' },
          }));
          await agent.whenIdle();
          await ctx.sessions.flush(session);
          // Large rooms start with real, persisted chats so the browser can
          // exercise the next floors within the same private-desktop deadline.
          for (let i = 0; i < Number(process.env.ORBIT_SEED_CHATS); i++) {
            const { agent: next } = await ctx.agents.create({...options,meta:{cwd,agentPreset:'standard'}});
            await workspace.attachSession(next.id);
            next.followup(createUserMessage({
              content: [{ type: 'text', text: 'Check module ' + (i + 2) }], source: { kind: 'user' },
            }));
            await next.whenIdle();
            await ctx.sessions.flush(next.session);
          }
        }
        writeFileSync(process.env.ORBIT_OWNER, JSON.stringify({
          sessionId: agent.id, turns, status: agent.status,
        }));
      }
      return next();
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

function review({ origin, cookie }) {
  const request = (body, headers) => fetch(origin + '/orbit/review', {
    method: 'POST', body: JSON.stringify(body), redirect: 'manual',
    signal: AbortSignal.timeout(body.action==='demoCapture'?45000:10000),
    headers: { origin, cookie, 'content-type': 'application/json', 'x-orbit-review': '1', ...headers },
  });
  async function post(body) {
    const response = await request(body);
    assert.equal(response.status, 200, body.action + ' status ' + response.status);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
    return response.json();
  }
  async function rejected(body, headers) {
    const response = await request(body, headers);
    await response.body?.cancel();
    assert(response.status >= 400 && response.status < 500, body.action + ' status ' + response.status);
  }
  return { post, rejected, request };
}

export const file = 'src/values.js';
export const gap = Array.from({ length: 10 }, (_, i) => '// unchanged line ' + i);
export const values = (left, right) => ['const left = ' + left + ';', ...gap, 'const right = ' + right + ';', ''].join('\n');
export const edit = (old_string, new_string) => [['edit', { file_path: file, old_string, new_string }]];
export const steps = [
  [['read', { file_path: file }]],
  edit('const left = 1;', 'const left = 2;'),
  edit('const right = 3;', 'const right = 4;'),
  [],
];
export const different = value => (value[0] === '0' ? '1' : '0') + value.slice(1);

export async function withReviewWeb({ extraSteps = [], beforeReply, queueChat = false, demo, checkClient, browse = false, seedChats = 0 }, run) {
  const script = [...steps, ...extraSteps];
  assert(Number.isInteger(seedChats) && seedChats >= 0 && seedChats <= extraSteps.length);
  assert.equal(runtimeName, 'offline-' + version, 'requires DSH_PRO_OFFLINE=1');
  const dir = realpathSync.native(scratch()), cwd = join(dir, 'workspace');
  const parentHome = [homedir(), process.env.DSH_HOME];
  const requests = [];
  const server = createServer(async (req, res) => {
    const index = requests.push(null) - 1;
    if (index >= script.length || req.method !== 'POST' || req.url !== '/v1/messages' ||
        req.headers['x-api-key'] !== 'offline-dsh-credential' || req.headers.authorization ||
        req.headers['x-dsh-auth-token']) return res.writeHead(403).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests[index] = JSON.parse(Buffer.concat(chunks));
      await beforeReply?.(index);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sse(script[index], index));
    } catch {
      res.writeHead(400).end();
    }
  });
  let child, closed, stderrBytes = 0;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const env = {
      ...environment(dir, origin),
      // Exercise the headless, in-browser directory provider on loopback.
      ...(browse && { SSH_TTY: 'synthetic-remote-display' }),
      DSH_PRO_OFFLINE: '1', DSH_PERMISSION_MODE: 'workspace-write',
      DSH_PRO_CHECKPOINTS: 'on', DSH_PRO_REVIEW: 'on', DSH_PRO_VERIFY: 'on', DSH_PRO_TEST_SETUP: 'on',
      ORBIT_LLM: pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-llm')).href,
      DSH_PRO_REVIEW_FIX: extraSteps.length ? 'on' : 'off', ORBIT_QUEUE_CHAT: queueChat ? '1' : '0',
      ORBIT_SEED_CHATS: String(seedChats),
      ...(demo && {DSH_PRO_DEMO:'on',DSH_PRO_TRACE:'1',DSH_PRO_DEMO_BROWSER:demo.executablePath,
        DSH_PRO_DEMO_PYTHON:demo.python}),
      ORBIT_SHELL: join(dir, 'unexpected-shell'),
    };
    assert.equal(env.DSH_PRO_VERIFY_RULES, undefined);
    assert.equal(env.DSH_HOME, join(dir, 'home'));
    assert(!parentHome.includes(env.DSH_HOME) && !parentHome.includes(dir));
    // Stand in for a preexisting user profile without reading the live one.
    const fallback = join(dir, '.dsh');
    mkdirSync(fallback, { mode: 0o700 });
    mkdirSync(env.DSH_HOME, { mode: 0o700 });
    mkdirSync(join(cwd, 'src'), { recursive: true });
    const path = join(cwd, file), read = () => readFileSync(path, 'utf8');
    writeFileSync(path, values(1, 3));
    const fixture = join(dir, 'observer.mjs');
    writeFileSync(fixture, observer);
    writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
      { id: 'llm-deepseek', config: { baseURL: origin } },
      { id: 'llm-deepseek-account', disabled: true },
      { id: 'llm-retry', disabled: true },
      { id: 'session-title-llm', disabled: true },
      { insert: [{ id: 'orbit-review-test', name: fixture.replaceAll('\\', '/') }] },
    ]));

    async function boot(runEdit,resumeSessionId) {
      const owner = join(dir, runEdit ? 'owner.json' : 'reopened.json');
      child = spawn(process.execPath, [join(project, 'scripts/qomposerchat.js'), 'web',
        '--host', '127.0.0.1', '--port', '0', '--no-open'], {
        cwd, env: { ...env, ORBIT_OWNER: owner, ORBIT_EDIT: runEdit ? '1' : '0', ORBIT_RESUME:resumeSessionId },
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stderr.on('data', chunk => { stderrBytes += chunk.length });
      closed = new Promise(resolve => child.once('close', resolve));
      await once(child, 'spawn');
      const login = await signIn(child);
      const api = review(login);
      const { sources } = await api.post({ action: 'projects' });
      const { sessionId, status, turns } = JSON.parse(readFileSync(owner, 'utf8'));
      assert.equal(status, 'idle');
      assert.deepEqual(turns, runEdit ? ['completed'] : []);
      assert(sources.some(source => source.sessionId === sessionId && source.root === cwd));
      if (checkClient) await checkClient({ ...login, fixtureHome: dir });
      return { ...api, sessionId };
    }

    const owner = await boot(true);
    await run({ ...owner, env, cwd, read, requests, boot, stop, async waitForTurns(n) {
      const until = Date.now() + 15000;
      while (Date.now() < until) {
        let state;
        try { state = JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8')); } catch {}
        if (state?.status === 'idle' && state.turns.length >= n) return state.turns;
        await wait(20);
      }
      assert.fail('Timed out waiting for native turn ' + n + ', requests ' + requests.length);
    } });
    await stop();
    assert(!existsSync(env.ORBIT_SHELL), 'unexpected shell command');
    assert.equal(stderrBytes, 0);
    assert.deepEqual(readdirSync(fallback), []);
    assert.deepEqual([homedir(), process.env.DSH_HOME], parentHome);
  } finally {
    await stop();
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
