import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { run, scratch } from '../bench/harness.js';
import { harness, runtime } from '../scripts/harness.js';
import { latestReport } from '../scripts/report.js';

const load = (name, root = runtime) => import(pathToFileURL(harness(root).resolve('@deepseek-ai/dsh-' + name)));
const values = await load('util-values');
const fsTools = await load('tool-fs');
const tools = await load('tools');
const stock = await load('tools', harness().root);
const file_path = 'rows.json';
const args = { file_path };
const data = 'one\r\ntwo ✓\nthree\n';
const plain = () => [{ number: 1, text: 'one' }];
const output = lines => ({ path: file_path, offset: 1, lines, totalLines: 1 });

// Use the installed reader, batch processor and policy stages. Only the
// filesystem, registry lookup and Cordis hook dispatch are supplied here.
function reader(content = data, emit = () => {}) {
  let read;
  fsTools.apply({
    tools: { register(tool) { read = tool; } }, emit, inject() {},
    fs: {
      readRegular: async path => ({ status: 'file', target: { displayPath: path },
        info: { type: 'file', version: 'fixture' }, content }),
      processPath: target => target.displayPath,
    },
  }, { read: true, readLimit: 2000, readMaxBytes: 51200, readMaxLineLength: 2000, readStreamMinSize: 1024 });
  return read;
}

async function execute(read, { input = args, hooks = {}, signal = new AbortController().signal, observe } = {}) {
  const ctx = {
    tools: { checkGuards() {} }, logger: { warn: assert.fail },
    waterfall: (_, event, ...params) => hooks[event] ? hooks[event](...params) : params.at(-1)(),
    events: { dispatch: () => observe ? [observe] : [] },
  };
  const service = { ctx, selectRoot: () => ({ get: () => read }), callRoot: fn => fn() };
  const calls = [{ type: 'tool-call', id: 'call', name: 'read', arguments: JSON.stringify(input) }];
  const batch = await tools.ToolsService.prototype.execute.call(service, { calls, signal });
  return batch.results[0].result;
}

test('native results share only immutable lines within one read and preserve observations and replay', async () => {
  const observations = [];
  const read = reader(data, (...event) => observations.push(event));
  let observed;
  const result = await execute(read, { observe: (_, value) => { observed = value; } });
  assert.equal(observed, result);
  assert.equal(result.isError, false);
  const { lines } = result.value;
  assert.equal(lines, result.meta.lines);
  assert.notEqual(result.value, result.meta);
  assert.deepEqual(lines.map(r => r.text), ['one', 'two ✓', 'three']);
  assert(Object.isFrozen(lines) && lines.every(Object.isFrozen));
  const json = JSON.stringify(result);
  for (const mutate of [
    () => { lines[0].text = 'edit'; }, () => { lines[1] = {}; }, () => { lines.length = 0; },
    () => { delete lines[2]; }, () => lines.push({}), () => lines.splice(0, 1), () => lines.reverse(),
    () => lines.fill(null), () => lines.copyWithin(1, 0), () => Object.setPrototypeOf(lines, null),
    () => Object.defineProperty(lines[0], 'text', { get: () => 'edit' }),
  ]) assert.throws(mutate, TypeError);
  assert.equal(JSON.stringify(result), json);
  assert.deepEqual(read.presentResult(args, JSON.parse(json)).lines, lines);
  const copy = values.snapshotJsonValue(result);
  assert.notEqual(copy.value.lines, lines);
  assert.notEqual(copy.value.lines[0], lines[0]);
  copy.value.lines[0].text = 'copy';
  assert.equal(lines[0].text, 'one');
  const again = await execute(read);
  assert.deepEqual(again, result);
  assert.notEqual(again.value.lines, lines);
  const range = await execute(read, { input: { ...args, offset: 2, limit: 1 } });
  assert.deepEqual(range.meta.lines, [{ number: 2, text: 'two ✓' }]);
  assert.equal(range.meta.lines, range.value.lines);
  assert.deepEqual(observations.map(([name,, info]) => [name, info.kind]), Array(3).fill(['fs/observed', 'present']));
  assert.deepEqual((await execute(reader(''))).value.lines, []);
});

