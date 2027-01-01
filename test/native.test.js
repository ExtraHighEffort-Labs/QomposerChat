import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';

const names = request => request.tools.map(tool => tool.name);
const results = run => run.events.filter(e => e.type === 'tool/result').map(e => e.data);
const text = result => result.message.content[0].text;
const grep = (pattern, context, extra) => ['grep', { pattern, context, ...extra }];
const read = ['read', { file_path: 'a.ts' }];
const loader = 'load_extra_tools';

test('context is ordered, overlapping ranges merge and native search cards count only matches', async () => {
  const run1 = await run({ pro: true, files: {
    'a.ts': 'one\r\nhit 1\r\nshared\r\nhit 2\r\ntail',
    'b.ts': 'top\nhit 3\nbottom', 'c.js': 'excluded\nhit 4',
  }, steps: [[grep('hit', 1, { include: '*.ts' }), grep('hit', 0, { path: 'a.ts' }), grep('absent', 2)]] });
  const [near, plain, empty] = results(run1);
  assert.equal(near.meta.total, 3);
  assert.match(text(near), /a\.ts\n 1: one\n>2: hit 1\n 3: shared\n>4: hit 2\n 5: tail/);
  assert.match(text(near), /b\.ts\n 1: top\n>2: hit 3\n 3: bottom/);
  assert.doesNotMatch(text(near), /hit 4/);
  assert.equal(text(near).split('shared').length, 2);
  assert.equal(text(plain), 'Found 2 matches\n\na.ts\nLine 2: hit 1\nLine 4: hit 2');
  assert.equal(text(empty), 'No matches found');
  assert.equal(run1.approvals.length, 0);
});

test('broad context falls back to all normal matches, oversized and malformed arguments fail', async () => {
  const { events } = await run({ pro: true, files: { 'a.ts': 'hit\nother\n'.repeat(82) },
    steps: [[grep('hit', 1)], [grep('hit', -1), grep('hit', 9), grep('hit', 1.5), grep('hit', '1')]] });
  const [broad, ...errors] = results({ events });
  assert.match(text(broad), /Line 163: hit/);
  assert.match(text(broad), /Context omitted/);
  assert.doesNotMatch(text(broad), /other/);
  assert.equal(errors.length, 4);
  for (const error of errors) assert.equal(error.message.isError, true);
});

test('context respects byte caps and keeps the original spill recovery path', async () => {
  const { events } = await run({ pro: true, files: { 'a.ts': '你好世界\nhit\nhit\nhit\n' },
    patch: [{ id: 'tool-fs-search', config: { sampleOverCapGlobResults: false, grepMaxMatches: 2, grepMaxLineBytes: 5 } }],
    steps: [[grep('^hit$', 1), grep('^你好', 1)]] });
  const [spill, clipped] = results({ events });
  assert.match(text(spill), /Found 2 of 3 matches/);
  assert.match(text(spill), /Full grep result stored at: .*grep-results/);
  assert.match(text(spill), /Context omitted/);
  assert.equal(spill.meta.total, 3);
  assert.match(text(clipped), /你 \(line truncated\)/);
  assert.doesNotMatch(text(clipped), /�/);
});

test('Flash can discover optional tools without lifting disabled tools or read-only permissions', async () => {
  const dir = scratch();
  const fixture = { dir, pro: true, patch: [{ id: 'tool-schedule', disabled: true }] };
  const { requests, events } = await run({ ...fixture, steps: [
    [[loader, {}]], [['write', { file_path: 'no.txt', content: 'no' }]],
  ] });
  assert(names(requests[0]).includes(loader));
  assert(!names(requests[0]).includes('plugin_manager'));
  const after = names(requests[1]);
  assert(after.includes('plugin_manager'));
  // The upstream 0.4 SDK no longer registers workflow by default.
  assert(!after.includes('workflow'));
  assert(after.includes(loader) && !after.includes('schedule_create'));
  const [discovery, denied] = results({ events });
  assert.equal(discovery.message.isError, false);
  assert.equal(denied.message.isError, true);
  assert.match(text(denied), /read-only/);
  assert(!existsSync(join(dir, 'workspace/no.txt')));
  const resumed = await run({ ...fixture, resume: true });
  assert(names(resumed.requests[0]).includes('plugin_manager'));
  assert(!names(resumed.requests[0]).includes('schedule_create'));
});

test('explicit requests expose optional tools immediately', async () => {
  const { requests } = await run({ pro: true, prompt: 'List my scheduled reminders.' });
  assert(names(requests[0]).includes('schedule_list'));
  assert(names(requests[0]).includes(loader));
});

test('off and invalid tool flags restore immediate goals and legacy loader removal',async()=>{
  for (const DSH_PRO_TOOLS of ['off','invalid']) {
    const {requests:[initial,expanded]}=await run({pro:true,features:{DSH_PRO_TOOLS},steps:[[[loader,{}]]]});
    assert(names(initial).includes('get_goal') && names(initial).includes('present'));
    assert(names(initial).includes(loader) && !names(expanded).includes(loader));
    assert(names(expanded).includes('plugin_manager'));
  }
});

test('a compact Flash session remains compact on resume and expands on a later user request', async () => {
  const dir = scratch();
  const first = await run({ dir, pro: true });
  const resumed = await run({ dir, pro: true, resume: true });
  assert.deepEqual(names(resumed.requests[0]), names(first.requests[0]));
  assert(names(resumed.requests[0]).includes(loader));
  const expanded = await run({ dir, pro: true, resume: true, prompt: 'Inspect the installed plugins.' });
  assert(names(expanded.requests[0]).includes('plugin_manager'));
});

test('reopening a stock session keeps its existing tools', async () => {
  const dir = scratch();
  const stock = await run({ dir });
  const resumed = await run({ dir, pro: true, resume: true });
  assert.deepEqual(names(resumed.requests[0]), names(stock.requests[0]));
});

for (const model of ['deepseek-flash', 'deepseek-v4-pro']) {
  test(model + ' keeps full read events, tool IDs and thinking signatures while shortening a duplicate in transit', async () => {
    const dir = scratch();
    const files = { 'a.ts': 'export const x = 1;\n'.repeat(120) };
    const { requests, events } = await run({ dir, pro: true, files, model, steps: [[read], [read],
      [['read', { file_path: 'a.ts', offset: 1, limit: 150 }]]] });
    const data = results({ events });
    const full = text(data[0]);
    assert(full.length > 1024);
    assert.equal(text(data[1]), full);
    const messages = requests.at(-1).messages;
    assert.deepEqual(requests[1].messages, messages.slice(0, requests[1].messages.length));
    const blocks = messages.flatMap(m => m.content);
    assert.deepEqual(blocks.filter(b => b.type === 'thinking').map(b => b.signature), ['signed-0', 'signed-1', 'signed-2']);
    const wire = blocks.filter(b => b.type === 'tool_result');
    assert.deepEqual(wire.map(b => b.tool_use_id), ['call-0-0', 'call-1-0', 'call-2-0']);
    assert.equal(wire[0].content[0].text, full);
    assert.match(wire[1].content[0].text, /^Unchanged read of /);
    assert.equal(wire[2].content[0].text, text(data[2]));
    assert.equal(requests[0].output_config.effort, 'high');
    assert.equal(requests[0].model, model);
  });
}
