// Only fixed, synthetic programs in a new loopback home. Never mount PTC in a real profile.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeName, version } from '../scripts/harness.js';
import { run, scratch } from './harness.js';
import { countInput } from './count-input.js';

const marker = 'active_dispatch_route';
const answer = 'dispatch_limit = 417';
const file = 'route-83.txt';
const files = {
  [file]: marker + '\n' + 'unused\n'.repeat(16) + answer + '\n',
  'route-12.txt': 'retired_dispatch_route\ndispatch_limit = 209\n',
};
const prompt = 'What is the dispatch limit in the file containing active_dispatch_route?';
const program = `
if (typeof process !== "undefined" || typeof require !== "undefined" || typeof fetch !== "undefined") {
  throw Error("Unexpected API surface");
}
const hits = await tools.grep({pattern:"${marker}"});
if (hits.incomplete || hits.matches.length !== 1) throw Error("Ambiguous route");
const route = await tools.read({file_path:hits.matches[0].path});
inspect(route.lines.find(row => row.text.startsWith("dispatch_limit")).text);`;

export function ptcEnabled(env = process.env) {
  return env.DSH_PRO_PTC === '1' && env.DSH_PRO_OFFLINE === '1' && runtimeName === 'offline-' + version;
}

function config(dir) {
  return [
    { id: 'tool-registry-native', disabled: true },
    { id: 'tool-registry-ptc', disabled: false, config: { maxParallelSubCalls: 1, maxSubCallsPerMinute: 12 } },
    { id: 'ptc-runtime', config: { disableNodeApi: true, timeoutMs: 10000, maxTimeoutMs: 10000,
      maxOutputBytes: 65536, maxMessageBytes: 1048576, maxPendingCalls: 2 } },
    { id: 'session-persistence-jsonl', config: { root: join(dir, 'home', 'sessions'), compression: 'none' } },
  ];
}

const results = request => request.messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
const text = block => block.content.map(b => b.text).join('\n');

async function programSession(acp, deny = false) {
  assert(ptcEnabled(), 'PTC requires DSH_PRO_OFFLINE=1 and DSH_PRO_PTC=1 before startup');
  const dir = scratch();
  const code = deny ? 'await tools.write({file_path:"forbidden.txt",content:"blocked"})' : program;
  const description = deny ? 'Verify read-only policy rejects writes' : 'Find the active route and read its limit';
  return run({ dir, pro: true, acp, files, prompt, patch: config(dir), steps: [[['run_code', { description, code }]]],
    beforeReply(index, request) {
      if (index) return;
      assert.deepEqual(request.tools.map(t => t.name), ['run_code']);
      assert(request.tools[0].description.includes('Node APIs (including process and Buffer) are unavailable'));
    } });
}

function dispatches(dir) {
  const root = join(dir, 'home', 'sessions');
  const logs = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.jsonl'));
  const rows = logs.flatMap(name => readFileSync(join(root, name), 'utf8').trim().split('\n').map(s => JSON.parse(s)));
  const nested = type => rows.filter(row => row.type === type).map(row => row.data);
  const starts = nested('tool/ptc-dispatch-start'), ends = nested('tool/ptc-dispatch');
  assert.deepEqual(ends.map(d => d.subCallId), starts.map(d => d.subCallId));
  assert(ends.every(d => d.parentCallId === 'call-0-0'));
  return ends;
}

function stats({ requests, approvals, turnMs, toolMs }) {
  assert.equal(approvals.length, 0);
  const calls = requests.at(-1).messages.flatMap(m => m.content).filter(b => b.type === 'tool_use');
  const outputs = results(requests.at(-1));
  assert.deepEqual(outputs.map(b => b.tool_use_id), calls.map(b => b.id));
  assert(outputs.every(b => b.is_error === false));
  assert(text(outputs.at(-1)).includes(answer));
  return {
    requests: requests.length, toolRounds: requests.length - 1, calls: calls.map(b => b.name),
    wireBytes: requests.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)), 0),
    inputTokens: countInput(requests)?.reduce((a, b) => a + b, 0) ?? null,
    turnMs: Math.round(turnMs), toolMs: Math.round(toolMs),
  };
}

export async function ptcProbe(acp) {
  const client = acp ? 'ACP v2' : 'SDK';
  if (!ptcEnabled()) return { client, status: 'disabled' };
  const steps = [[['grep', { pattern: marker }]], []];
  const baseline = await run({ pro: true, acp, files, prompt, steps, beforeReply(i, request) {
    if (i === 0) assert(!request.tools.some(t => t.name === 'run_code'));
    if (i !== 1) return;
    const [hit] = results(request);
    assert.equal(hit.is_error, false);
    const output = text(hit);
    assert(output.includes(marker) && !output.includes(answer));
    const path = output.split('\n').find(line => line.endsWith('.txt'));
    assert.equal(path, file);
    steps[1].push(['read', { file_path: path }]);
  } });
  const native = stats(baseline);
  assert.deepEqual(native.calls, ['grep', 'read']);
  const trial = await programSession(acp);
  const [result] = results(trial.requests.at(-1));
  const output = text(result);
  if (result.is_error) {
    const failure = output.match(/code run failed \(([a-z-]+)\)/)?.[1] ?? 'tool-error';
    return { client, status: 'failed', native, failure, requests: trial.requests.length,
      approvals: trial.approvals.length, savedRequests: null };
  }
  const ptc = stats(trial);
  assert.deepEqual(ptc.calls, ['run_code']);
  const partial = output.includes('File sandbox enforcement is partial');
  if (process.platform === 'win32') assert(partial, 'Missing Windows ACL enforcement notice');
  const calls = dispatches(trial.dir);
  assert.deepEqual(calls.map(d => d.name), native.calls);
  assert(calls.every(d => !d.isError));
  assert.equal(calls[0].arguments.pattern, marker);
  assert.equal(calls[1].arguments.file_path, file);
  return { client, status: 'verified', native, ptc, nestedCalls: calls.length,
    partial, savedRequests: native.requests - ptc.requests };
}

export async function checkPtcReadOnly(acp) {
  const denied = await programSession(acp, true);
  const [result] = results(denied.requests.at(-1));
  assert.equal(result.is_error, true);
  assert.match(text(result), /read-only/i);
  assert.equal(existsSync(join(denied.dir, 'workspace', 'forbidden.txt')), false);
  const calls = dispatches(denied.dir);
  assert.deepEqual(calls.map(d => [d.name, d.isError]), [['write', true]]);
}

if (import.meta.main) {
  for (const acp of [undefined, ...(process.env.DSH_BENCH_ACP ? [process.env.DSH_BENCH_ACP] : [])]) {
    const report = await ptcProbe(acp);
    console.log(JSON.stringify(report));
    if (report.status === 'failed') process.exitCode = 1;
  }
}
