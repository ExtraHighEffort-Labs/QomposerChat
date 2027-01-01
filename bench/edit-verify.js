// Replay ten edit tasks with the coding switches off and on. Replies are
// scripted, so this proves delivery and cost, not how a model would behave.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { base, run, scratch } from './harness.js';
import { countInput } from './count-input.js';
import { grade, inspect, markers, scenarios, shown } from './edit-fixtures.js';
import { latestReport } from '../scripts/report.js';

import { allOff, switches } from '../src/features.js';
const mutations = new Set(['edit', 'write']);
const size = value => Buffer.byteLength(JSON.stringify(value));
const sum = values => values.reduce((a, b) => a + b, 0);
// Scratch names have a fixed length and differ between otherwise equal runs.
const portable = text => text.replace(/sdk-[\w-]{6}/g, 'sdk-x');

function snapshot(root) {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => !e.isDirectory()).map(e => {
    const path = join(e.parentPath, e.name), file = relative(root, path).replaceAll('\\', '/');
    assert(e.isFile(), 'unexpected link ' + file);
    return [file, readFileSync(path)];
  }));
}

function remove(dir) {
  if (process.env.DSH_BENCH_KEEP === '1') return;
  assert(dirname(dir) === base && /^sdk-[\w-]{6}$/.test(basename(dir)), 'refusing to remove ' + dir);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) { console.error('Could not remove ' + dir + ' (' + error.code + ')'); }
}

function result(request, id) {
  const matches = request.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
    .filter(b => b.type === 'tool_result' && b.tool_use_id === id);
  assert.equal(matches.length, 1, 'expected one result for ' + id);
  return { error: !!matches[0].is_error, text: matches[0].content.map(b => b.text ?? '').join('') };
}

// Arms: `off`, `on`, and `replay` (switches on, baseline calls).
export async function trial(scenario, arm, acp) {
  const enabled = arm !== 'off', requests = [], problems = [], results = [];
  let files = scenario.files, reads = 0, turnMs = 0, toolMs = 0;
  const editCheck = { checked: 0, appended: 0, timeouts: 0 };
  const recovery = { suggested: 0, reminders: 0, folded: 0, displayBytesSaved: 0 };
  for (const [index, stage] of scenario.stages.entries()) {
    const script = arm === 'on' && stage.on ? stage.on : stage.off;
    const dir = scratch();
    let paused = 0;
    try {
      const r = await run({ dir, acp, pro: true, writable: true, trace: true, features: enabled ? {} : allOff,
        ...(stage.shell ? { readOnlyShell: true } : {}), files, prompt: scenario.prompt,
        steps: script.map(step => step.map(entry => entry.call)),
        // Let the check worker prepare. Both arms wait, and the wait is excluded below.
        beforeReply: async i => {
          if (i !== 0 || !stage.warmMs) return;
          const start = performance.now();
          await wait(stage.warmMs);
          paused = performance.now() - start;
        } });
      assert.equal(r.approvals.length, 0, 'unexpected approval request');
      if (enabled) {
        const report = latestReport(join(dir, 'home'));
        assert.deepEqual(report.runtime.features, switches);
        for (const key of Object.keys(editCheck)) editCheck[key] += report.editCheck[key];
        for (const key of Object.keys(recovery)) recovery[key] += report.recovery[key];
      }
      for (const [step, entries] of script.entries()) for (const [i, entry] of entries.entries()) {
        const id = 'call-' + step + '-' + i;
        const first = result(r.requests[step + 1], id), last = result(r.requests.at(-1), id);
        problems.push(...inspect(entry, first, last, enabled, scenario.control)
          .map(message => 'stage ' + (index + 1) + ' ' + id + ' ' + entry.call[0] + ': ' + message));
        if (entry.call[0] === 'read') reads++;
        results.push({ key: index + ':' + id, call: JSON.stringify(entry.call), tool: entry.call[0], first,
          shown: [...new Set([...shown(first.text), ...shown(last.text)])] });
      }
      requests.push(...r.requests);
      turnMs += r.turnMs - paused;
      toolMs += r.toolMs - paused;
      files = snapshot(join(dir, 'workspace'));
    } finally { remove(dir); }
  }
  const { pass, failures } = grade(scenario, files);
  return { arm, pass, failures, problems, results, metrics: {
    requests: requests.length, toolCalls: results.length, reads, toolErrors: results.filter(r => r.first.error).length,
    wireBytes: sum(requests.map(size)), schemaBytes: size(requests[0].tools),
    resultBytes: sum(results.map(r => Buffer.byteLength(r.first.text))),
    markers: results.flatMap(r => r.shown), editCheck: enabled ? editCheck : null, recovery: enabled ? recovery : null,
    inputTokens: countInput(requests)?.reduce((a, b) => a + b, 0) ?? null,
    turnMs: Math.round(turnMs), toolMs: Math.round(toolMs),
  } };
}

