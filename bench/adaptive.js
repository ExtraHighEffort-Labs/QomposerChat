// The synthetic Cordis patch below is the only caller of this plugin.
// Never register it in the runtime bundle or forward these flags to QomposerChat.
import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';

const flash = 'deepseek-flash', pro = 'deepseek-v4-pro';
const enabled = env => env?.DSH_PRO_ADAPTIVE === 'simulate' && env.DSH_PRO_OFFLINE === '1';
const provider = 'deepseek-official';
export const name = 'offline-adaptive';
export const inject = ['agents', 'tools'];

function ownsSelection(agent, state) {
  const current = agent.model.current();
  return current?.provider === provider && current.model === state.selected.model &&
    current.reasoningEffort === state.selected.reasoningEffort;
}

export function failedRead(exec, result) {
  return result.isError === true && result.error?.info?.code === 'FS_NOT_FOUND' &&
    exec.name === 'read' && exec.callId === exec.rootCallId && !exec.signal.aborted;
}

export function apply(ctx, config) {
  if (!enabled(config) || !config.home || config.home !== process.env.DSH_HOME ||
      basename(config.home) !== 'home' || !/^sdk-[\w-]{6}$/.test(basename(dirname(config.home))) ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.DEEPSEEK_BASE_URL) ||
      process.env.DSH_PERMISSION_MODE !== 'read-only') return;
  const states = new WeakMap();
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    if (turn !== 1 || message.source.kind !== 'user' || agent.session.header.parentSession ||
        agent.session.requestHeader() || states.has(agent)) return;
    const original = agent.model.current();
    if (original?.provider !== provider || original.model !== flash) return;
    const selected = { ...original, reasoningEffort: 'low' };
    states.set(agent, { original, selected, failed: new Set() });
    agent.model.select(selected);
  });
  ctx.on('tools/result', (exec, result) => {
    const state = states.get(exec.agent);
    if (!state || !failedRead(exec, result) || state.failed.has(exec.callId) || state.failed.size >= 2 ||
        !ownsSelection(exec.agent, state)) return;
    state.failed.add(exec.callId);
    state.selected = { ...state.original, model: state.failed.size === 2 ? pro : flash, reasoningEffort: 'high' };
    exec.agent.model.select(state.selected);
  });
  function restore({ agent }) {
    const state = states.get(agent);
    if (!state) return;
    states.delete(agent);
    if (ownsSelection(agent, state)) agent.model.select(state.original);
  }
  ctx.on('agent/turn-stopping', restore);
  ctx.on('agent/status', event => { if (event.status === 'idle') restore(event); });
}

export async function simulateAdaptive({ acp, env = process.env } = {}) {
  if (!enabled(env)) throw Error('Requires DSH_PRO_ADAPTIVE=simulate and DSH_PRO_OFFLINE=1');
  const { run, scratch } = await import('./harness.js');
  const dir = scratch();
  const config = { home: join(dir, 'home'), DSH_PRO_ADAPTIVE: env.DSH_PRO_ADAPTIVE, DSH_PRO_OFFLINE: env.DSH_PRO_OFFLINE };
  const patch = [{ insert: [{ id: name, name: import.meta.filename.replaceAll('\\', '/'), config }] }];
  const { requests, approvals } = await run({
    dir, acp, pro: true, patch, model: flash, expectedModels: [flash, flash, pro],
    steps: ['missing-one.ts', 'missing-two.ts'].map(file_path => [['read', { file_path }]]),
  });
  assert.deepEqual(approvals, []);
  const rows = requests.map(req => {
    const history = req.messages.flatMap(m => m.content);
    return {
      model: req.model, effort: req.output_config?.effort,
      failedReads: history.filter(b => b.type === 'tool_result' && b.is_error).length,
      signatures: history.filter(b => b.type === 'thinking' && b.signature).length,
      notices: history.filter(b => b.type === 'text' && b.text.includes('[model changed:')).length,
    };
  });
  assert.deepEqual(rows.map(r => r.effort), ['low', 'high', 'high']);
  assert.deepEqual(rows.map(r => r.failedReads), [0, 1, 2]);
  assert.deepEqual(rows.map(r => r.signatures), [0, 1, 0]);
  assert.deepEqual(rows.map(r => r.notices), [0, 0, 0]);
  const results = requests[2].messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
  assert.deepEqual(results.map(r => r.tool_use_id), ['call-0-0', 'call-1-0']);
  assert.deepEqual(requests[1].messages.slice(0, requests[0].messages.length), requests[0].messages);
  assert.deepEqual(requests[1].tools, requests[0].tools);
  assert.equal(requests[1].system, requests[0].system);
  return { client: acp ? 'ACP v2' : 'SDK', requests: rows };
}

if (import.meta.main) {
  console.log(JSON.stringify(await simulateAdaptive()));
  if (process.env.DSH_BENCH_ACP) console.log(JSON.stringify(await simulateAdaptive({ acp: process.env.DSH_BENCH_ACP })));
}
