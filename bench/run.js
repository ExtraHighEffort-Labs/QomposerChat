import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { base, run } from './harness.js';

const counterBase = process.env.DSH_COUNTER_DIR || base;
const counter = join(counterBase, 'build', 'debug', 'count-dsh-input' + (process.platform === 'win32' ? '.exe' : ''));
if (!existsSync(counter)) throw new Error('Run npm run bench:setup first.');
const acp = process.env.DSH_BENCH_ACP;
const files = {
  'catalog.ts': Array.from({ length: 160 }, (_, i) =>
    'export function lookup_' + (i === 109 ? 'indigo' : 'key_' + i) +
    '() {\n  return "' + (i === 109 ? 'elm_45' : 'code_' + i) + '";\n}').join('\n'),
};
const grep = { pattern: 'lookup_indigo', path: 'catalog.ts' };
const read = { file_path: 'catalog.ts' };
const cases = [
  {
    label: 'lookup',
    prompt: 'Use grep to locate lookup_indigo in catalog.ts. What exact string literal does it return?',
    stock: [[['grep', grep]], [['read', { ...read, offset: 327, limit: 5 }]]],
    pro: [[['grep', { ...grep, context: 2 }]]],
  }, {
    label: 'repeat',
    prompt: 'Read catalog.ts twice and tell me whether lookup_indigo changed.',
    stock: [[['read', read]], [['read', read]]],
    pro: [[['read', read]], [['read', read]]],
  },
];

const records = [];
for (const model of ['deepseek-flash', 'deepseek-v4-pro']) {
  for (const scenario of cases) {
    for (const variant of ['stock', 'pro']) {
      const steps = scenario[variant];
      const { requests, approvals } = await run({
        pro: variant === 'pro', model, files, steps, acp, prompt: scenario.prompt,
      });
      const results = requests.at(-1).messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
      assert.equal(approvals.length, 0);
      assert.equal(results.length, steps.length);
      assert(results.every(e => !e.is_error));
      assert(results.some(b => b.content[0].text.includes('return "elm_45";')), 'answer missing from tool evidence');
      if (acp) assert(!requests[0].tools.some(t => t.name === 'schedule_list'));
      records.push({ model, task: scenario.label, variant, requests, calls: steps.length });
    }
  }
}

const input = records.flatMap(r => r.requests).map(request => JSON.stringify(request)).join('\n') + '\n';
const result = spawnSync(counter, [counterBase], { input, encoding: 'utf8', windowsHide: true });
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
const counts = result.stdout.trim().split(/\s+/).map(Number);
assert(counts.every(n => Number.isSafeInteger(n) && n > 0));
assert.equal(counts.length, records.reduce((n, r) => n + r.requests.length, 0));
const table = records.map(({ requests, ...rest }) => {
  const sizes = counts.splice(0, requests.length);
  return { ...rest, tools: requests[0].tools.length, firstInput: sizes[0],
    lastInput: sizes.at(-1), totalInput: sizes.reduce((a, b) => a + b, 0) };
});
console.log('Offline input tokens, including repeated prefixes, using the ' + (acp ? 'ACP v2' : 'native SDK') + ' profile.');
console.table(table);
for (let i = 0; i < table.length; i += 2) {
  assert(table[i + 1].totalInput < table[i].totalInput, 'no input savings for ' + table[i].task);
}
