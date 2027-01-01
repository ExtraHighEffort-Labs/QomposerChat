import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { environment, scratch, sse } from '../bench/harness.js';
import { editFee, fee, version as feeVersion } from '../bench/verification.js';
import { project, runtimeName, version } from '../scripts/harness.js';

// Supply only the ordinary parent. All worktree and session creation after
// login must go through the same authenticated endpoint the dashboard uses.
const observer = `
  import { writeFileSync } from 'node:fs';
  export const name = 'orbit-delegation-test';
  export const inject = ['agents', 'agentPresets', 'webServer', 'workspaceRegistry'];
  export function apply(ctx) {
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
        writeFileSync(process.env.ORBIT_OWNER, JSON.stringify({ id: agent.id, status: agent.status }));
      }
      return next();
    }, { prepend: true });
  }`;

function repository(cwd, env) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture',
    '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + join(env.HOME, 'no-hooks'), ...args],
  { cwd, env, windowsHide: true, timeout: 10000, encoding: 'utf8' }).trimEnd();
  mkdirSync(cwd, { mode: 0o700 });
  git('init', '-q', '-b', 'main', '--template=');
  mkdirSync(join(cwd, 'src'));
  const file = join(cwd, fee), original = feeVersion(2) + '\n';
  writeFileSync(file, original);
  writeFileSync(join(cwd,'unrelated.txt'),'Independent fixture\n');
  writeFileSync(join(cwd,'src','tokens.ts'),original);
  git('add', '--', fee,'unrelated.txt','src/tokens.ts');
  git('commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD');
  return () => {
    assert.equal(git('branch', '--show-current'), 'main');
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.equal(git('status', '--porcelain', '--untracked-files=all'), '');
    assert.equal(readFileSync(file, 'utf8'), original);
  };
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
      const login = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
      assert([302, 303].includes(login.status), 'login status ' + login.status);
      const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
      assert(cookie, 'no disposable session cookie');
      await login.body?.cancel();
      return { origin: new URL(link).origin, cookie };
    }
    await wait(50);
  }
  assert.fail('No disposable loopback login URL, exit ' + child.exitCode);
}

function dashboard({ origin, cookie }) {
  const request = (body, headers = {}) => fetch(origin + '/orbit/agents', {
    redirect: 'manual', signal: AbortSignal.timeout(10000),
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers: body ? { cookie, origin, 'content-type': 'application/json', 'x-orbit-agents': '1', ...headers }
      : { cookie, ...headers },
  });
  async function rejected(body, headers, expected = [400, 409]) {
    const response = await request(body, headers);
    await response.body?.cancel();
    assert(expected.includes(response.status), 'expected rejection, got ' + response.status);
  }
  async function snapshot(body) {
    const response = await request(body);
    assert(response.ok, 'agents endpoint status ' + response.status);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
    const data = await response.json();
    assert.equal(data.concurrency, 2);
    return data;
  }
  async function terminal(id) {
    const deadline = Date.now() + 30000;
    let run;
    do {
      const { runs } = await snapshot();
      run = runs.find(item => item.id === id);
      assert(run, 'missing delegated run');
      if (!['queued', 'preparing', 'running', 'reviewing'].includes(run.status)) return run;
      await wait(75);
    } while (Date.now() < deadline);
    assert.fail('run still ' + run.status + ' after ' + run.requests + ' requests');
  }
  return { rejected, snapshot, terminal };
}

