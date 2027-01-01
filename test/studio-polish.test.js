import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtime } from '../scripts/harness.js';
import { browseFolder, destination, folderMatches, suggestions } from '../src/ui/studio-folders.js';
import { activityFor, modelLabel, watchActivity } from '../src/ui/studio-state.js';

const directory = {
  path: 'C:\\Dev',
  entries: [
    { name: 'MyCode', path: 'first' },
    { name: 'Copper', path: 'second' },
    { name: '.config', path: 'third', hidden: true },
  ],
};

test('an exact lookup selects the host directory, with or without a trailing separator', async () => {
  for (const path of ['C:\\Dev', 'C:/Dev/', '/home/', '/']) {
    const signal = new AbortController().signal;
    const calls = [];
    const result = await browseFolder(async (...args) => {
      calls.push(args);
      return directory;
    }, path, signal);
    assert.deepEqual(calls, [[path, signal]]);
    assert.equal(result.directory, directory);
    assert.equal(result.filter, '');
  }
  assert.equal(destination('C:\\', 'Kite'), 'C:\\Kite');
  assert.equal(destination('/home', 'Kite'), '/home/Kite');
  assert.equal(destination('/', 'Kite'), '/Kite');
});

test('parent matches are suggestions only, with prefixes ahead of substrings and hidden folders opt-in', async () => {
  for (const [typed, parent] of [['C:\\Dev\\co', 'C:\\Dev\\'], ['C:/co', 'C:/'], ['/co', '/'],
    ['/tmp/co', '/tmp/'], ['\\\\studio\\share\\co', '\\\\studio\\share\\']]) {
    const seen = [];
    const result = await browseFolder(async (p) => {
      seen.push(p);
      if (p !== parent) throw Error('missing');
      return directory;
    }, typed, new AbortController().signal);
    assert.deepEqual(seen, [typed, parent]);
    assert.equal(result.filter, 'co');
    assert.deepEqual(folderMatches(result, false).map((entry) => entry.path), ['second', 'first']);
    assert.deepEqual(folderMatches(result, true).map((entry) => entry.path), ['second', 'first', 'third']);
  }
  assert.equal(suggestions(directory, 'c:/dev/Co').filter, 'Co');
  assert.equal(suggestions(directory, 'C:\\Development\\Co'), null);
  assert.equal(suggestions(directory, 'C:\\Dev\\'), null);
  assert.equal(suggestions({ path: '/A' }, '/a/x'), null);
});

test('unreadable folders and superseded requests cannot approve a previous parent or a late reply', async () => {
  const signal = new AbortController().signal;
  const list = async (path) => {
    if (path === 'C:\\Dev\\') return directory;
    throw Error('denied');
  };
  for (const path of ['C:\\Dev\\COPPER', 'C:\\missing\\', 'C:\\lost\\path', 'relative', '']) {
    await assert.rejects(browseFolder(list, path, signal), /denied/);
  }
  for (const fail of [true, false]) {
    const controller = new AbortController();
    let calls = 0;
    const pending = browseFolder(async () => {
      calls++;
      if (fail) throw Error('missing');
      return directory;
    }, 'C:\\Dev\\co', controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(calls, 1);
  }
});

test('desk model badge follows the recorded request and never guesses a model from the title', () => {
  const list = { byId: { a: { title: 'Flash', projectionValues: { modelSelection: { next: { model: 'Local 1' } } } } } };
  assert.equal(modelLabel(list, 'a'), 'Local 1');
  assert.equal(modelLabel(list, 'missing'), 'Model unavailable');
  const lastUsed = { model: 'deepseek-v4-pro' };
  list.projectionsBySession = { a: { values: { modelSelection: { lastUsed, next: { model: 'other' } } } } };
  assert.equal(modelLabel(list, 'a'), 'V4 Pro');
  lastUsed.model = 'deepseek-flash';
  assert.equal(modelLabel(list, 'a'), 'Flash');
  lastUsed.model = 'x'.repeat(2048);
  assert(modelLabel(list, 'a').length <= 48);
  lastUsed.model = 'x\ny';
  assert.equal(modelLabel(list, 'a'), 'Model unavailable');
});

test('activity follows deltas and concurrent tools without reading a transcript or subscribing twice', () => {
  const listeners = new Set(), published = [];
  let revision = 0, change = { kind: 'replace', entries: [] };
  const source = {
    getSnapshot: () => ({ change, revision, get entries() { throw Error('no full window'); } }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  function emit(type, data = {}, kind = 'append') {
    revision++;
    change = { kind, entries: [{ event: { type, data } }] };
    listeners.forEach((fn) => fn());
  }
  let off = watchActivity(source, (kind) => published.push(kind));
  for (let i = 0; i < 20; i++) emit('assistant/live-chunk', { chunk: { type: 'reasoning-delta' } });
  emit('assistant/live-chunk', { chunk: { type: 'text-delta' } });
  emit('tool/call', { callId: 'a', name: 'read' });
  emit('tool/call', { callId: 'b', name: 'pwsh' });
  emit('tool/call', { callId: 'old', name: 'write' }, 'prepend');
  emit('tool/result', { message: { source: { callId: 'a' } } });
  assert.deepEqual(published, ['thinking', 'typing', 'reading', 'shell']);
  off();
  off = watchActivity(source, (kind) => published.push(kind));
  assert.equal(listeners.size, 1);
  assert.equal(published.length, 5);
  assert.equal(published.at(-1), 'shell');
  emit('tool/result', { callId: 'b' });
  emit('tool/call', { callId: 'c', name: 'apply_patch' });
  emit('turn/end');
  assert.deepEqual(published.slice(-3), ['unknown', 'typing', 'unknown']);
  off();
  assert.equal(listeners.size, 0);
  assert.deepEqual(['running','approval','question','plan-review','idle','complete','failed','unknown'].map(activityFor),
    ['unknown','waiting','waiting','waiting','idle','complete','failed','unknown']);
});

test('web build includes Studio navigation and the host-backed folder and tooltip controls', () => {
  const root = join(runtime, 'node_modules', '@deepseek-ai');
  const client = readFileSync(join(root, 'dsh-client-ui-workspace', 'lib', 'client.js'), 'utf8');
  for (const binding of ['qc-panel-return','settingsNavigation','pluginNavigation','MCP connectors',
    'schedule/catalog','pluginManager/listBundles','settings/describe','qc-desk-tip','aria-activedescendant']) {
    assert(client.includes(binding), binding);
  }
});
