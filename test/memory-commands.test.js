import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryCommand, parseMemoryArgs, renderMemory } from '../src/memory-commands.js';
import { readMemory, readMemorySnapshot } from '../src/project-memory.js';

function fixture(t) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'orbit-notes-'));
  t.after(() => rmSync(base, { recursive:true, force:true }));
  const scope = { home:join(base, 'home'), root:join(base, 'work') };
  mkdirSync(scope.root);
  mkdirSync(scope.home, { mode:0o700 });
  return { scope, run:args => memoryCommand(args, scope) };
}

test('slash parsing keeps nested quotes, backslashes and literal spacing', () => {
  const text = 'node -e "console.log(\'a b\')" "C:\\my files\\test.js"';
  assert.deepEqual(parseMemoryArgs('  add   command  ' + text + '  '), ['add', 'command', text]);
  assert.deepEqual(parseMemoryArgs('add command echo "a  b"'), ['add', 'command', 'echo "a  b"']);
  assert.throws(() => parseMemoryArgs('clear --confirm\n'), /one line/);
  assert.throws(() => parseMemoryArgs('clear --confirm extra'), /clear --confirm/);
});

test('command spacing survives storage and an outstanding snapshot expires on forget',async t=>{
  const {scope,run}=fixture(t);
  const literal='echo "a  b"';
  await run(parseMemoryArgs('add command '+literal));
  const snapshot=await readMemorySnapshot(scope);
  assert.equal(snapshot.current(),true);
  assert.equal(snapshot.notes[0].text,literal);
  assert((await run(['list'])).includes(literal));
  assert(renderMemory(snapshot.notes).includes(JSON.stringify(literal)));
  await run(['forget',snapshot.notes[0].id]);
  assert.equal(snapshot.current(),false);
});

test('CLI and slash operations share notes and require an exact ID or confirmed clear', async t => {
  const { scope, run } = fixture(t);
  const text = 'node -e "console.log(\'a b\')" "C:\\my files\\test.js"';
  const args = parseMemoryArgs('add command ' + text);
  assert.match(await run(['list']), /no saved/i);
  const reply = await run(args);
  const [note] = await readMemory(scope);
  assert.equal(note.kind, 'command');
  assert.equal(note.text, text);
  assert(reply.includes(note.id));
  assert(!reply.includes(text));
  assert.equal(await run(args), reply);
  await run(['add', 'decision', 'Use', 'ESM']);
  await assert.rejects(run(['clear']), /clear --confirm/);
  await assert.rejects(run(['forget', note.id, '--confirm']), /forget/);
  assert.equal((await readMemory(scope)).length, 2);
  const list = await run(parseMemoryArgs('list'));
  assert(list.includes(note.id) && list.includes(text) && list.includes('decision Use ESM'));
  await run(parseMemoryArgs('forget ' + note.id));
  await assert.rejects(run(['forget', note.id]), /memory list/);
  assert.deepEqual((await readMemory(scope)).map(entry => entry.text), ['Use ESM']);
  await run(parseMemoryArgs('clear --confirm'));
  assert.deepEqual(await readMemory(scope), []);
});

test('malformed commands and unsafe notes do not create records or leak input', async t => {
  const { scope, run } = fixture(t);
  const marker = 'syntheticPrivateValue';
  const rejected = error => error instanceof Error && !error.message.includes(marker) &&
    /memory|note|credentials/i.test(error.message);
  for (const args of [null, [], ['list', marker], [marker], ['add', 'other', marker],
    ['add', 'lesson'], ['add', 'lesson', '   '], ['add', 'lesson', null],
    ['forget'], ['forget', '../' + marker], ['forget', 'abcdef012345', marker],
    ['clear'], ['clear', '--yes'], ['clear', '--confirm', marker],
    ['add', 'convention', 'API_KEY', '=', marker], Array(10000).fill(marker)]) {
    await assert.rejects(run(args), rejected);
  }
  for (const text of ['\n' + marker, marker + '\r', marker + '\u2028', '\x1b[31m' + marker,
    'password=' + marker, 'Authorization: Bearer ' + marker, 'sk-' + marker,
    'https://name:' + marker + '@example.test', marker.repeat(1000), 'é'.repeat(257)]) {
    assert.throws(() => parseMemoryArgs('add lesson ' + text), rejected);
    await assert.rejects(run(['add', 'lesson', text]), rejected);
  }
  assert.deepEqual(await readMemory(scope), []);
  await assert.rejects(memoryCommand(['list'], { ...scope, root:join(scope.root, marker) }), rejected);
});

