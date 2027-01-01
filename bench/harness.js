// Drive the real SDK over stdio. Only the Messages endpoint is scripted.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { acpTurn } from './acp-turn.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';
import { allOff } from '../src/features.js';

const windows = process.platform === 'win32';
export const base = resolve(process.env.DSH_BENCH_DIR || join(tmpdir(), 'qomposerchat'));
const key = 'offline-dsh-credential';

export function environment(dir, origin) {
  const home = join(dir, 'home');
  const env = {
    PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir,
    DSH_HOME: home, DSH_PERMISSION_MODE: 'read-only', DSH_TELEMETRY_DISABLED: '1',
    DSH_PRIMARY_RUNTIME: '', DEEPSEEK_BASE_URL: origin, DEEPSEEK_API_KEY: key,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1',
  };
  if (windows) Object.assign(env, {
    // PowerShell needs executable suffixes even for a fully named .exe.
    // Keep the synthetic environment independent of user file associations.
    SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: '.EXE;.CMD;.BAT;.COM',
    APPDATA: join(dir, 'roaming'), LOCALAPPDATA: join(dir, 'local'),
    HOMEDRIVE: dir.slice(0, 2), HOMEPATH: dir.slice(2),
  });
  return env;
}

export function sse(calls, step, usage = { input_tokens: 1, output_tokens: 1 }, callStep = step) {
  const events = [
    { type: 'message_start', message: { id: 'test-' + step, type: 'message', role: 'assistant', content: [], usage } },
  ];
  const blocks = [
    { type: 'thinking', thinking: 'fixture-' + step, signature: 'signed-' + step },
    ...calls.map(([name, input], i) => ({ type: 'tool_use', id: 'call-' + callStep + '-' + i, name, input })),
  ];
  if (!calls.length) blocks.push({ type: 'text', text: 'Done.' });
  for (const [index, block] of blocks.entries()) {
    events.push({ type: 'content_block_start', index, content_block: block },
      { type: 'content_block_stop', index });
  }
  events.push({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage },
    { type: 'message_stop' });
  return events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join('');
}

export function scratch() {
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, 'sdk-'));
}