test('authenticated delegation isolates edits, reviews actual files and shares one request limit',
  { timeout: 120000 }, async () => {
    assert.equal(runtimeName, 'offline-' + version, 'requires DSH_PRO_OFFLINE=1');
    const dir = realpathSync.native(scratch()), cwd = join(dir, 'workspace'), pool = join(dir, 'pool');
    const read = [['read', { file_path: fee }]];
    const steps = [read, [editFee(2, 3)], [], read, []];
    const limit = 4;
    const replies = [...steps, ...steps.slice(0, limit)];
    const requests = [];
    const pending = Promise.withResolvers();
    let held = false, oversized = false;
    let child, closed;
    const server = createServer(async (req, res) => {
      const index = requests.push(null) - 1;
      if (req.method !== 'POST' || req.url !== '/v1/messages' || req.headers.authorization ||
          req.headers['x-dsh-auth-token'] || req.headers['x-api-key'] !== 'offline-dsh-credential' ||
          index >= replies.length) return res.writeHead(403).end();
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        requests[index] = JSON.parse(Buffer.concat(chunks));
        if (held) {
          held = false;
          pending.resolve();
          return;
        }
        if (oversized) {
          oversized = false;
          writeFileSync(join(pool,'orbit-'+'e'.repeat(32),'large.bin'),Buffer.alloc((8<<20)+1));
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sse(replies[index], index));
      } catch {
        res.writeHead(400).end();
      }
    });
    try {
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      const env = {
        ...environment(dir, origin), DSH_PRO_OFFLINE: '1', DSH_PERMISSION_MODE: 'workspace-write',
        DSH_PRO_AGENTS: 'on', DSH_PRO_AGENT_POOL: pool, DSH_PRO_AGENT_CONCURRENCY: '2',
        ORBIT_OWNER: join(dir, 'owner.json'), GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: join(dir, 'no-global'), GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1',
      };
      // Worktree allocation and review resolve the Git for Windows binary here.
      if (process.platform === 'win32') env.ProgramFiles = process.env.ProgramFiles;
      const unchanged = repository(cwd, env);
      unchanged();
      mkdirSync(pool, { mode: 0o700 });
      mkdirSync(env.DSH_HOME);
      const fixture = join(dir, 'observer.mjs');
      writeFileSync(fixture, observer);
      writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
        { id: 'llm-deepseek', config: { baseURL: origin } },
        { id: 'llm-deepseek-account', disabled: true },
        { id: 'llm-retry', disabled: true },
        { id: 'session-title-llm', disabled: true },
        { insert: [{ id: 'orbit-delegation-test', name: fixture.replaceAll('\\', '/') }] },
      ]));
      let stderrBytes = 0;
      async function boot() {
        child = spawn(process.execPath, [join(project, 'scripts/qomposerchat.js'), 'web',
          '--host', '127.0.0.1', '--port', '0', '--no-open'],
        { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stderr.on('data',chunk=>{ stderrBytes += chunk.length; });
        closed = new Promise(resolve => child.once('close', resolve));
        await once(child, 'spawn');
        return dashboard(await signIn(child));
      }
      const { snapshot, rejected, terminal } = await boot();
      const initial = await snapshot();
      const { id: sourceId, status } = JSON.parse(readFileSync(env.ORBIT_OWNER, 'utf8'));
      assert.equal(status, 'idle');
      const job = { action: 'start', id: 'a'.repeat(32), sourceId, task: 'Update the synthetic fee.',
        review: true, requestLimit: 12, minutes: 5 };
      assert.deepEqual(initial.sources, [sourceId]);
      assert.deepEqual(initial.runs, []);
      await rejected(undefined, { cookie: '' }, [401, 403]);
      await rejected(job, { cookie: '' }, [401, 403]);
      await rejected(job, { origin: 'http://example.invalid' }, [403]);
      await rejected(job, { 'x-orbit-agents': '' }, [403]);
      await rejected(job, { 'content-type': 'text/plain' });
      await rejected({ ...job, cwd });
      await rejected({ ...job, sourceId: 'session-missing' });
      await rejected({ ...job, requestLimit: 0 });
      await rejected({ ...job, task: ' ' });
      assert.deepEqual((await snapshot()).runs, []);
      assert.deepEqual(readdirSync(pool), []);
      assert.equal(requests.length, 0);

      for (let attempt = 0; attempt < 2; attempt++) {
        const { runs } = await snapshot(job);
        assert.deepEqual(runs.map(item => item.id), [job.id]);
      }
      const run = await terminal(job.id);
      assert.equal(run.status, 'completed', 'delegation ' + run.status + ' ' + (run.code ?? ''));
      assert.equal(run.workerId, 'session-orbit-' + job.id + '-worker');
      assert.equal(run.reviewerId, 'session-orbit-' + job.id + '-review');
      assert.equal(run.sourceId, sourceId);
      assert(!JSON.stringify(run).includes(job.task), 'private task visible in dashboard');
      assert.equal(run.requestLimit, 12);
      assert.equal(run.requests, steps.length);
      assert.equal(requests.length, run.requests);
      assert(requests.every(body => body?.model === 'deepseek-flash'));
      assert.equal(run.tree, join(pool, 'orbit-' + job.id));
      assert.equal(run.branch, 'orbit/' + job.id);
      assert.equal(run.evidence.edits,1);
      assert.equal(readFileSync(join(run.tree, fee), 'utf8'), feeVersion(3) + '\n');
      assert.deepEqual(run.files, [fee]);
      unchanged();

      assert(requests[1].tools.some(tool => tool.name === 'edit'));
      const blocks = body => body.messages.flatMap(message => message.content);
      for (const body of requests.slice(3)) {
        const added = blocks(body).filter(block => block.type === 'tool_addition').map(block => block.tool);
        const names = [...body.tools, ...added].map(tool => tool.name);
        assert(names.includes('read'));
        for (const name of names) assert(['read', 'glob', 'grep'].includes(name), 'review offered ' + name);
      }
      assert(blocks(requests[3]).some(block => block.text?.includes(fee)), 'missing review file list');
      assert(!blocks(requests[3]).some(block => block.type === 'tool_result'), 'worker history in review');
      const results = blocks(requests[4]).filter(block => block.type === 'tool_result');
      assert.equal(results.length, 1);
      assert(!results[0].is_error && results[0].content.some(block => block.text?.includes(feeVersion(3))),
        'review did not read the edited file');

      // Three worker calls plus one reviewer call exhaust the shared budget.
      const capped = { ...job, id: 'b'.repeat(32), requestLimit: limit };
      await snapshot(capped);
      const blocked = await terminal(capped.id);
      assert.equal(blocked.status, 'blocked');
      assert.equal(blocked.code, 'request_limit');
      assert.equal(blocked.requests, capped.requestLimit);
      assert.equal(requests.length, steps.length + capped.requestLimit);
      assert(requests.every(body => body?.model === 'deepseek-flash'));
      assert(blocks(requests.at(-1)).some(block => block.text?.includes(fee)));

      // A plausible final answer after reading only unrelated content cannot
      // stand in for actually inspecting a changed file.
      replies.push(...steps.slice(0,3),[['read',{file_path:'unrelated.txt'}]],[]);
      const unrelated = { ...job, id:'c'.repeat(32) };
      await snapshot(unrelated);
      const missed = await terminal(unrelated.id);
      assert.equal(missed.code,'review_failed');
      assert.equal(missed.requests,5);

      // An excluded path must never become a zero-change success or be
      // supplied to a reviewer. Only the original worker uses its name.
      const excluded = 'src/tokens.ts';
      replies.push([['read',{file_path:excluded}]],[['edit',{...editFee(2,3)[1],file_path:excluded}]],[]);
      const filtered = {...job,id:'9'.repeat(32)};
      await snapshot(filtered);
      const partial = await terminal(filtered.id);
      assert.equal(partial.code,'review_incomplete');
      assert.equal(partial.requests,3);
      assert.equal(partial.total,undefined);
      assert.equal(partial.reviewerId,undefined);
      assert(!JSON.stringify(partial).includes(excluded));

      // Hold one worker's model call open. Its sibling must be able to run,
      // finish without review and retain its checkout when the first stops.
      replies.push([],[]);
      const heldJob = { ...job, id:'d'.repeat(32) };
      held = true;
      await snapshot(heldJob);
      const waitForCall = AbortSignal.timeout(16000);
      await Promise.race([pending.promise,new Promise((_,reject)=>waitForCall.addEventListener('abort',
        ()=>reject(Error('worker did not reach loopback')),{once:true}))]);
      const sibling = { ...job, id:'e'.repeat(32),review:false };
      oversized = true;
      await snapshot(sibling);
      const finished = await terminal(sibling.id);
      assert.equal(finished.status,'completed');
      assert.equal(finished.total,undefined);
      assert.equal(finished.reviewerId,undefined);
      const {runs} = await snapshot({action:'cancel',id:heldJob.id});
      const stopped = runs.find(r=>r.id===heldJob.id);
      assert.equal(stopped.status,'cancelled');
      assert.equal(stopped.requests,1);
      assert.equal(stopped.reviewerId,undefined);
      assert.notEqual(stopped.tree,finished.tree);
      unchanged();

      const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
      const command = shell === 'pwsh' ? 'Start-Sleep -Milliseconds 1500; Set-Content -Path late.txt -Value late'
        : 'sleep 1.5 && echo late > late.txt';
      replies.push([[shell,{command,timeoutMs:350}]],[]);
      const deadline = {...job,id:'f'.repeat(32),review:false};
      await snapshot(deadline);
      const timed = await terminal(deadline.id);
      assert.equal(timed.status,'completed');
      const output = JSON.stringify(blocks(requests.at(-1)).filter(block=>block.type==='tool_result'));
      assert.match(output,/timed out|timeout/i);
      assert.doesNotMatch(output,/still running|background job/i);
      await wait(1800);
      assert(!existsSync(join(timed.tree,'late.txt')));
      assert.equal(requests.length,replies.length);
      assert.equal((await snapshot()).historyUnavailable,false);

      // Simulate a restart with an unfinished call. The journal is for
      // display only. Neither startup nor an old submission can re-run it.
      replies.push([]);
      const interrupted = { ...job,id:'1'.repeat(32) };
      held = true;
      await snapshot(interrupted);
      const until = Date.now()+10000;
      while (requests.length < replies.length && Date.now()<until) await wait(60);
      assert.equal(requests.length,replies.length);
      await wait(300);
      child.kill();
      await closed;
      const restored = await boot();
      const history = (await restored.snapshot()).runs;
      assert.equal(history.find(r=>r.id===interrupted.id)?.status,'interrupted');
      const prior = history.find(r=>r.id===job.id);
      assert.equal(prior.status,'completed');
      assert.equal(prior.reviewerId,run.reviewerId);
      assert.equal(prior.historical,true);
      assert.equal(prior.tree,undefined);
      assert.equal(prior.files,undefined);
      assert(!JSON.stringify(history).includes(job.task));
      await restored.rejected(job,{},[409]);
      assert.equal(requests.length,replies.length);
      assert.equal(stderrBytes,0);
      unchanged();
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill();
      if (closed) await closed;
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

async function reviewFixture(t, replies) {
  assert.equal(runtimeName, 'offline-' + version, 'requires DSH_PRO_OFFLINE=1');
  const dir = realpathSync.native(scratch()), cwd = join(dir, 'workspace'), pool = join(dir, 'pool');
  const requests = [];
  const server = createServer(async (req, res) => {
    const index = requests.push(null) - 1;
    if (req.method !== 'POST' || req.url !== '/v1/messages' || req.headers.authorization ||
        req.headers['x-dsh-auth-token'] || req.headers['x-api-key'] !== 'offline-dsh-credential' ||
        index >= replies.length) return res.writeHead(403).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests[index] = JSON.parse(Buffer.concat(chunks));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sse(replies[index], index));
    } catch {
      res.writeHead(400).end();
    }
  });
  let child, closed;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (closed) await closed;
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const env = {
    ...environment(dir, origin), DSH_PRO_OFFLINE: '1', DSH_PERMISSION_MODE: 'workspace-write',
    DSH_PRO_AGENTS: 'on', DSH_PRO_AGENT_POOL: pool, DSH_PRO_AGENT_CONCURRENCY: '2',
    DSH_PRO_CHECKPOINTS: 'on', DSH_PRO_REVIEW: 'on', DSH_PRO_REVIEW_FIX: 'on',
    ORBIT_OWNER: join(dir, 'owner.json'), GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(dir, 'no-global'), GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
  };
  if (process.platform === 'win32') env.ProgramFiles = process.env.ProgramFiles;
  const unchanged = repository(cwd, env);
  mkdirSync(pool, { mode: 0o700 });
  mkdirSync(env.DSH_HOME);
  const fixture = join(dir, 'observer.mjs');
  writeFileSync(fixture, observer);
  writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
    { id: 'llm-deepseek', config: { baseURL: origin } },
    { id: 'llm-deepseek-account', disabled: true },
    { id: 'llm-retry', disabled: true },
    { id: 'session-title-llm', disabled: true },
    { insert: [{ id: 'orbit-delegation-test', name: fixture.replaceAll('\\', '/') }] },
  ]));
  child = spawn(process.execPath, [join(project, 'scripts/qomposerchat.js'), 'web',
    '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.resume();
  closed = new Promise(resolve => child.once('close', resolve));
  await once(child, 'spawn');
  const login = await signIn(child);
  const board = dashboard(login);
  const { sources } = await board.snapshot();
  const { id: sourceId } = JSON.parse(readFileSync(env.ORBIT_OWNER, 'utf8'));
  assert.deepEqual(sources, [sourceId]);
  async function review(body, expected = [200]) {
    const response = await fetch(login.origin + '/orbit/review', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { cookie: login.cookie, origin: login.origin, 'content-type': 'application/json',
        'x-orbit-review': '1' },
      body: JSON.stringify(body),
    });
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
    const data=await response.json();
    assert(expected.includes(response.status), body.action + ' status ' + response.status + ' ' + (data.error??''));
    return data;
  }
  return { ...board, sourceId, review, requests, pool, env, unchanged };
}