test('recall accepts an exact byte fit and skips a note one byte too long without clipping', () => {
  const notes = Array.from({ length:5 }, (_, i) => ({
    id:'00000000000' + i, kind:'decision', at:5-i, text:i < 4 ? i + 'é'.repeat(255) : 'z',
  }));
  notes[4].text += 'x'.repeat(2400 - Buffer.byteLength(renderMemory(notes)));
  assert.equal(Buffer.byteLength(renderMemory(notes)), 2400);
  notes[4].text += 'x';
  assert.equal(renderMemory(notes), renderMemory(notes.slice(0, 4)));
});

test('recall quotes command data, labels permissions and skips unsafe or excessive inputs', () => {
  const note = { id:'0123456789ab', kind:'command', text:'echo "run me" && echo done', at:1 };
  const unsafe = [null, { ...note, id:'bad\nid' }, { ...note, kind:'system' },
    ...['', '\nsecret', 'TOKEN=syntheticPrivateValue', 'x'.repeat(10000)].map(text => ({ ...note, text }))];
  for (const notes of [undefined, {}, [], unsafe, Array(10000).fill(note)]) assert.equal(renderMemory(notes), '');
  const output = renderMemory([...unsafe, note]);
  assert.match(output, /saved.*reference only.*commands.*data.*never.*permissions/i);
  assert.deepEqual(output.split('\n').slice(1), ['[0123456789ab] command ' + JSON.stringify(note.text)]);
});

test('recall is deterministic, fair across kinds and bounded by UTF-8 bytes including header', () => {
  const kinds = ['decision', 'convention', 'command', 'lesson'];
  const notes = kinds.flatMap((kind, index) => Array.from({ length:8 }, (_, i) => Object.freeze({
    id:'0000000000' + index + i, kind, text:'sample ' + i + ' ' + '🌐'.repeat(99), at:new Date(i * 1000).toISOString(),
  })));
  const output = renderMemory(Object.freeze(notes));
  assert.equal(renderMemory(notes.toReversed()), output);
  assert(Buffer.byteLength(output) <= 2400);
  const lines = output.split('\n').slice(1);
  assert.equal(lines.length, 5);
  for (const index of kinds.keys()) assert(output.includes('[0000000000' + index + '7]'));
  assert(!output.includes('[000000000000]'));
  for (const line of lines)
    assert(notes.some(note => line === '[' + note.id + '] ' + note.kind + ' ' + JSON.stringify(note.text)));
});

test('recall makes room for other kinds and keeps stable ID order on timestamp ties', () => {
  const notes = [
    { id:'000000000001', kind:'decision', text:'"'.repeat(512), at:4 },
    { id:'000000000002', kind:'command', text:'\\'.repeat(512), at:3 },
    { id:'00000000000b', kind:'command', text:'second', at:2 },
    { id:'00000000000a', kind:'command', text:'first', at:2 },
    { id:'00000000000c', kind:'lesson', text:'é'.repeat(256), at:1 },
  ];
  const output = renderMemory(notes);
  assert.equal(output, renderMemory(notes.toReversed()));
  assert.deepEqual(output.match(/\[\w+\]/g), [
    '[000000000001]', '[00000000000a]', '[00000000000c]', '[00000000000b]',
  ]);
});
