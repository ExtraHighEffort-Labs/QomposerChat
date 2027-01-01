import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';

const norm = path => path.replaceAll('\\', '/');
const toolResult = (r, step = 1, id = 'call-0-0') =>
  r.requests[step].messages.at(-1).content.find(b => b.type === 'tool_result' && b.tool_use_id === id);
const wireText = (r, step = 1, id = 'call-0-0') => toolResult(r, step, id).content[0].text;
const globTool = r => r.requests[0].tools.find(t => t.name === 'glob');
const firstCard = r => r.events.find(e => e.type === 'tool/result')?.data;
const glob = (pattern, extra) => ['glob', { pattern, ...extra }];
const lines = text => text.split(/\r?\n/).filter(Boolean).map(norm);
const sortedLines = text => lines(text).sort();

function bodyAndFooter(text) {
  const cut = text.indexOf('\n\n(');
  assert(cut !== -1, 'expected capped glob footer in:\n' + text);
  return { body: lines(text.slice(0, cut)), footer: text.slice(cut + 2) };
}

function readSpill(footer) {
  const match = footer.match(/Full sorted result stored at: (.+?)\. Use read/);
  assert(match, 'expected spill locator in footer: ' + footer);
  assert(existsSync(match[1]), 'expected spill file to exist: ' + match[1]);
  return lines(readFileSync(match[1], 'utf8'));
}

function overCapFixture() {
  const files = {};
  const ordered = [];
  for (let i = 1; i <= 8; i += 1) {
    const file = `alpha/a0${i}.ts`;
    files[file] = `export const a = ${i};\n`;
    ordered.push(file);
  }
  for (const file of ['beta/b01.ts', 'beta/b02.ts', 'gamma/g01.ts', 'gamma/g02.ts']) {
    files[file] = `export const x = '${file}';\n`;
    ordered.push(file);
  }
  const excluded = ['dist/ignored.ts', 'node_modules/pkg/ignored.ts', '.next/ignored.ts'];
  for (const file of excluded) {
    files[file] = `export const ignored = '${file}';\n`;
    ordered.push(file);
  }
  const baseMs = Date.parse('2026-01-02T00:00:00.000Z');
  const beforeReply = (index, _body, dir) => {
    if (index !== 0) return;
    ordered.forEach((file, offset) => {
      const time = new Date(baseMs + offset * 2000);
      utimesSync(join(dir, 'workspace', file), time, time);
    });
  };
  return { files, ordered, source: ordered.slice(0, 12), excluded, beforeReply };
}

const overCapPatch = [{ id: 'tool-fs-search', config: { sampleOverCapGlobResults: false, globMaxResults: 6 } }];

