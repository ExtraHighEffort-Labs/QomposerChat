import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';

const enabled = { pro: true, features: { DSH_PRO_TOOLS: 'on' } };
const loader = 'load_extra_tools';
const newlyDeferred = ['get_goal', 'create_goal', 'update_goal', 'present'];
const names = req => req.tools.map(t => t.name);
const blocks = req => req.messages.flatMap(m => m.content);
const added = req => blocks(req).filter(b => b.type === 'tool_addition').map(b => b.tool.name);
const results = req => blocks(req).filter(b => b.type === 'tool_result');

function checkExpansion(first, expanded) {
  assert(names(first).includes(loader));
  assert.equal(expanded.system, first.system);
  assert.deepEqual(expanded.messages.slice(0, first.messages.length), first.messages);
  assert.deepEqual(expanded.tools.slice(0, first.tools.length), first.tools);
  const tail = expanded.tools.slice(first.tools.length);
  assert(tail.length > 0);
  assert(tail.every(t => t.defer_loading === true));
  assert.deepEqual(added(expanded), tail.map(t => t.name));
  assert.equal(names(expanded).length, new Set(names(expanded)).size);
  assert(!blocks(expanded).some(b => b.type === 'tool_removal'));
}

for (const client of ['SDK', 'ACP v2']) {
  const acp = client === 'SDK' ? undefined : process.env.DSH_BENCH_ACP;
  test(client + ' keeps the Flash prefix and activates optional tools just once', {
    skip: client !== 'SDK' && !acp,
  }, async () => {
    const { requests: [first, expanded, repeated] } = await run({ ...enabled, acp,
      steps: [[[loader, {}]], [[loader, {}]]],
    });
    checkExpansion(first, expanded);
    assert.deepEqual(repeated.tools, expanded.tools);
    assert.deepEqual(added(repeated), added(expanded));
    assert.deepEqual(results(repeated).map(b => [b.tool_use_id, b.is_error]), [
      ['call-0-0', false], ['call-1-0', false],
    ]);
    for (const name of ['grep', 'glob', 'read', 'write', 'edit']) assert(names(first).includes(name), name);
    if (!acp) {
      for (const name of newlyDeferred) assert(added(expanded).includes(name), name);
      assert(!names(expanded).some(n => /^(document_|team_task_)/.test(n)));
    }
  });
}

test('SDK Flash keeps compact and expanded history across resume, including keyword expansion', async () => {
  const { dir, requests: [first] } = await run({ ...enabled, prompt: 'Check the representation of the output.' });
  const resume = { ...enabled, dir, resume: true };
  const { requests: [compact, expanded] } = await run({ ...resume, followUps: ['List my scheduled reminders.'], steps: [[]] });
  assert.deepEqual(compact.tools, first.tools);
  checkExpansion(compact, expanded);
  assert(added(expanded).includes('schedule_list'));
  const { requests: [again] } = await run(resume);
  assert.deepEqual(again.tools, expanded.tools);
  assert.deepEqual(added(again), added(expanded));
  assert.deepEqual(again.messages.slice(0, expanded.messages.length), expanded.messages);
});

test('SDK Flash exposes named extras immediately and preserves native Office activation', async () => {
  const { requests: [first, office] } = await run({ ...enabled, prompt: 'Use get_goal and present the document.',
    steps: [[['skill', { name: 'office' }]]],
  });
  for (const name of [loader, ...newlyDeferred]) assert(names(first).includes(name), name);
  assert(!names(first).some(n => n.startsWith('document_')));
  assert.equal(results(office)[0].is_error, false);
  for (const name of ['document_render', 'document_convert', 'document_recalculate']) {
    assert(added(office).includes(name), name);
  }
});

test('SDK Flash discovery preserves disabled tools and read-only policy, and allows a native goal read', async () => {
  const { requests, dir } = await run({ ...enabled, patch: [{ id: 'tool-schedule', disabled: true }],
    steps: [[[loader, {}]], [['get_goal', {}]], [['write', { file_path: 'no.txt', content: 'no' }]]],
  });
  for (const req of requests) assert(!names(req).some(n => n.startsWith('schedule_')));
  const [, goal, denied] = results(requests.at(-1));
  assert.equal(goal.is_error, false);
  assert.deepEqual(JSON.parse(goal.content[0].text), { goal: null });
  assert.equal(denied.is_error, true);
  assert.match(denied.content[0].text, /read-only/);
  assert(!existsSync(join(dir, 'workspace/no.txt')));
});

test('SDK Flash honors a denied loader and restores goal controls on host activation', async () => {
  const dir = scratch(), fixture = join(dir, 'goal-guard.mjs');
  writeFileSync(fixture, `
    export const name = 'goal-guard';
    export const inject = ['tools', 'agents', 'goals'];
    export function apply(ctx) {
      ctx.on('agent/created', ({ agent }) => {
        agent.ctx.tools.restrict({ deny: ['schedule_list'] });
        agent.ctx.tools.guard(exec => exec.name === 'load_extra_tools' ? 'fixture guard' : undefined);
      });
      let turns = 0;
      ctx.on('agent/inbox/claimed', ({ agent, message }) => {
        if (message.source.kind !== 'user' || ++turns !== 2) return;
        ctx.goals.create(agent, { objective: 'Inspect the synthetic workspace.' });
        ctx.goals.disarm(agent); // Keep the active goal without scheduling a continuation.
      });
    }
  `);
  const patch = [{ insert: [{ id: 'goal-guard', name: fixture.replaceAll('\\', '/') }] }];
  const { requests: [first, rejected, active, final] } = await run({ ...enabled, dir, patch,
    steps: [[[loader, {}]], [], [['get_goal', {}]]], followUps: ['Check again.'],
  });
  assert.deepEqual(rejected.tools, first.tools);
  assert.equal(results(rejected)[0].is_error, true);
  assert.match(results(rejected)[0].content[0].text, /fixture guard/);
  assert(!names(first).includes('get_goal'));
  assert(added(active).includes('update_goal'));
  assert(!names(active).includes('schedule_list'));
  const goal = JSON.parse(results(final).at(-1).content[0].text);
  assert.equal(goal.goal.phase, 'active');
  assert.equal(goal.activation, 'disarmed');
});
