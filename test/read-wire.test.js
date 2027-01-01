import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';

const source = Array.from({ length: 160 }, (_, i) => 'export const value' + i + ' = ' + i * 7 + ';\n').join('');
const files = { 'a.ts': source, 'b.ts': source.replaceAll('value', 'other') };
const on = { pro: true, files };
const read = (file_path = 'a.ts', range) => ['read', { file_path, ...range }];
const grep = ['grep', { pattern: 'value159' }];
const range = { offset: 20, limit: 80 };
const marker = 'Unchanged read of ';
const results = request => request.messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
const texts = request => results(request).map(b => b.content[0].text);
const short = request => texts(request).map(text => text.startsWith(marker));
const last = r => r.requests.at(-1);
function stable(requests) {
  for (let i = 1; i < requests.length; i++) {
    const sent = requests[i - 1].messages;
    // Compare bytes, since key order also matters to a provider cache.
    assert.equal(JSON.stringify(requests[i].messages.slice(0, sent.length)), JSON.stringify(sent), 'request ' + i);
    assert.deepEqual(requests[i].tools, requests[0].tools);
    assert.equal(requests[i].system, requests[0].system);
  }
}
const plugin = (inject, code) => {
  const dir = scratch(), path = join(dir, 'guard.mjs');
  writeFileSync(path, "export const name='read-guard';export const inject=" + JSON.stringify(inject) +
    ';export function apply(ctx){' + code + '}');
  return { dir, patch: [{ insert: [{ id: 'read-guard', name: path.replaceAll('\\', '/') }] }] };
};

for (const client of ['SDK', 'ACP']) {
  const acp = client === 'ACP' ? process.env.DSH_BENCH_ACP : undefined;
  const options = { skip: client === 'ACP' && !acp };

  test(client + ' shortens later full, ranged and parallel reads and keeps the sent prefix', options, async () => {
    const steps = [[read(), read('b.ts')], [grep], [read('a.ts', range)], [grep],
      [read('b.ts'), read('a.ts', range), read()]];
    const r = await run({ ...on, acp, steps });
    stable(r.requests);
    const wire = results(last(r));
    assert.deepEqual(wire.map(b => b.tool_use_id), steps.flatMap((calls, i) => calls.map((_, j) => 'call-' + i + '-' + j)));
    assert(wire.every(b => b.is_error === false));
    assert.deepEqual(short(last(r)), [false, false, false, false, false, true, true, true]);
    const output = texts(last(r));
    assert.match(output[0], /1: export const value0 = 0;/);
    assert.match(output[5], /^Unchanged read of [^\n]*b\.ts\n.*starting at line 1\.\n\(End of file - total 160 lines\)/);
    assert.match(output[6], /a\.ts\n.*starting at line 20\.\n\(Showing lines 20-99 of 160\. Use offset=100 to continue\.\)/);
    assert.deepEqual(r.approvals, []);
    if (client === 'SDK') {
      const saved = r.events.filter(e => e.type === 'tool/result').map(e => e.data.message.content[0].text);
      assert.equal(saved[5], output[1]);
      assert.equal(saved[6], output[3]);
      assert.equal(saved[7], output[0]);
    }
  });

  test(client + ' off and invalid settings keep the original consecutive rule', options, async () => {
    for (const features of [{ DSH_PRO_READS: 'invalid' }, { DSH_PRO_READS: 'off' }]) {
      const r = await run({ ...on, features, acp, steps: [[read()], [grep], [read()], [read()], [read()], [read(), read()]] });
      const output = texts(last(r));
      stable(r.requests);
      assert(!JSON.stringify(last(r)).includes(marker));
      assert.deepEqual(output.map(text => text.startsWith('Same path and text as the preceding read.')),
        [false, false, false, true, false, false, false]);
      for (const i of [2, 4, 5, 6]) assert.equal(output[i], output[0]);
    }
  });

  test(client + ' prints changed and reverted files in full, then compacts the current text', options, async () => {
    const changed = source.replace('value40 = 280', 'value40 = 281');
    const r = await run({ ...on, acp, steps: [[read()], [read()], [read()], [grep], [read()]],
      beforeReply: (i, _, dir) => {
        if (i === 1) writeFileSync(join(dir, 'workspace/a.ts'), changed);
        if (i === 2) writeFileSync(join(dir, 'workspace/a.ts'), source);
      } });
    stable(r.requests);
    const output = texts(last(r));
    assert.deepEqual(short(last(r)), [false, false, false, false, true]);
    assert.match(output[1], /value40 = 281/);
    assert.equal(output[2], output[0]);
  });

  test(client + ' restores the text on a retry and after a failed read', options, async () => {
    const r = await run({ ...on, acp, steps: [[read()], [read()], [read()], [read()], [read()]],
      beforeReply: (i, _, dir) => {
        if (i === 3) rmSync(join(dir, 'workspace/a.ts'));
        if (i === 4) writeFileSync(join(dir, 'workspace/a.ts'), source);
      } });
    stable(r.requests);
    const output = texts(last(r));
    assert.deepEqual(results(last(r)).map(b => b.is_error), [false, false, false, true, false]);
    assert.deepEqual(short(last(r)), [false, true, false, false, false]);
    assert.equal(output[2], output[0]);
    assert.equal(output[4], output[0]);
  });
}

test('SDK follow-ups and a resumed session rebuild the same shortened prefix', async () => {
  const dir = scratch();
  const first = await run({ ...on, dir, followUps: ['Check that file again.'], steps: [[read()], [], [read()]] });
  stable(first.requests);
  assert.deepEqual(short(last(first)), [false, true]);
  const resumed = await run({ ...on, dir, resume: true, steps: [[grep], [read()]] });
  stable([last(first), ...resumed.requests]);
  assert.deepEqual(short(last(resumed)), [false, true, false, true]);
});

test('SDK prints a read in full after pruning removes the middle of its earlier result', async () => {
  const guard = plugin(['toolResultPruner'],
    "ctx.on('agent/inbox/claimed',({agent,message})=>{if(message.content[0]?.text==='Prune now.')ctx.toolResultPruner.pruneSession(agent.session)});");
  const big = source.repeat(3);
  const r = await run({ ...on, ...guard, files: { 'a.ts': big }, followUps: ['Prune now.'],
    steps: [[read()], [grep], [read()], [], [read()], [grep], [read()]] });
  assert.deepEqual(short(r.requests[3]), [false, false, true]);
  const output = texts(last(r));
  // Both saved results were complete, so native pruning shortens each of them.
  for (const i of [0, 2]) assert.match(output[i], /tool result middle pruned/);
  assert.equal(output[3], texts(r.requests[3])[0]);
  assert.deepEqual(short(last(r)), [false, false, false, false, false, true]);
  stable(r.requests.slice(0, 4));
  stable(r.requests.slice(4));
});

test('SDK prints a read in full after native compaction removes its earlier result', async () => {
  const dir = scratch();
  const first = await run({ ...on, dir, steps: [[read()], [grep], [read()]] });
  assert.deepEqual(short(last(first)), [false, false, true]);
  const full = texts(last(first))[0];
  // Compact while idle, before the resumed session accepts a prompt.
  const r = await run({ ...on, dir, compact:true, resume: true, steps: [[], [read()], [grep], [read()]] });
  const [summary, ...rest] = r.requests;
  // The auxiliary summary request always sees the complete saved results.
  assert.deepEqual(texts(summary).filter(text => text === full).length, 2);
  assert.equal(results(rest[0]).length, 0);
  assert.equal(texts(rest[1])[0], full);
  assert.deepEqual(short(last(r)), [false, false, true]);
  stable(rest);
});