for (const client of ['SDK', 'ACP']) {
  const acp = client === 'ACP' ? process.env.DSH_BENCH_ACP : undefined;
  const skip = client === 'ACP' && !process.env.DSH_BENCH_ACP;

  test(client + ' excludes common build and dependency dirs while preserving hidden and same-name files', { skip }, async () => {
    const files = {
      'src/index.ts': 'export const ok = 1;\n',
      'src/build': 'not a directory\n',
      'my-dist/keep.ts': 'export const keep = 1;\n',
      '.hidden': 'fixture\n',
      '.github/workflows/ci.yml': 'name: ci\n',
      '.vscode/settings.json': '{}\n',
      'node_modules/pkg/index.js': 'module.exports = 1;\n',
      'dist/bundle.js': 'console.log(1);\n',
      'build/out.js': 'console.log(2);\n',
      'out/main.js': 'console.log(3);\n',
      'coverage/lcov.info': 'TN:\n',
      'target/debug/app': 'bin\n',
      'vendor/lib.php': '<?php\n',
      'generated/types.ts': 'export type T = 1;\n',
      '__generated__/schema.ts': 'export type S = 1;\n',
      '__pycache__/mod.pyc': 'pyc\n',
      '.next/server/page.js': 'page\n',
      '.venv/lib/site.py': 'x = 1\n',
    };
    const r = await run({ pro: true, acp, files, steps: [[glob('**/*')]] });
    assert.match(globTool(r).description, /skipping common build\/dependency directories/);
    assert.match(globTool(r).description, /sampled across top-level entries/);
    assert(!toolResult(r).is_error);
    const expected = ['.github/workflows/ci.yml', '.hidden', '.vscode/settings.json', 'my-dist/keep.ts', 'src/build', 'src/index.ts'];
    assert.deepEqual(sortedLines(wireText(r)), expected);
    if (client === 'SDK') {
      const card = firstCard(r);
      assert.equal(card.meta.shape, 'paths');
      assert.equal(card.meta.truncated, false);
      assert.equal(card.meta.total, expected.length);
      assert.deepEqual(card.meta.paths.map(norm).sort(), expected);
    }
  });

  test(client + ' allows explicitly targeted excluded directories by path or pattern', { skip }, async () => {
    const dir = scratch();
    const files = {
      'src/index.ts': 'export const ok = 1;\n',
      'src/dist/nested.js': 'console.log(1);\n',
      'dist/bundle.js': 'console.log(2);\n',
      'dist/node_modules/inner/index.js': 'module.exports = 1;\n',
      'node_modules/pkg/index.js': 'module.exports = 2;\n',
      '.next/server/page.js': 'page\n',
    };
    const r = await run({
      dir,
      pro: true,
      acp,
      files,
      steps: [[
        glob('**/*', { path: 'dist' }),
        glob('**/*', { path: 'src/dist' }),
        glob('{src,dist}/**/*'),
        glob('.next/**/*'),
        glob('**/*', { path: 'node_modules' }),
        glob('**/*', { path: join(dir, 'workspace', 'dist') }),
      ]],
    });
    assert.deepEqual(sortedLines(wireText(r, 1, 'call-0-0')), ['dist/bundle.js']);
    assert.deepEqual(sortedLines(wireText(r, 1, 'call-0-1')), ['src/dist/nested.js']);
    assert.deepEqual(sortedLines(wireText(r, 1, 'call-0-2')), ['dist/bundle.js', 'src/dist/nested.js', 'src/index.ts']);
    assert.deepEqual(sortedLines(wireText(r, 1, 'call-0-3')), ['.next/server/page.js']);
    assert.deepEqual(sortedLines(wireText(r, 1, 'call-0-4')), ['node_modules/pkg/index.js']);
    assert.deepEqual(sortedLines(wireText(r, 1, 'call-0-5')), ['dist/bundle.js']);
  });

  test(client + ' samples over-cap results across top-level entries while preserving full spill and card', { skip }, async () => {
    const fixture = overCapFixture();
    const r = await run({
      pro: true,
      acp,
      patch: overCapPatch,
      files: fixture.files,
      beforeReply: fixture.beforeReply,
      steps: [[glob('**/*.ts')]],
    });
    const { body, footer } = bodyAndFooter(wireText(r));
    const expectedSample = ['alpha/a01.ts', 'alpha/a02.ts', 'beta/b01.ts', 'beta/b02.ts', 'gamma/g01.ts', 'gamma/g02.ts'];
    assert.deepEqual(body, expectedSample);
    assert.match(footer, /Showing 6 of 12 paths, sampled across 3 of the 3 top-level entries this pattern matched instead of taken in modification-time order\./);
    assert.deepEqual(readSpill(footer), fixture.source);
    if (client === 'SDK') {
      const card = firstCard(r);
      assert.equal(card.meta.shape, 'paths');
      assert.equal(card.meta.truncated, true);
      assert.equal(card.meta.total, 12);
      assert.deepEqual(card.meta.paths.map(norm), expectedSample);
    }
  });

  test(client + ' preserves original exclusions, mtime head, description and card when DSH_PRO_GLOB is off', { skip }, async () => {
    const fixture = overCapFixture();
    const r = await run({
      pro: true,
      features: { DSH_PRO_GLOB: 'off' },
      acp,
      patch: overCapPatch,
      files: fixture.files,
      beforeReply: fixture.beforeReply,
      steps: [[glob('**/*')]],
    });
    assert.doesNotMatch(globTool(r).description, /skipping common build\/dependency/);
    assert.match(globTool(r).description, /keeps the first paths/);
    const { body, footer } = bodyAndFooter(wireText(r));
    const expectedHead = fixture.ordered.slice(0, 6);
    assert.deepEqual(body, expectedHead);
    assert.doesNotMatch(footer, /sampled across/);
    assert.match(footer, /Showing 6 of 15 paths\. Full sorted result stored at:/);
    assert.deepEqual(readSpill(footer), fixture.ordered);
    if (client === 'SDK') {
      const card = firstCard(r);
      assert.equal(card.meta.shape, 'paths');
      assert.equal(card.meta.truncated, true);
      assert.equal(card.meta.total, 15);
      assert.deepEqual(card.meta.paths.map(norm), expectedHead);
    }
  });
}

test('invalid DSH_PRO_GLOB values leave original glob behavior unchanged', async () => {
  const files = {
    'src/index.ts': 'export const ok = 1;\n',
    'dist/bundle.js': 'console.log(1);\n',
    'node_modules/pkg/index.js': 'module.exports = 1;\n',
  };
  for (const features of [{ DSH_PRO_GLOB: 'true' }, { DSH_PRO_GLOB: 'ON' }]) {
    const r = await run({ pro: true, features, files, steps: [[glob('**/*')]] });
    assert.doesNotMatch(globTool(r).description, /skipping common build\/dependency/);
    assert.deepEqual(sortedLines(wireText(r)), ['dist/bundle.js', 'node_modules/pkg/index.js', 'src/index.ts']);
  }
});

test('over-cap sampling reports Narrow path hint when top-level entries exceed the cap', async () => {
  const files = { 'd1/a.ts': '1', 'd2/a.ts': '2', 'd3/a.ts': '3', 'd4/a.ts': '4', 'd4/b.ts': '5' };
  const r = await run({
    pro: true,
    features: { DSH_PRO_GLOB: 'on' },
    patch: [{ id: 'tool-fs-search', config: { sampleOverCapGlobResults: false, globMaxResults: 3 } }],
    files,
    steps: [[glob('**/*.ts')]],
  });
  const { body, footer } = bodyAndFooter(wireText(r));
  assert.equal(body.length, 3);
  assert.match(footer, /Showing 3 of 5 paths, sampled across 3 of the 4 top-level entries this pattern matched instead of taken in modification-time order\. Narrow path to inspect a specific subtree\./);
  assert.deepEqual(readSpill(footer).sort(), Object.keys(files));
});