test('invalid builder inputs keep their original values and go through normal validation', () => {
  for (const [n, text] of [[0, 'x'], [-1, 'x'], [1.5, 'x'], [-0, 'x'], [Infinity, 'x'], [NaN, 'x'],
    [2 ** 54, 'x'], [1, null], [1, 5n], [1, {}], [1, new String('x')]]) {
    const acc = values.createReadLines();
    acc.append(n, text);
    const rows = acc.finish();
    assert(Object.is(rows[0].number, n) && rows[0].text === text);
    assert(!values.isReadLines(rows));
    const schema = reader().output.schema.properties.lines;
    assert.deepEqual(tools.validateJsonSchemaValue(schema, rows), stock.validateJsonSchemaValue(schema, rows));
    rows.splice(0, 1, ...plain());
    assert(!values.isReadLines(acc.finish()));
  }
  const controller = new AbortController();
  const object = { signal: controller.signal, rows: Object.freeze(plain()) };
  values.deepFreeze(object);
  assert(Object.isFrozen(object.rows[0]));
  controller.abort();
  assert(controller.signal.aborted);
});

test('lookalikes, proxies, copied and foreign arrays are detached, including plugin replacements', async () => {
  const read = reader();
  const { lines } = (await execute(read)).value;
  const foreign = runInNewContext('Object.freeze([{number: 1, text: "one"}])');
  for (const candidate of [plain(), Object.freeze(plain()), values.deepFreeze(plain()), foreign,
    lines.slice(), [...lines], structuredClone(lines), JSON.parse(JSON.stringify(lines)), new Proxy(lines, {})]) {
    assert(!values.isReadLines(candidate));
    const copy = values.snapshotResultJson({ lines: candidate });
    assert.notEqual(copy.lines, candidate);
    assert.notEqual(copy.lines[0], candidate[0]);
    const result = await execute(read, { hooks: {
      'tools/post-execute': () => ({ kind: 'accept', value: output(candidate) }),
    } });
    assert.equal(result.isError, false);
    assert.notEqual(result.value.lines, candidate);
    assert.notEqual(result.value.lines, result.meta.lines);
    assert.deepEqual(result.value.lines, copy.lines);
  }
  let gets = 0;
  const row = { number: 1, get text() { gets++; return 'once'; } };
  const custom = { ...read, execute: () => output(Object.freeze([Object.freeze(row)])) };
  const result = await execute(custom);
  assert.equal(gets, 1);
  assert.equal(result.value.lines[0].text, 'once');
  assert.notEqual(result.value.lines, result.meta.lines);
});

test('malformed plugin output is rejected before projection through every replacement path', async () => {
  const read = reader();
  const cycle = plain();
  cycle[0].text = cycle;
  const revoked = Proxy.revocable(plain(), {});
  revoked.revoke();
  const bad = [Array(1), Object.assign(plain(), { extra: true }), Object.assign(plain(), { [Symbol()]: true }),
    Object.defineProperty(plain(), 'hidden', { value: 1 }), new (class extends Array {})(...plain()), cycle,
    revoked.proxy, [{ number: 1, get text() { throw Error('unreadable'); } }], [{ ...plain()[0], extra: 1 }],
    [{ number: -0, text: 'x' }], [{ number: 1.5, text: 'x' }], [{ text: 'x' }], [{ number: 1, text: false }]];
  for (const lines of bad) {
    const value = output(lines);
    for (const result of [
      await execute({ ...read, execute: () => value }),
      await execute(read, { hooks: { 'tools/execute': () => ({ isError: false, value, content: [] }) } }),
      await execute(read, { hooks: { 'tools/post-execute': () => ({ kind: 'accept', value }) } }),
    ]) {
      assert.equal(result.error?.info?.code, 'INVALID_TOOL_OUTPUT');
      assert(!Object.hasOwn(result, 'value') && !Object.hasOwn(result, 'meta'));
    }
  }
});