export async function run({ dir = scratch(), model = 'deepseek-flash', effort = 'high', patch = [], acp, files = {}, steps = [], resume = false,
  resumeId, setupWorkspace, reuseWorkspace=false, sessionName='coding-test', overflowAt, providerEffort,
  unavailableAt, nativeRetries=false, usageByStep, callIdsByStep,
  mode = 'off', search = 'off', guidance = 'off', context = 'off', trace = false, followUps = [], beforeReply,
  pro = false, features = {}, verifyRules, compact = false, writable = false, readOnlyShell = false, expectedModels,
  prompt = 'Inspect the code and explain how it works.' } = {}) {
  if (expectedModels) {
    assert.equal(expectedModels.length,steps.length+1);
    assert(expectedModels.every(id=>['deepseek-flash','deepseek-v4-pro'].includes(id)));
  }
  const dsh = harness(pro ? runtime : undefined);
  const { JsonRpcLineTransport } = await import(pathToFileURL(dsh.resolve('@deepseek-ai/dsh-sdk-protocol')));
  const cwd = join(dir, 'workspace');
  if (reuseWorkspace) {
    assert(pro && dirname(dir)===base && /^sdk-[\w-]{6}$/.test(dir.slice(base.length+1)));
    assert(acp || sessionName!=='coding-test');
  }
  if (!resume && !reuseWorkspace) {
    mkdirSync(cwd);
    mkdirSync(join(dir, 'home'));
  }
  for (const [name, text] of Object.entries(files)) {
    const path = resolve(cwd,name), rel = relative(cwd,path);
    assert(rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep));
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,text);
  }
  if (setupWorkspace) {
    assert(pro && dirname(dir)===base && /^sdk-[\w-]{6}$/.test(dir.slice(base.length+1)));
    await setupWorkspace({home:join(dir,'home'),root:cwd});
  }

  const requests = [];
  let wireBytes = 0;
  const arrivals = [];
  const events = [];
  const approvals = [];
  const errors = [];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/messages');
      assert(req.headers['x-api-key'] === key && !req.headers['x-dsh-auth-token'] && !req.headers.authorization,
        'offline test requires a synthetic credential');
      assert(requests.length <= steps.length, 'unexpected extra call');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = Buffer.concat(chunks);
      wireBytes += payload.length;
      const body = JSON.parse(payload);
      assert.equal(body.model, expectedModels?.[requests.length] ?? model);
      arrivals.push(performance.now());
      const index = requests.push(body) - 1;
      if (beforeReply) await beforeReply(index,body,dir);
      if (index===unavailableAt) {
        res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({
          error:{type:'api_error',message:'Synthetic service unavailable'},
        }));
        return;
      }
      if (index===overflowAt) {
        res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({
          error:{type:'invalid_request_error',code:'context_length_exceeded',message:'Maximum context length exceeded'},
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(
        sse(steps[index] ?? [], index, usageByStep?.[index], callIdsByStep?.[index]));
    } catch (error) {
      errors.push(error);
      res.writeHead(400).end();
    }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const env = environment(dir, origin);
    if (writable) {
      // Only a freshly allocated fixture under our benchmark directory can opt in.
      assert.equal(dirname(dir),base);
      assert(/^sdk-[\w-]{6}$/.test(dir.slice(base.length+1)));
      env.DSH_PERMISSION_MODE = 'workspace-write';
    }
    for (const [key,value] of Object.entries(features)) {
      assert(Object.hasOwn(allOff,key) && typeof value === 'string', 'unknown feature ' + key);
      env[key] = value;
    }
    if (verifyRules !== undefined) {
      assert(pro && writable && Array.isArray(verifyRules));
      env.DSH_PRO_VERIFY_RULES = JSON.stringify({root:cwd,rules:verifyRules});
    }
    env.DSH_PRO_MODE = mode;
    env.DSH_PRO_SEARCH = search;
    env.DSH_PRO_GUIDANCE = guidance;
    env.DSH_PRO_CONTEXT = context;
    if (trace) env.DSH_PRO_TRACE = '1';
    if (readOnlyShell && writable) {
      // Tighten the disposable session permanently before the first shell
      // dispatch. No command runs with write access or grants itself approval.
      const path = join(dir,'verify-read-only.mjs');
      writeFileSync(path,`export const name='verify-read-only';
        export const inject=['sandboxPolicy'];
        export function apply(ctx){
          ctx.on('tools/pre-execute',async(e,next)=>{
            if(e.name==='pwsh'||e.name==='bash'){
              const session=e.agent.session;
              session.append('sandbox/mode',{mode:'read-only'});
              if(ctx.sandboxPolicy.resolve({session}).mode!=='read-only') throw Error('Read-only policy unavailable');
            }
            return next();
          },{prepend:true});
        }`);
      patch = [...patch,{insert:[{id:'verify-read-only',name:path.replaceAll('\\','/')}]}];
    }
    writeFileSync(join(env.DSH_HOME, 'cordis.patch.yml'), JSON.stringify([
      ...patch,
      // A synthetic provider default is distinct from an explicit client selection.
      { id: 'llm-deepseek', config: { baseURL: origin, reasoningEffort: providerEffort } },
      { id: 'llm-deepseek-account', disabled: true },
      { id: 'llm-retry', disabled: !nativeRetries },
    ]));
    const start = performance.now();
    const args = acp ? [resolve(acp, 'src/cli.js')] : [dsh.bin, '--profile', 'sdk'];
    if (acp) env.DSH_ACP_ROOT = dsh.root;
    const child = spawn(process.execPath, args, {
      env, cwd, windowsHide: true, stdio: 'pipe',
    });
    const exit = once(child, 'close');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    const rpc = new JsonRpcLineTransport(child.stdout, child.stdin);
    child.once('close', () => rpc.close());
    rpc.onRequest(async method => {
      approvals.push(method);
      return acp ? { outcome: { outcome: 'cancelled' } } : { outcome: 'rejected' };
    });
    rpc.onNotification((method, params) => {
      if (method === 'session.event') events.push(params.event);
    });
    rpc.start();
    let sessionId = sessionName, commandResults=[];
    const signal = AbortSignal.timeout(60000);
    try {
      let result, ready;
      if (acp) {
        if (resume) assert(resumeId,'ACP resume needs the original session ID');
        ({ result, ready, sessionId, commandResults } = await acpTurn(rpc, cwd, model, prompt, signal,
          {followUps,resumeId,commands:compact?['/compact']:[]}));
      } else {
        await rpc.request('initialize', { cwd, model, provider: 'deepseek-official',
          ...(effort === null ? {} : { reasoningEffort: effort }),
          approvalRequests: true }, signal);
        if (resume) await rpc.request('session/resume', { sessionId }, signal);
        if (compact) {
          const outcome = await rpc.request('session/query', {
            sessionId, contentBlocks: [{ type:'text', text:'/compact' }],
          },signal);
          assert.equal(outcome.kind,'command');
          await rpc.request('session/wait',{sessionId},signal);
        }
        ready = performance.now();
        for (const text of [prompt,...followUps]) {
          await rpc.request('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] }, signal);
          result = await rpc.request('session/wait', { sessionId }, signal);
        }
      }
      const end = performance.now();
      if (errors.length) throw errors[0];
      if (acp) assert.equal(result.stopReason, 'end_turn');
      assert.equal(requests.length, steps.length + 1, JSON.stringify(result));
      return { dir, requests, wireBytes, events, approvals, result, sessionId, commandResults, startMs: ready - start, firstMs: arrivals[0] - start,
        turnMs: end - ready, toolMs: arrivals.at(-1) - arrivals[0] };
    } finally {
      const timer = setTimeout(() => child.kill(), 5000);
      if (acp) child.stdin.end();
      else await rpc.request('shutdown', {}).catch(() => child.stdin.end());
      const [code] = await exit;
      clearTimeout(timer);
      assert.equal(code, 0, stderr);
      assert.equal(stderr, '');
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
