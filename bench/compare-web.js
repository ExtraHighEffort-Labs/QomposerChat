import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { manifestCheck } from '../src/project-checks.js';
import { sse } from './harness.js';
import { withAgentWeb } from './team-web.js';

const path = 'package.json';
const original = { name: 'orbit-pair', version: '1.0.0' };
const target = { ...original, private: true };
const before = JSON.stringify(original);
const focus = 'Preserve the package name and version.';
const design = 'Design-8392: retain all fields and add the private flag.';
const details = 'Review-5638: no publication regression test.';
const localInstruction='ORBIT_FIXTURE_WORKSPACE_INSTRUCTION_83205';
const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
const check = { command: manifestCheck, description: 'Run the approved team check' };
const flash = 'deepseek-flash', pro = 'deepseek-v4-pro';
const blocks = body => body.messages.flatMap(message => message.content);
const sum = (rows, field) => rows.reduce((n, row) => n + row[field], 0);

function planFor(sourceId, review) {
  return {
    id: 'ab'.repeat(16), sourceId, title: 'Package privacy comparison',
    brief: 'Set private to true in the package manifest without changing any other fields.',
    files: [path], check: 'package-json', review, minutes: 5, concurrency: 2,
    requestLimit: review ? 17 : 12,
    variants: [
      { id: 'a', name: 'Direct Flash edit', focus, mode: 'flash' },
      { id: 'b', name: 'Pro design and Flash edit', focus, mode: 'architect' },
    ],
  };
}