test('live schema mutations, other schemas and oneOf preserve all native violation paths', async () => {
  const read = reader();
  const result = await execute(read);
  const schema = read.output.schema.properties.lines;
  const check = node => {
    const expected = stock.validateJsonSchemaValue(node, result.value.lines, 'result.lines');
    assert.deepEqual(tools.validateJsonSchemaValue(node, result.value.lines, 'result.lines'), expected);
    return expected;
  };
  assert.deepEqual(check(schema), []);
  schema.items.properties.text.enum = ['one'];
  assert.equal(check(schema).length, 2);
  assert.equal((await execute(read)).error.info.code, 'INVALID_TOOL_OUTPUT');
  delete schema.items.properties.text.enum;
  assert.deepEqual(check(schema), []);
  const hidden = structuredClone(schema);
  Object.defineProperty(hidden.items.properties.number, 'const', { value: 42 });
  const accessor = structuredClone(schema);
  Object.defineProperty(accessor.items.properties, 'text', { get: () => ({ type: 'string', const: 'no' }) });
  const proxy = new Proxy(schema, { get(target, key) {
    return key === 'items' ? { type: 'string' } : target[key];
  } });
  for (const other of [hidden, accessor, proxy, { type: 'array', items: { type: 'string' } },
    { oneOf: [schema, structuredClone(schema)] }, runInNewContext('({type:"array",items:{type:"integer"}})')]) {
    assert(check(other).length);
  }
  const invalid = { ...result.value, path: false, extra: 1 };
  const replaced = await execute(read, { hooks: { 'tools/post-execute': () => ({ kind: 'accept', value: invalid }) } });
  assert.equal(replaced.error.info.code, 'INVALID_TOOL_OUTPUT');
  assert.match(replaced.error.message, /value\.path.*value\.extra/);
});

test('cancellation before dispatch and during a read retains native abort codes and drops output', async () => {
  for (const early of [true, false]) {
    const controller = new AbortController();
    if (early) controller.abort();
    let observed = 0;
    const read = reader(data, () => { observed++; controller.abort(); });
    const result = await execute(read, { signal: controller.signal });
    assert.equal(result.error.info.code, early ? 'ABORTED_BEFORE_DISPATCH' : 'ABORTED');
    assert.equal(observed, early ? 0 : 1);
    assert(!Object.hasOwn(result, 'value') && !Object.hasOwn(result, 'meta'));
  }
});

test('SDK keeps the complete session and a source-free trace across repeated and ranged reads', async t => {
  const dir = scratch();
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const source = Array.from({ length: 100 }, (_, i) => 'private-row-' + i).join('\n');
  const read = ['read', args];
  const r = await run({ pro: true, trace: true, dir, files: { [file_path]: source },
    steps: [[read], [read], [['read', { ...args, offset: 3, limit: 2 }]]] });
  const events = r.events.filter(e => e.type === 'tool/result').map(e => e.data);
  assert.deepEqual(events.map(e => e.meta.lines.length), [100, 100, 2]);
  assert.deepEqual(events[0].meta, events[1].meta);
  assert.deepEqual(events[0].message.content, events[1].message.content);
  assert.equal(events[2].meta.lines[0].text, 'private-row-2');
  const wire = r.requests.at(-1).messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
  assert.match(wire[1].content[0].text, /^Unchanged read of /);
  assert.match(wire[2].content[0].text, /3: private-row-2/);
  const report = latestReport(join(dir, 'home'));
  assert.equal(report.tools.read, 3);
  assert.equal(report.failedTools, 0);
  assert(!readFileSync(report.file, 'utf8').includes('private-row-'));
});