// Identical mutation calls must keep the native text, with additions after it.
// Only the repeated-failure line may come first.
const withoutReminder = text => text.startsWith(markers.loop) ? text.slice(text.indexOf('\n') + 1) : text;
export function comparePair(scenario, off, on) {
  const problems = [];
  const prior = new Map(off.results.map(r => [r.key, r]));
  for (const r of on.results) {
    const native = prior.get(r.key);
    if (!mutations.has(r.tool) || native?.call !== r.call) continue;
    if (!portable(withoutReminder(r.first.text)).startsWith(portable(native.first.text))) problems.push(r.key + ' changed the native ' + r.tool + ' result');
  }
  const difference = key => off.metrics[key] - on.metrics[key];
  if (scenario.savesRead && on.arm === 'on') {
    if (difference('reads') !== 1 || difference('requests') !== 1) problems.push('expected one fewer read and request');
  } else if (difference('reads') || difference('requests')) problems.push('paired scripts differ');
  return problems;
}

export async function measurePair(scenario, acp, offFirst = true) {
  const arms = offFirst ? ['off', 'on'] : ['on', 'off'];
  // Where the scripts differ, also hold the calls fixed with switches on.
  if (scenario.stages.some(stage => stage.on)) arms.push('replay');
  const trials = {};
  for (const arm of arms) trials[arm] = await trial(scenario, arm, acp);
  const { off, on, replay } = trials;
  const problems = Object.values(trials).flatMap(t => [
    ...t.problems, ...t.failures.map(f => 'grade ' + f.check + ' ' + f.file)].map(message => t.arm + ' ' + message));
  problems.push(...comparePair(scenario, off, on), ...(replay ? comparePair(scenario, off, replay) : []));
  return { client: acp ? 'ACP v2' : 'SDK', task: scenario.id, passed: problems.length === 0,
    correct: Object.fromEntries(Object.values(trials).map(t => [t.arm, t.pass])),
    scriptedReadsSkipped: off.metrics.reads - on.metrics.reads,
    off: off.metrics, on: on.metrics, ...(replay ? { replay: replay.metrics } : {}), problems };
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  for (const name of names) assert(scenarios.some(s => s.id === name), 'Unknown scenario ' + name);
  const selected = scenarios.filter(s => !names.length || names.includes(s.id));
  for (const acp of [undefined, ...(process.env.DSH_BENCH_ACP ? [process.env.DSH_BENCH_ACP] : [])]) {
    const client = acp ? 'ACP v2' : 'SDK', records = [];
    let skipped = 0, errored = 0;
    for (const [index, scenario] of selected.entries()) {
      if (scenario.shell && process.platform !== 'win32') {
        skipped++;
        console.log(JSON.stringify({ client, task: scenario.id, skipped: 'requires native Windows pwsh' }));
        continue;
      }
      try {
        const record = await measurePair(scenario, acp, index % 2 === 0);
        records.push(record);
        console.log(JSON.stringify(record));
      } catch (error) {
        errored++;
        console.log(JSON.stringify({ client, task: scenario.id, passed: false, error: error.message }));
      }
    }
    const passed = records.filter(r => r.passed).length;
    const total = (arm, key) => sum(records.map(r => r[arm][key]));
    const totals = arm => ({ ...Object.fromEntries(['requests', 'reads', 'toolErrors', 'wireBytes', 'turnMs', 'toolMs']
      .map(key => [key, total(arm, key)])),
    inputTokens: records.length && records.every(r => r[arm].inputTokens !== null) ? total(arm, 'inputTokens') : null });
    // Totals cover completed pairs only, including pairs that failed a check.
    console.log(JSON.stringify({ client, summary: true, tasks: selected.length, passed,
      failed: records.length - passed, errored, skipped, completedPairs: records.length,
      off: totals('off'), on: totals('on'),
      note: 'Scripted replies, one sample per arm. Skipped reads come from the script, not model behavior.' }));
    if (passed + skipped !== selected.length) process.exitCode = 1;
  }
}
