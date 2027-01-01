// Real private runtime, native file operations and serialized Messages requests.
// Only the replies are scripted. No simulation plugin or synthetic failure events.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { latestReport } from '../scripts/report.js';
import { run, scratch } from './harness.js';
import { countInput } from './count-input.js';

const flash = 'deepseek-flash', pro = 'deepseek-v4-pro';
const enabled = { DSH_PRO_ADAPTIVE: 'on', DSH_PRO_ESCALATE: 'on', DSH_PRO_PERFORMANCE: 'on' };
const file_path = 'invoice.txt';
const edit = fee => [['edit', { file_path, old_string: 'baseFee = ' + fee, new_string: 'baseFee = 19' }]];
// Fail once more on the escalated step to exercise the one-request budget.
const rounds = [[['read', { file_path }]], edit(38), edit(39), edit(40), edit(37)];
const normal = 'Summarize the invoice calculation.';

function checkRepair(requests, dir) {
  const blocks = requests[rounds.length].messages.flatMap(m => m.content);
  const results = blocks.filter(b => b.type === 'tool_result');
  assert.deepEqual(results.map(b => b.tool_use_id), rounds.map((_, i) => 'call-' + i + '-0'));
  assert.deepEqual(results.map(b => b.is_error), [false, true, true, true, false]);
  for (const failure of results.slice(1, 4)) {
    assert(failure.content[0].text.includes('old_string was not found'), 'expected a native literal mismatch');
  }
  assert.equal(readFileSync(join(dir, 'workspace', file_path), 'utf8'), 'Invoice\nbaseFee = 19\n');
}

function checkTrace(dir, expected) {
  const rows = latestReport(join(dir, 'home')).performance;
  assert.deepEqual(rows.map(row => [row.requests, row.failedEdits, row.repeatedTools, row.escalations]), expected);
  assert(rows.every(row => row.outcome === 'completed'));
}

// Tests supply their expected routing separately from the runtime switches.
export async function adaptiveReplay({ acp, features, effort = null, providerEffort, prefix = !!acp,
  expectPro = false, resume = false } = {}) {
  const dir = scratch();
  try {
    const settings = { dir, acp, pro: true, trace: true, writable: true, features, effort, providerEffort };
    // ACP v2 supplies high explicitly. Only a direct per-turn opt-in can override it.
    const optIn = prefix ? '[adaptive] ' : '';
    const expectedModels = Array(rounds.length + 3).fill(flash);
    if (expectPro) expectedModels[3] = pro;
    const first = await run({ ...settings, expectedModels,
      files: { [file_path]: 'Invoice\nbaseFee = 37\n' },
      prompt: optIn + 'Change the invoice base fee to 19.',
      // Compare adjacent ACP greetings with and without the per-turn instruction.
      steps: [...rounds, [], []], followUps: [acp ? 'hello' : normal, optIn + 'hello'],
    });
    assert.deepEqual(first.approvals, []);
    if (!acp) {
      // Show the native error code first when a synthetic edit fails.
      // This keeps the failure actionable without logging output or paths.
      const codes = first.events.filter(e => e.type === 'tool/result').map(e => e.data.error?.code);
      assert.deepEqual(codes, [undefined, ...Array(3).fill('FS_EDIT_NOT_FOUND'), undefined]);
    }
    checkRepair(first.requests, dir);
    if (expectPro) {
      const temporary = first.requests[3];
      assert(temporary.max_tokens > 0 && temporary.max_tokens <= 8192);
      assert.equal(first.requests[4].max_tokens, first.requests[0].max_tokens);
      assert(!temporary.messages.flatMap(m => m.content).some(b => b.type === 'thinking' && b.signature),
        'Flash signatures crossed the model boundary');
    }
    const traced = features?.DSH_PRO_PERFORMANCE === 'on';
    const single = [1, 0, 0, 0];
    checkTrace(dir, traced ? [[rounds.length + 1, 3, 0, Number(expectPro)], single, single] : []);
    const runs = [first];
    if (resume) {
      const next = await run({ ...settings, resume: true, resumeId: first.sessionId, prompt: normal });
      assert.equal(next.sessionId, first.sessionId);
      assert.deepEqual(next.approvals, []);
      assert(next.requests[0].messages.flatMap(m => m.content).some(b =>
        b.type === 'tool_result' && b.tool_use_id === 'call-4-0'), 'missing prior repair on resume');
      checkTrace(dir, traced ? [single] : []);
      runs.push(next);
    }
    const wire = runs.flatMap(r => r.requests);
    const inputs = countInput(wire);
    assert(wire.every(q => q.thinking?.type === 'enabled'
      ? ['low', 'high', 'max'].includes(q.output_config?.effort)
      : q.thinking?.type === 'disabled' && q.output_config?.effort === undefined));
    return {
      client: acp ? 'ACP v2' : 'SDK', requests: wire.length, toolRounds: rounds.length,
      repaired: true, resumed: resume, models: wire.map(q => q.model),
      efforts: wire.map(q => q.thinking.type === 'disabled' ? 'off' : q.output_config?.effort),
      inputTokens: inputs?.reduce((sum,n)=>sum+n,0) ?? null,
      wireBytes: runs.reduce((sum, r) => sum + r.wireBytes, 0),
      turnMs: Math.round(runs.reduce((sum, r) => sum + r.turnMs, 0)),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function measure(acp, on, resume) {
  const row = await adaptiveReplay({ acp, features: on ? enabled : {}, expectPro: on, resume });
  const expected = Array(rounds.length + 3).fill('high');
  if (on) expected[expected.length - 1] = 'low';
  if (resume) expected.push('high');
  assert.deepEqual(row.efforts, expected);
  return row;
}

export async function adaptiveProbe({ acp } = {}) {
  const row = await measure(acp, true, false);
  return { client: row.client, requests: row.requests, toolRounds: row.toolRounds,
    proRequests: row.models.filter(id => id === pro).length, greetingEffort: row.efforts.at(-1),
    repaired: row.repaired, wireBytes: row.wireBytes, inputTokens: row.inputTokens, turnMs: row.turnMs };
}

export async function adaptiveBenchmark({ acp } = {}) {
  const baseline = await measure(acp, false, true);
  const optIn = await measure(acp, true, true);
  assert.equal(optIn.requests, baseline.requests);
  return { baseline, optIn,
    scope: 'Loopback request body bytes and elapsed prompt-to-idle time summed across turns, excluding startup. ' +
      'Input tokens use the optional offline counter. Scripted replies cannot measure provider latency, actual usage, cache hits, cost or model quality.' };
}

if (import.meta.main) {
  if (process.env.DSH_PRO_OFFLINE !== '1') throw Error('Requires DSH_PRO_OFFLINE=1');
  console.log(JSON.stringify(await adaptiveBenchmark()));
  const acp = process.env.DSH_BENCH_ACP;
  if (acp) console.log(JSON.stringify(await adaptiveBenchmark({ acp })));
}
