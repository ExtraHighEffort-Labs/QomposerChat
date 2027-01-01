import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';

const load = root => import(pathToFileURL(harness(root).resolve('@deepseek-ai/dsh-tool-fs-search')));
const [stock, orbit] = await Promise.all([load(), load(runtime)]);

async function tools(search, searchMetaMaxBytes, limit = 250) {
  const registry = {};
  const ctx = { tools: { register(tool) { registry[tool.name] = tool; } }, inject() {}, on() {} };
  await search.apply(ctx, search.Config({
    sampleOverCapGlobResults: true, grepMaxMatches: limit, globMaxResults: limit, searchMetaMaxBytes,
  }));
  return registry;
}

test('grep and glob match upstream at every byte boundary, including the shorter truncated flag', async () => {
  const paths = ['b/é', 'a/😀', 'b/\t"\\', 'c/\ud800'];
  const matches = [0, 1, 0, 2, 3].map((i, j) => ({ path: paths[i], lineNumber: j + 1, line: 'Ω\n\\"\t😀' }));
  const args = { pattern: 'fixture' };
  for (const limit of [3, 5]) {
    // The smaller limit exercises cards already truncated by match retention and glob sampling.
    const cases = [['grep', { matches }], ['glob', { paths, root: '.' }],
      ['grep', { matches: [] }], ['glob', { paths: [], root: '.' }]];
    const full = await tools(stock, stock.SEARCH_META_MAX_BYTES, limit);
    const bytes = cases.map(([name, value]) =>
      Buffer.byteLength(JSON.stringify(full[name].output.presentationMeta(args, value))));
    for (let cap = 1; cap <= Math.max(...bytes) + 1; cap++) {
      const [before, after] = await Promise.all([tools(stock, cap, limit), tools(orbit, cap, limit)]);
      for (const [name, value] of cases) {
        const project = registry => JSON.stringify(registry[name].output.presentationMeta(args, value));
        assert.equal(project(after), project(before), name + ' cap=' + cap + ' limit=' + limit);
      }
    }
  }
});

test('a 65,537-byte grep card fits all 250 groups by changing only the flag', async () => {
  const matches = Array.from({ length: 250 }, (_, i) => ({
    path: 'f' + i + '.ts', lineNumber: 1, line: 'x'.repeat(i < 88 ? 205 : 204),
  }));
  const project = async (mod, cap) => (await tools(mod, cap)).grep.output.presentationMeta({}, { matches });
  const full = await project(stock, 65537);
  assert.equal(Buffer.byteLength(JSON.stringify(full)), 65537);
  assert.equal(full.truncated, false);
  const card = await project(orbit, orbit.SEARCH_META_MAX_BYTES);
  assert.equal(Buffer.byteLength(JSON.stringify(card)), 65536);
  assert.deepEqual(card, { ...full, truncated: true });
});

test('an oversized first group or path stays intact even when nothing fits', async () => {
  const { grep, glob } = await tools(orbit, 1);
  const matches = Array.from({ length: 40 }, (_, i) => ({ path: 'a', lineNumber: i + 1, line: 'x'.repeat(1880) }));
  const path = 'a/😀'.repeat(500);
  for (const extra of [false, true]) {
    const files = extra ? [...matches, { ...matches[0], path: 'b' }] : matches;
    const meta = grep.output.presentationMeta({}, { matches: files });
    assert.deepEqual(meta, { shape: 'matches', truncated: true, total: files.length,
      files: [{ path: 'a', matches: matches.map(({ line, lineNumber }) => ({ line, lineNumber })) }] });
    const paths = extra ? [path, 'b'] : [path];
    assert.deepEqual(glob.output.presentationMeta({}, { paths, root: '.' }),
      { shape: 'paths', truncated: true, total: paths.length, paths: [path] });
  }
});

test('a fitting card is measured once and a broad search never reserializes shrinking cards', async t => {
  const { grep } = await tools(orbit, orbit.SEARCH_META_MAX_BYTES);
  const matches = Array.from({ length: 250 }, (_, i) => ({ path: String(i), lineNumber: 1, line: 'x'.repeat(1880) }));
  const stringify = t.mock.method(JSON, 'stringify');
  grep.output.presentationMeta({}, { matches: matches.slice(0, 3) });
  assert.equal(stringify.mock.callCount(), 1);
  stringify.mock.resetCalls();
  const meta = grep.output.presentationMeta({}, { matches });
  assert(meta.truncated && meta.files.length > 1);
  // One full card, the empty envelope, retained groups and the first group that did not fit.
  assert(stringify.mock.callCount() <= meta.files.length + 3);
});