// Route by the native prompt, never by arrival order. A new stage starts
// without prior tool history, even when its predecessor used the same model.
function script(plan, after) {
  const calls = new Map();
  const read = ['read', { file_path: path }];
  const steps = {
    architect: [read, design],
    tester: [[shell, check], 'Check complete.'],
    judge: [JSON.stringify({ recommended: 'a', reason: 'simpler' })],
  };
  function respond(body, res, index, bytes) {
    const prompts = body.messages.filter(m => m.role === 'user').flatMap(m => m.content)
      .filter(b => b.type === 'text')
      .map(b => /^QomposerChat comparison ([ab]): (architect|editor|tester|reviewer|judge)\n/m.exec(b.text))
      .filter(Boolean);
    assert.equal(prompts.length, 1, 'expected exactly one comparison task');
    const [, id, role] = prompts[0], prompt = prompts[0].input;
    const key = id + '/' + role;
    const model = role === 'editor' || role === 'tester' ? flash : pro;
    assert.equal(body.model, model, key);
    const tools = [...(body.tools ?? []), ...blocks(body).filter(b => b.type === 'tool_addition').map(b => b.tool)]
      .map(tool => tool.name);
    if (role === 'judge') {
      assert.equal(plan.review, true);
      assert.deepEqual(tools, []);
      assert(!JSON.stringify(body).includes(localInstruction),'judge inherited a worktree instruction');
      const evidence = prompt.split('\n').find(line => line.startsWith('Evidence '));
      assert(evidence && !prompt.includes(details), 'expected bounded judge evidence');
      const candidates = JSON.parse(evidence.slice('Evidence '.length));
      assert.deepEqual(candidates.map(v => [v.id, v.requests, v.evidence?.passed, v.evidence?.failed]),
        [['a', 7, 1, 0], ['b', 9, 1, 0]]);
      assert.match(candidates[0].issueSummary, /no unresolved issues/i);
      assert.match(candidates[1].issueSummary, /test coverage/i);
    } else {
      if (role === 'architect') assert.equal(id, 'b');
      if (role === 'reviewer') assert.equal(plan.review, true);
      const allowed = new Set(['read', 'glob', 'grep']);
      if (role === 'editor') { allowed.add('write'); allowed.add('edit'); }
      if (role === 'tester') allowed.add(shell);
      assert(tools.every(name => allowed.has(name)), 'unexpected tool for ' + key);
      assert(tools.includes(role === 'tester' ? shell : 'read'), 'missing tool for ' + key);
    }
    if (['architect', 'editor', 'reviewer'].includes(role)) {
      assert(JSON.stringify(body).includes(localInstruction),'fixture must exercise workspace instructions');
      assert(prompt.includes(plan.brief) && prompt.includes(focus) && prompt.includes(path), 'different assignment');
    }
    if (role === 'editor') assert(tools.includes('edit'));
    assert.equal(prompt.includes(design), key === 'b/editor', 'architect handoff in ' + key);
    if (role === 'tester') assert(prompt.includes('Call ' + shell + ' with exactly ' + JSON.stringify(check)));

    const rows = calls.get(key) ?? [];
    const round = rows.length;
    const results = blocks(body).filter(b => b.type === 'tool_result');
    assert.equal(results.length, round, 'unexpected result history for ' + key);
    if (!round) assert(!blocks(body).some(b => b.type === 'tool_use'), 'inherited tools in ' + key);
    if (role !== 'tester') assert(results.every(b => !b.is_error), 'failed tool in ' + key);
    if (round === 1) {
      const text = results[0].content.map(b => b.text).join('\n');
      if (role === 'tester') {
        const failed = after[id] === '{';
        assert.match(text, failed ? /# pass 0\s+# fail 1/ : /# pass 1\s+# fail 0/);
      } else if (role === 'reviewer') {
        assert(text.includes(id === 'a' ? '"private":true' : '"private": true'), 'wrong revision reviewed');
      } else assert(text.includes(before), 'unexpected starting manifest in ' + key);
    }

    const replies = role === 'editor'
      ? [read, ['edit', { file_path: path, old_string: before, new_string: after[id] }], 'Edit complete.']
      : role === 'reviewer'
        ? [read, JSON.stringify(id === 'a' ? { issues: [] } : { issues: ['coverage'], details })]
        : steps[role];
    const reply = replies[round];
    assert(reply, 'unexpected extra attempt for ' + key);
    // Deliberately synthetic counters test aggregation including cache reads.
    // The request bytes are measured directly from the local HTTP payload.
    const usage = { input_tokens: 10 + round, cache_read_input_tokens: 3, output_tokens: 2 + round };
    const stream = Array.isArray(reply) ? sse([reply], index, usage) :
      sse([], index, usage).replace('"text":"Done."', () => '"text":' + JSON.stringify(reply));
    rows.push({ model: body.model, bytes, input: usage.input_tokens + usage.cache_read_input_tokens,
      output: usage.output_tokens, toolRound: Number(results.length > 0) });
    calls.set(key, rows);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(stream);
  }
  return { respond, calls };
}

function checkTrees(web, comparison, after) {
  assert.equal(comparison.base, web.base);
  const { variants } = comparison;
  assert.notEqual(variants[0].tree, variants[1].tree);
  assert.notEqual(variants[0].branch, variants[1].branch);
  assert.deepEqual(readdirSync(web.pool).sort(), variants.map(v => basename(v.tree)).sort());
  for (const { id, tree, branch, files, added, removed } of variants) {
    assert.equal(dirname(tree), web.pool);
    assert.equal(web.git(tree, 'branch', '--show-current'), branch);
    assert.equal(web.git(tree, 'rev-parse', 'HEAD'), web.base);
    assert.equal(web.git(tree, 'status', '--porcelain', '--untracked-files=all'), ' M ' + path);
    const text = readFileSync(join(tree, path), 'utf8');
    assert.equal(text, after[id] + '\n');
    if (after[id] !== '{') assert.deepEqual(JSON.parse(text), target);
    assert.deepEqual(files, [path]);
    assert.deepEqual([added, removed], [after[id].split('\n').length, 1]);
  }
  web.unchanged();
}

async function settled(post, id) {
  const deadline = Date.now() + 60000;
  let row;
  do {
    const board = await post();
    row = board.comparisons.find(item => item.id === id);
    assert(row, 'missing comparison');
    if (!board.busy) {
      if (row.status === 'completed') return row;
      break;
    }
    await wait(50);
  } while (Date.now() < deadline);
  const state = row.variants.map(v => [v.id, v.status, v.code, v.requests, v.evidence?.status].join('/'));
  assert.fail('comparison ' + row.status + ' ' + (row.code ?? '') + ' ' + state.join(' '));
}

function measure(web, plan, comparison, calls) {
  const events = web.events();
  const turns = events.filter(event => event.reason);
  const sessions = new Set(), workspaces = new Set();
  function stage(row, variant) {
    const { role, status, sessionId, requests, inputTokens, outputTokens } = row;
    const key = variant.id + '/' + role;
    const wire = calls.get(key);
    assert(wire?.length, 'missing requests for ' + key);
    assert.equal(requests, role === 'editor' ? 3 : role === 'judge' ? 1 : 2, key);
    assert.equal(wire.length, requests);
    assert.equal(inputTokens, sum(wire, 'input'), key);
    assert.equal(outputTokens, sum(wire, 'output'), key);
    assert(!sessions.has(sessionId) && sessionId !== plan.sourceId);
    sessions.add(sessionId);
    const turn = turns.find(turn => turn.id === sessionId);
    assert(turn?.workspace && turn.cwd === variant.tree && turn.reason === 'completed', key);
    assert.equal(events.findLast(e => e.id === sessionId && e.status)?.status, 'idle');
    return { role, status, model: wire[0].model, requests, toolRounds: sum(wire, 'toolRound'),
      requestBytes: sum(wire, 'bytes'), inputTokens, outputTokens };
  }
  const variants = comparison.variants.map((variant, i) => {
    const { id, mode, status, requests, added, removed, evidence, issueSummary, startedAt, finishedAt } = variant;
    const expected = plan.variants[i];
    assert.equal(id, expected.id);
    assert.equal(mode, expected.mode);
    const roles = [...(mode === 'architect' ? ['architect'] : []), 'editor', 'tester'];
    if (plan.review) roles.push('reviewer');
    assert.deepEqual(variant.stages.map(s => s.role), roles);
    const stages = variant.stages.map(s => stage(s, variant));
    const ids = variant.stages.map(s => s.sessionId);
    const group = new Set(turns.filter(t => ids.includes(t.id)).map(t => t.workspace));
    assert.equal(group.size, 1);
    workspaces.add([...group][0]);
    const tester = variant.stages.find(s => s.role === 'tester');
    const checks = events.filter(e => e.shell && e.id === tester.sessionId);
    assert.equal(checks.length, 1);
    assert.equal(checks[0].shell, shell);
    assert.equal(checks[0].command, manifestCheck);
    if (status === 'passed') assert.equal(checks[0].ok, true);
    assert.equal(requests, sum(stages, 'requests'));
    assert(Number.isSafeInteger(startedAt) && finishedAt >= startedAt);
    return { id, mode, status, elapsedMs: finishedAt - startedAt, requests,
      toolRounds: sum(stages, 'toolRounds'), requestBytes: sum(stages, 'requestBytes'),
      inputTokens: sum(stages, 'inputTokens'), outputTokens: sum(stages, 'outputTokens'),
      added, removed, evidence, issueSummary, stages };
  });
  assert.equal(workspaces.size, 2);
  assert.equal(events.filter(event => event.shell).length, 2);
  const judge = comparison.judge && stage(comparison.judge, comparison.variants[0]);
  if (plan.review) {
    assert.equal(judge?.status, 'passed');
    assert.equal(comparison.recommended, 'a');
  }
  assert.equal(turns.length, sessions.size);
  assert.equal(calls.size, sessions.size);
  assert.equal(web.attempts(), comparison.requests);
  assert.equal(comparison.requests, sum(variants, 'requests') + (judge?.requests ?? 0));
  assert.equal(comparison.requests, plan.requestLimit);
  assert.equal(comparison.winner, undefined);
  assert(comparison.finishedAt >= comparison.createdAt);
  const groups = judge ? [...variants, judge] : variants;
  return { source: 'Offline loopback with scripted replies and synthetic token counters',
    check: comparison.check, elapsedMs: comparison.finishedAt - comparison.createdAt,
    requests: comparison.requests, toolRounds: sum(groups, 'toolRounds'), requestBytes: sum(groups, 'requestBytes'),
    inputTokens: sum(groups, 'inputTokens'), outputTokens: sum(groups, 'outputTokens'),
    variants, judge, recommended: comparison.recommended };
}

export function withComparisonWeb(run, { enabled = true, review = true, invalidB = false } = {}) {
  const after = { a: JSON.stringify(target), b: invalidB ? '{' : JSON.stringify(target, null, 2) };
  let wire;
  return withAgentWeb({ [path]: before + '\n', 'AGENTS.md':localInstruction+'\n' }, { compare: enabled,
    respond(...args) { assert(wire, 'request before confirmation'); wire.respond(...args); },
  }, async web => {
    const plan = planFor(web.sourceId, review);
    const post = web.postCompare;
    async function play() {
      const initial = await post();
      assert.deepEqual(initial.comparisons, []);
      assert.deepEqual(initial.sources.map(s=>s.id), [web.sourceId]);
      assert.equal(initial.sources[0].route,'api-key');
      assert.equal(initial.checks.find(item => item.id === plan.check)?.command, manifestCheck);
      wire = script(plan, after);
      const started = await post({ action: 'start', plan, sourceRevision:initial.sources[0].revision, confirmed: true });
      assert.equal(started.busy, true);
      const comparison = await settled(post, plan.id);
      const summary = measure(web, plan, comparison, wire.calls);
      for (const text of [design, details, plan.brief, focus])
        assert(!JSON.stringify(comparison).includes(text), 'private task data in comparison');
      const verifyTrees = () => checkTrees(web, comparison, after);
      verifyTrees();
      return { comparison, summary, verifyTrees };
    }
    return run({ ...web, teamPost: web.post, post, plan, play });
  });
}
