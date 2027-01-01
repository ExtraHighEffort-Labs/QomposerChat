// Run with DSH_PRO_OFFLINE=1 after building. No SDK, provider or user workspace.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { harness, runtime } from '../scripts/harness.js';

assert.equal(process.env.DSH_PRO_OFFLINE, '1');
const { resolve } = harness(runtime);
const url = name => pathToFileURL(resolve('@deepseek-ai/' + name)).href;
const search = 'dsh-tool-fs-search';
const baseline = url(search) + '?stock-card';
const toolsUrl = url('dsh-tools');
// Use the same QomposerChat grep, glob, helpers and dependencies. Restore just the upstream card.
const reference = await build({
  entryPoints: [resolve('@deepseek-ai/' + search + '/src/index.ts')],
  write: false, bundle: true, platform: 'node', target: 'node24', format: 'esm', packages: 'external',
  plugins: [{ name: 'stock-card', setup(builder) {
    builder.onLoad({ filter: /[/\\]presentation\.ts$/ }, () => ({
      contents: readFileSync(harness().resolve('@deepseek-ai/' + search + '/src/presentation.ts')), loader: 'ts',
    }));
  } }],
});
// Expose the exact pipeline used by ToolsService for the component measurement.
const hook = registerHooks({ load(id, context, next) {
  if (id === baseline) return { format: 'module', source: reference.outputFiles[0].text, shortCircuit: true };
  const loaded = next(id, context);
  if (id === toolsUrl) loaded.source = Buffer.from(loaded.source).toString() + '\nexport { ToolExecutionPipeline };';
  return loaded;
} });
const [before, after, { ToolsService, ToolExecutionPipeline }] = await Promise.all([
  import(baseline), import(url(search)), import(toolsUrl),
]).finally(() => hook.deregister());
const { Context } = await import(url('cordis'));
const { NativeToolRegistry } = await import(url('dsh-tools/pipeline'));
const { LocalSubprocessRuntime } = await import(url('dsh-subprocess-local'));
const { LocalSpillStore } = await import(url('dsh-spill-local'));
const spill = await import(url('dsh-spill-policy'));
const config = after.Config({ sampleOverCapGlobResults: false });
const maxInlineTokens = 12500; // dsh-base/cordis.patch.yml
const args = { pattern: 'fixture' };
const root = mkdtempSync(join(tmpdir(), 'orbit-card-'));
const contexts = [new Context(), new Context()];
let workspace;

async function arm(mod, ctx) {
  ctx.provide('systemPrompt', { tools() {}, getSectionOrder() { return 0; }, section() { return () => {}; } });
  ctx.provide('workingDirectory', { ensure: () => workspace });
  new ToolsService(ctx);
  ctx.tools.setRoot(new NativeToolRegistry());
  new LocalSubprocessRuntime(ctx);
  const store = new LocalSpillStore(ctx, { root, cleanupPeriodDays: 0 });
  await mod.apply(ctx, config);
  spill.apply(ctx, { maxInlineTokens });
  const grep = ctx.tools.get('grep');
  const pipe = new ToolExecutionPipeline(ctx, ctx.tools);
  let event;
  const agent = { session: { header: { id: 'card' }, append(type, data) {
    if (type === 'tool/result') event = JSON.stringify(data);
    return { seq: 1 };
  } } };
  const exec = { token: {}, definition: grep, name: 'grep', callId: 'test', agent, arguments: args };
  const project = value => pipe.createSuccessResult(exec, grep, value);
  const calls = [{ id: exec.callId, name: 'grep', arguments: JSON.stringify(args) }];
  const saved = [];
  const save = store.saveText.bind(store);
  store.saveText = async input => {
    const ref = await save(input);
    saved.push(ref);
    return ref;
  };
  async function run() {
    saved.length = 0;
    event = undefined;
    const batch = await ctx.tools.execute({ calls, agent, log: { turn: 1, step: 1 }, signal: new AbortController().signal });
    const { result } = batch.results[0];
    if (result.isError) throw Error(result.error.message);
    return { result, event };
  }
  // rg can interleave files differently. Replay its exact order and original spill
  // locators in the other arm, checking the bytes actually saved before comparison.
  async function replay(value, refs) {
    const previous = store.saveText;
    store.saveText = async input => {
      const ref = refs.shift();
      assert.equal(readFileSync(ref.locator, 'utf8'), input.content);
      return ref;
    };
    try { return await pipe.postExecute(exec, project(value)); }
    finally { store.saveText = previous; }
  }
  return { project, card: value => grep.output.presentationMeta(args, value), run, replay, saved };
}

