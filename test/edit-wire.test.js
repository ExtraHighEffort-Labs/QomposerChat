import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { run, scratch } from '../bench/harness.js';
import { latestReport } from '../scripts/report.js';

const marker = '\n\nPost-edit diagnostics';
const signature = 'quoteIndigo(units: number)';
const wider = 'quoteIndigo(units: number, rate: number)';
const label = 'synthetic-indigo-label';
const lib = 'src/lib.ts', caller = 'src/checkout.ts';
const callerText = "import { quoteIndigo } from '@/lib';\n\nexport const due = quoteIndigo(3);\n";
const files = {
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
  [lib]: 'export function ' + signature + ' {\n  return units * 7;\n}\nexport const label = "' + label + '";\n',
  [caller]: callerText,
};
// Let the worker prepare its baseline while the first reply is pending.
const base = { pro: true, writable: true, trace: true, files, prompt: 'Update the quote calculation.',
  beforeReply: index => index === 0 ? wait(1200) : undefined };
const on = base;
const off = { ...base, features: { DSH_PRO_EDIT_CHECK: 'off' } };

const edit = (file_path, old_string, new_string) => ['edit', { file_path, old_string, new_string }];
const write = (file_path, content) => ['write', { file_path, content }];
const patch = (...lines) => ['apply_patch', { input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') }];
const widen = edit(lib, signature, wider);

const results = r => r.requests.at(-1).messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
const texts = r => results(r).map(b => b.content[0].text);
const failed = r => results(r).map(b => !!b.is_error);
const flagged = r => texts(r).map(text => text.includes(marker));
const disk = (r, file) => readFileSync(join(r.dir, 'workspace', file), 'utf8');
// Only the random scratch name differs between two otherwise identical runs.
const portable = value => JSON.parse(JSON.stringify(value).replace(/sdk-\w{6}/g, 'sdk-x'));
const metadata = r => r.events.filter(e => e.type === 'tool/result').map(e => e.data.meta);

function reports(text, file, line, column, code) {
  const parts = text.split(marker);
  assert.equal(parts.length, 2, 'expected one diagnostic block in:\n' + text);
  const at = file + ':' + line + ':' + column;
  assert(parts[1].split('\n').some(row => row.includes(at) && new RegExp('\\b' + code + '\\b').test(row)),
    'expected ' + at + ' ' + code + ' in:\n' + text);
  return parts[1];
}
const plugin = (code) => {
  const dir = scratch(), path = join(dir, 'guard.mjs');
  writeFileSync(path, "export const name='edit-guard';export const inject=['tools'];export function apply(ctx){" + code + '}');
  return { dir, patch: [{ insert: [{ id: 'edit-guard', name: path.replaceAll('\\', '/') }] }] };
};

for (const client of ['SDK', 'ACP']) {
  const acp = client === 'ACP' ? process.env.DSH_BENCH_ACP : undefined;
  const options = { skip: client === 'ACP' && !acp };

  test(client + ' appends new errors after edit, write and apply_patch and otherwise keeps native results', options, async () => {
    const steps = [
      [widen],
      [edit(caller, 'quoteIndigo(3)', 'quoteIndigo(3, 4)')],
      [write('src/part.ts', 'export const part = (1;\n')],
      [write('src/part.ts', 'export const part = (1);\n')],
      [patch('*** Update File: ' + lib, '@@', '-export function ' + wider + ' {',
        '+export function quoteIndigo(units: number, rate: number, tax: number) {',
        '*** Add File: src/extra.ts', '+export const extra = 1;')],
      // Break the signature and repair its caller in one patch.
      [patch('*** Update File: ' + lib, '@@', '-export function quoteIndigo(units: number, rate: number, tax: number) {',
        '+export function quoteIndigo(units: number, rate: number, tax: number, fee: number) {',
        '*** Update File: ' + caller, '@@', '-export const due = quoteIndigo(3, 4);',
        '+export const due = quoteIndigo(3, 4, 5, 6);')],
    ];
    const checked = await run({ ...on, acp, steps });
    const plain = await run({ ...off, acp, steps });

    for (const r of [checked, plain]) {
      assert.deepEqual(results(r).map(b => b.tool_use_id), steps.map((_, i) => 'call-' + i + '-0'));
      assert.deepEqual(failed(r), steps.map(() => false));
      assert.deepEqual(r.approvals, []);
      assert.match(disk(r, caller), /quoteIndigo\(3, 4, 5, 6\)/);
    }
    assert.deepEqual(flagged(checked), [true, false, true, false, true, false]);
    const output = texts(checked);
    reports(output[0], caller, 3, 20, 'TS2554');
    reports(output[2], 'src/part.ts', 1, 23, 'TS1005');
    reports(output[4], caller, 3, 20, 'TS2554');

    // The native text is an exact prefix, and is all that remains when off.
    assert.deepEqual(flagged(plain), steps.map(() => false));
    assert.deepEqual(portable(output.map(text => text.split(marker)[0])), portable(texts(plain)));
    assert.deepEqual(checked.requests[0].tools.map(t => t.name), plain.requests[0].tools.map(t => t.name));

    if (client === 'SDK') {
      const saved = checked.events.filter(e => e.type === 'tool/result').map(e => e.data.message.content[0].text);
      assert.deepEqual(saved, output);
      assert.deepEqual(portable(metadata(checked)), portable(metadata(plain)));
      assert(!JSON.stringify(metadata(checked)).includes(marker.trim()));
      for (const i of [0, 1, 3, 4, 5]) assert(metadata(checked)[i].diffs.length > 0, 'native diff ' + i);
    }

    const report = latestReport(join(checked.dir, 'home'));
    assert.equal(report.runtime.features.DSH_PRO_EDIT_CHECK, 'on');
    const trace = readFileSync(report.file, 'utf8');
    for (const source of ['quoteIndigo', label, 'units', 'export const']) assert(!trace.includes(source), source);
  });

  test(client + ' keeps failed edits and the read-before-edit policy unchanged', options, async () => {
    const r = await run({ ...on, acp, patch: [{ id: 'fs-observation-policy', disabled: false }], steps: [
      [widen],
      [['read', { file_path: lib }]],
      [edit(lib, 'missing text', 'replacement')],
      [widen],
      // Naming a caller in diagnostics must not count as reading it.
      [edit(caller, 'quoteIndigo(3)', 'quoteIndigo(3, 4)')],
      [patch('*** Update File: ' + caller, '@@', '-export const due = quoteIndigo(3);', '+export const due = quoteIndigo(3, 4);')],
    ] });
    assert.deepEqual(failed(r), [true, false, true, false, true, true]);
    assert.deepEqual(flagged(r), [false, false, false, true, false, false]);
    const output = texts(r);
    for (const i of [0, 4]) assert.match(output[i], /file has not been read/);
    reports(output[3], caller, 3, 20, 'TS2554');
    assert.equal(disk(r, caller), callerText);
    assert.deepEqual(r.approvals, []);
  });
}

test('SDK reports only errors introduced by the current mutation', async () => {
  const r = await run({ ...on, files: { ...files,
    'src/old.ts': "export const first = 1;\nexport const broken: number = 'wrong';\n" }, steps: [
    // Moving an existing error to another line does not make it new.
    [edit('src/old.ts', 'first = 1;', 'first = 1;\nexport const second = 2;')],
    [edit(lib, 'units * 7', 'units * 8')],
    [write('notes.md', 'const (not code;\n')],
    [widen],
    // The caller is still broken, but this edit did not break it.
    [edit(lib, 'units * 8', 'units * rate')],
  ] });
  assert.deepEqual(failed(r), [false, false, false, false, false]);
  assert.deepEqual(flagged(r), [false, false, false, true, false]);
  const block = reports(texts(r)[3], caller, 3, 20, 'TS2554');
  assert.doesNotMatch(block, /old\.ts|TS2322/);
});

test('SDK respects invalid edit-check and independently disabled or invalid path aliases', async () => {
  for (const features of [{ DSH_PRO_EDIT_CHECK: 'true' },{DSH_PRO_TS_PATHS:'off'},{DSH_PRO_TS_PATHS:'bad'}]) {
    const r = await run({ ...base, features, steps: [[widen]] });
    assert.deepEqual(failed(r), [false]);
    assert.deepEqual(flagged(r), [false]);
    assert.equal(reportCount(r),features.DSH_PRO_TS_PATHS ? 1 : 0);
  }
});

function reportCount(r) { return latestReport(join(r.dir,'home')).editCheck.checked; }

test('SDK withholds restricted callers and targets without asking for approval', async () => {
  const r = await run({ ...on, files: { ...files, 'src/denied.ts': callerText, 'src/asked.ts': callerText }, ...plugin([
    "ctx.tools.guard(e=>e.name==='read' && e.arguments.file_path.endsWith('denied.ts') ? 'denied' : undefined);",
    "ctx.on('tools/pre-execute',async(e,next)=>e.name==='read' && e.arguments.file_path.endsWith('asked.ts') ? {kind:'ask'} : next());",
  ].join('\n')), steps: [
    [widen],
    [write('src/denied.ts', 'export const value = (1;\n')],
    [write('src/asked.ts', 'export const value = (1;\n')],
  ] });
  assert.deepEqual(failed(r), [false, false, false]);
  // An incomplete binding graph is not enough to attribute new errors.
  assert.deepEqual(flagged(r), [false, false, false]);
  assert.deepEqual(r.approvals, []);
});

test('SDK preserves downstream redaction and blocking', async () => {
  const r = await run({ ...on, ...plugin([
    "ctx.on('tools/post-execute',async(e,r,next)=>",
    "e.name==='edit' ? {kind:'accept',content:[{type:'text',text:'redacted'}]} :",
    "e.name==='write' ? {kind:'block',feedback:[{type:'text',text:'blocked'}]} : next());",
  ].join('\n')), steps: [[widen], [write('src/part.ts', 'export const part = (1;\n')]] });
  assert.deepEqual(texts(r), ['redacted', 'blocked']);
  assert.deepEqual(failed(r), [false, true]);
});