test('a selected line starts a fresh, independently reviewed fix in the original delegated worktree',
  { timeout: 120000 }, async t => {
    const read = [['read', { file_path: fee }]];
    const pass = (from, to) => [read, [editFee(from, to)], [], read, []];
    const first = pass(2, 3), second = pass(3, 4), restore = pass(4, 2);
    const { sourceId, snapshot, terminal, review, requests, pool, env, unchanged } =
      await reviewFixture(t, [...first, ...second, ...restore]);
    const job = { action: 'start', id: '2'.repeat(32), sourceId, task: 'Update the synthetic fee.',
      review: true, requestLimit: first.length, minutes: 5 };
    const tree = join(pool, 'orbit-' + job.id), branch = 'orbit/' + job.id;
    const git = (...args) => execFileSync('git', args,
      { cwd: tree, env, windowsHide: true, timeout: 10000, encoding: 'utf8' }).trimEnd();
    const blocks = body => body.messages.flatMap(message => message.content);
    function verifyPass(run, wire, value) {
      assert.equal(run.status, 'completed', 'delegation ' + run.status + ' ' + (run.code ?? ''));
      assert.equal(run.workerId, 'session-orbit-' + run.id + '-worker');
      assert.equal(run.reviewerId, 'session-orbit-' + run.id + '-review');
      assert.equal(run.review, true);
      assert.equal(run.requests, wire.length);
      assert.equal(wire.length, 5);
      assert(wire.every(body => body?.model === 'deepseek-flash'));
      assert.equal(run.tree, tree);
      assert.equal(run.branch, branch);
      assert.deepEqual(readdirSync(pool), ['orbit-' + job.id]);
      assert.equal(git('branch', '--show-current'), branch);
      assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'main'));
      assert.equal(git('status', '--porcelain', '--untracked-files=all'), value === 2 ? '' : ' M ' + fee);
      assert.deepEqual(run.files, [fee]);
      assert.equal(run.total, 1);
      assert.equal(readFileSync(join(tree, fee), 'utf8'), feeVersion(value) + '\n');
      unchanged();

      // The reviewer must start without the worker's results and then read the new bytes itself.
      assert(!blocks(wire[3]).some(block => block.type === 'tool_result'));
      assert(blocks(wire[3]).some(block => block.text?.includes(fee)));
      for (const body of wire.slice(3)) {
        const added = blocks(body).filter(block => block.type === 'tool_addition').map(block => block.tool);
        const names = [...body.tools, ...added].map(tool => tool.name);
        assert(names.includes('read') && names.every(name => ['read', 'glob', 'grep'].includes(name)));
      }
      const results = blocks(wire[4]).filter(block => block.type === 'tool_result');
      assert.equal(results.length, 1);
      assert(!results[0].is_error && results[0].content.some(block => block.text?.includes(feeVersion(value))),
        'independent reviewer missed the edited fee');
    }

    await snapshot(job);
    const run = await terminal(job.id);
    verifyPass(run, requests, 3);
    const { sessions } = await review({ action: 'list' });
    const session = sessions.find(item => item.sessionId === run.workerId);
    assert.equal(session?.turns.find(item => item.turn === 1)?.files, 1);
    const target = { sessionId: run.workerId, turn: 1 };
    const diff = await review({ action: 'show', ...target });
    assert.equal(requests.length, first.length, 'inspecting the review made a model request');
    assert.equal(diff.turn, target.turn);
    assert.equal(diff.stale, false);
    assert.equal(diff.canFix, true);
    assert.equal(typeof diff.revision, 'string');
    assert(diff.revision.length);
    assert.deepEqual([diff.added, diff.removed], [1, 1]);
    assert.deepEqual(diff.files.map(file => [file.file, file.kind]), [[fee, 'modified']]);
    const [hunk] = diff.files[0].hunks;
    assert.equal(hunk.header, '@@ -1,1 +1,1 @@');
    assert.deepEqual(hunk.lines, [
      { type: 'remove', old: 1, new: null, text: feeVersion(2) },
      { type: 'add', old: null, new: 1, text: feeVersion(3) },
    ]);
    const text = 'Use four for the synthetic fee (private-note-7402).';
    const lineIndex = hunk.lines.findIndex(line => line.type === 'add');
    const fix = { action: 'fix', ...target, revision: diff.revision, requestLimit: 12, minutes: 5,
      comments: [{ hunkId: hunk.id, lineIndex, text }] };

    // A worker needs at least one request in addition to the reviewer's read and answer.
    await review({ ...fix, requestLimit: 2 }, [400, 409]);
    // A mismatched revision must also leave the real selection available and spend nothing.
    const stale = (diff.revision[0] === '0' ? '1' : '0') + diff.revision.slice(1);
    await review({ ...fix, revision: stale }, [400, 409]);
    assert.deepEqual((await snapshot()).runs.map(item => item.id), [job.id]);
    assert.equal(requests.length, first.length);

    const accepted = await review(fix);
    assert.notEqual(accepted.id, job.id);
    assert(!JSON.stringify(await snapshot()).includes('private-note-7402'), 'feedback in active dashboard');
    const fixed = await terminal(accepted.id);
    verifyPass(fixed, requests.slice(first.length), 4);
    assert.equal(fixed.workerId, accepted.workerId);
    assert.equal(fixed.requestLimit, fix.requestLimit);
    assert.equal(fixed.minutes, fix.minutes);
    const worker = requests[first.length];
    assert(!blocks(worker).some(block => block.type === 'tool_result'));
    const task = worker.messages.filter(message => message.role === 'user').flatMap(message => message.content);
    assert(task.some(block => block.text?.includes(text)), 'selected feedback missing from new worker task');
    assert(task.some(block => block.text?.includes(fee)), 'selected file missing from new worker task');

    // Replaying the superseded selection must neither enqueue a run nor spend any more requests.
    await review(fix, [400, 409]);
    const final = await snapshot();
    assert.deepEqual(final.runs.map(item => item.id).sort(), [job.id, fixed.id].sort());
    assert(!JSON.stringify(final).includes('private-note-7402'), 'feedback in completed dashboard');
    assert.equal(requests.length, first.length + second.length);

    // Restoring the original bytes is still a fix that needs its own read,
    // even though the cumulative worktree diff is now empty.
    const latest = { sessionId: fixed.workerId, turn: 1 };
    const changed = await review({ action: 'show', ...latest });
    const [selected] = changed.files[0].hunks;
    const restoring = await review({ ...fix, ...latest, revision: changed.revision,
      comments: [{ hunkId: selected.id, lineIndex: selected.lines.findIndex(line => line.type === 'add'),
        text: 'Restore the original fee of two.' }] });
    const restored = await terminal(restoring.id);
    verifyPass(restored, requests.slice(first.length + second.length), 2);
    // Undo only the last pass in the worker checkout. A change elsewhere
    // in the worktree invalidates confirmation, even outside the selection.
    const showLast={action:'show',sessionId:restored.workerId,turn:1};
    const last=await review(showLast);
    assert.equal(last.canUndo,true);
    const choose={...showLast,action:'preview',revision:last.revision,hunks:[last.files[0].hunks[0].id]};
    const undo=async ticket=>review({...choose,action:'undo',ticket});
    const ticket=(await review(choose)).ticket;
    const unrelated=join(tree,'unrelated.txt');
    const prior=readFileSync(unrelated);
    writeFileSync(unrelated,'unreviewed change');
    assert.equal((await review({...choose,action:'undo',ticket},[409])).error,'stale');
    assert.equal(readFileSync(join(tree,fee),'utf8'),feeVersion(2)+'\n');
    assert.equal(readFileSync(unrelated,'utf8'),'unreviewed change');
    writeFileSync(unrelated,prior);
    assert.equal((await undo((await review(choose)).ticket)).restored,1);
    assert.equal(readFileSync(join(tree,fee),'utf8'),feeVersion(4)+'\n');
    assert.equal((await review(showLast)).files.length,0);
    assert.equal(git('diff','--cached','--name-only'),'');
    assert.equal(requests.length, first.length + second.length + restore.length);
    unchanged();
  });