const median = xs => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
async function measure(fns, batch = 1) {
  const samples = [[], []];
  for (let lap = -2; lap < 9; lap++) {
    for (const i of lap % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      for (let j = 0; j < batch; j++) await fns[i]();
      if (lap >= 0) samples[i].push((performance.now() - start) / batch);
    }
  }
  const [beforeMs, afterMs] = samples.map(median);
  return { batch, beforeMs, afterMs, pairedSpeedup: median(samples[0].map((ms, i) => ms / samples[1][i])), samples };
}

const report = { node: process.version, config, maxInlineTokens, cases: [] };
try {
  const arms = await Promise.all([arm(before, contexts[0]), arm(after, contexts[1])]);
  for (const { rows = 250, width, extra = 0, singleFile = false, drops, expectedSpills } of [
    { rows: 25, width: 75, expectedSpills: 0 }, { width: 112 },
    // These paths and 250 lines of width 204 give 65,449 bytes. Pad the first
    // 87, 88 or 89 lines by one byte to exercise the exact cap, +1 and +2.
    { width: 204, extra: 87, drops: 0 }, { width: 204, extra: 88, drops: 0, expectedSpills: 1 },
    { width: 204, extra: 89, drops: 1 }, { width: 205, drops: 1 },
    { width: 207, drops: 3 }, { width: 215, drops: 10 },
    { width: 400 }, { width: 1880, singleFile: true },
    { width: 1880, expectedSpills: 1 }, { width: 2000, expectedSpills: 1 },
    { rows: 251, width: 2400, expectedSpills: 2 },
  ]) {
    const matches = Array.from({ length: rows }, (_, i) => ({
      path: singleFile ? 'one.ts' : 'f' + i + '.ts', lineNumber: singleFile ? i + 1 : 1,
      line: ('fixture ' + i + ' ').padEnd(width + Number(i < extra), 'x'),
    }));
    const fixed = arms.map(a => () => a.project({ matches }));
    const [a, b] = fixed.map(fn => fn());
    assert.equal(JSON.stringify(b), JSON.stringify(a));
    assert(Object.isFrozen(b.meta));
    const entry = { rows, width, extra, singleFile, groups: b.meta.files.length, truncated: b.meta.truncated,
      metaBytes: Buffer.byteLength(JSON.stringify(b.meta)),
      presentationMeta: await measure(arms.map(a => () => a.card({ matches })), width <= 215 ? 12 : 1),
      createSuccessResult: await measure(fixed, width <= 215 ? 6 : 1) };
    if (drops !== undefined) assert.equal(rows - entry.groups, drops);
    if (extra) assert.equal(entry.truncated, extra > 87);
    if (expectedSpills !== undefined) {
      workspace = join(root, rows + '-' + width);
      mkdirSync(workspace);
      const files = new Map(matches.map(m => [m.path, m.line]));
      for (const [path, line] of files) writeFileSync(join(workspace, path), line + '\n');
      entry.localChecks = [];
      for (const [i, current] of arms.entries()) {
        const { result, event } = await current.run();
        assert.equal(result.value.matches.length, rows);
        assert.equal(result.meta.total, rows);
        assert.equal(new Set(result.value.matches.map(m => m.path)).size, rows);
        assert(result.value.matches.every(m => m.line === files.get(basename(m.path))));
        const refs = [...current.saved];
        assert.equal(refs.length, expectedSpills);
        entry.localChecks.push({ matches: result.meta.total, groups: result.meta.files.length, truncated: result.meta.truncated,
          previewBytes: Buffer.byteLength(result.meta.files[0].matches[0].line),
          metaBytes: Buffer.byteLength(JSON.stringify(result.meta)), eventBytes: Buffer.byteLength(event),
          spillBytes: refs.map(ref => ref.bytes) });
        // Compare the flag on this exact replay. At one byte over the cap,
        // changing false to true can fit every group without dropping a file.
        const replay = await arms[1 - i].replay(result.value, refs);
        assert.equal(refs.length, 0);
        assert.equal(JSON.stringify(replay), JSON.stringify(result));
        const recorded = JSON.parse(event);
        assert.deepEqual(recorded.message.content, replay.content);
        assert.deepEqual(recorded.meta, replay.meta);
        assert.deepEqual(before.presentGrepResult(args, replay), after.presentGrepResult(args, result));
      }
      entry.localGrep = await measure(arms.map(a => a.run));
    }
    report.cases.push(entry);
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  try { await Promise.all(contexts.map(ctx => ctx.fiber.dispose())); }
  finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
}
