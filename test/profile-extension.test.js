import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { roleExtension } from '../examples/role-extension.mjs';
import { extensionPack, extensionStatus } from '../src/profile-extension.js';

const role = {name:'Build guide',instructions:'Check the café example.',preset:'research'};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const approved = bytes => ({DSH_PRO_ROLE_EXTENSIONS:'on',DSH_PRO_ROLE_EXTENSION_SHA256:digest(bytes)});
const untrusted = {code:'untrusted',message:'untrusted'};
const invalid = {code:'invalid_pack',message:'invalid_pack'};

function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-extension-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const path = join(home,'pro','extensions','roles.wasm');
  mkdirSync(dirname(path),{recursive:true});
  const load = (bytes,env = approved(bytes),signal) => {
    writeFileSync(path,bytes);
    return extensionPack(home,signal,env);
  };
  return {home,path,load};
}

test('only an exact launcher approval can start a worker',async t => {
  const {home,load} = fixture(t);
  const bytes = roleExtension(), env = approved(bytes);
  let workers = 0;
  const started = () => workers++;
  process.on('worker',started);
  t.after(() => process.off('worker',started));
  assert.equal(extensionStatus(env),'ready'); // No file yet.
  await assert.rejects(extensionPack(home,undefined,env),untrusted);
  for (const off of [{},Object.create(env),{...env,DSH_PRO_ROLE_EXTENSIONS:'ON'}]) {
    assert.equal(extensionStatus(off),'off');
    await assert.rejects(load(bytes,off),untrusted);
  }
  for (const pin of [undefined,'','a'.repeat(63),'A'.repeat(64),digest(bytes)+'\n',[digest(bytes)]]) {
    const bad = {...env,DSH_PRO_ROLE_EXTENSION_SHA256:pin};
    assert.equal(extensionStatus(bad),'untrusted');
    await assert.rejects(load(bytes,bad),untrusted);
  }
  await assert.rejects(load(roleExtension([role]),env),untrusted);
  await assert.rejects(load(Buffer.alloc(80 * 1024 + 1)),untrusted);
  assert.equal(workers,0);
  const pack = await load(bytes);
  assert.equal(workers,1);
  assert.equal(pack.digest,digest(bytes));
  assert.equal(pack.roles[0].name,'Release notes reviewer');
});

test('default approval is captured at startup and the worker receives only the pinned bytes',async t => {
  const {home,path} = fixture(t);
  const bytes = roleExtension([role]), changed = roleExtension();
  for (const [key,value] of Object.entries(approved(bytes))) {
    const prior = process.env[key];
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
    process.env[key] = value;
  }
  const launcher = await import('../src/profile-extension.js?startup');
  writeFileSync(path,bytes);
  const preview = launcher.extensionPack(home);
  writeFileSync(path,changed);
  Object.assign(process.env,approved(changed));
  assert.deepEqual(await preview,{digest:digest(bytes),roles:[role]});
  await assert.rejects(launcher.extensionPack(home),untrusted);
  writeFileSync(path,bytes);
  assert.deepEqual(await launcher.extensionPack(home),{digest:digest(bytes),roles:[role]});
});

test('rejects aliases and links even when the bytes are approved',async t => {
  const {home,path} = fixture(t);
  const bytes = roleExtension(), env = approved(bytes);
  writeFileSync(path,bytes);
  await assert.rejects(extensionPack('.',undefined,env),untrusted);
  const link = join(home,'alias.wasm');
  linkSync(path,link);
  await assert.rejects(extensionPack(home,undefined,env),untrusted);
  rmSync(link);
  const target = join(home,'moved');
  renameSync(dirname(path),target);
  symlinkSync(target,dirname(path),process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(extensionPack(home,undefined,env),untrusted);
});

// Patch the tiny example in memory. Each fixture gets its own explicit pin.
function replace(bytes,needle,replacement) {
  const find = Buffer.from(needle), index = bytes.indexOf(find);
  assert.notEqual(index,-1);
  return Buffer.concat([bytes.subarray(0,index),Buffer.from(replacement),bytes.subarray(index + find.length)]);
}

function withBody(bytes,ops) {
  const code = bytes.indexOf(Buffer.from([5,...Buffer.from('roles'),0,0,10])) + 8;
  assert.equal(bytes[code],10);
  const end = code + 2 + bytes[code + 1];
  const body = [0,...ops,0x0b];
  return replace(bytes,bytes.subarray(code,end),[10,body.length + 2,1,body.length,...body]);
}

test('runs the function against fresh memory and uses the returned UTF-8 byte count',async t => {
  const {load} = fixture(t);
  const bytes = roleExtension([role]);
  const json = Buffer.from(JSON.stringify({version:1,roles:[role]}));
  // Overwrite the first letter with ASCII 71, then return the length.
  const module = withBody(bytes,[
    0x41,json.indexOf(role.name),0x41,0xc7,0,0x3a,0,0,
    0x41,(json.length & 127) | 128,json.length >>> 7,
  ]);
  assert.deepEqual(await load(module),{digest:digest(module),roles:[{...role,name:'Guild guide'}]});
});

test('refuses imports, expandable or shared memory, loops, traps and invalid lengths',async t => {
  const {load} = fixture(t);
  const bytes = roleExtension();
  for (const bad of [
    Buffer.from('invalid'),
    replace(bytes,[3,2,1,0],[2,7,1,1,109,1,102,0,0,3,2,1,0]),
    replace(bytes,[5,4,1,1,1,1],[5,4,1,1,1,2]),
    replace(bytes,[5,4,1,1,1,1],[5,4,1,3,1,1]),
    withBody(bytes,[0x03,0x40,0x0c,0,0x0b,0x41,0]),
    withBody(bytes,[0x41,1,0x41,0,0x6d]),
    withBody(bytes,[0x41,0]),withBody(bytes,[0x41,0x81,0x80,4]),
  ]) await assert.rejects(load(bad),invalid);
});

test('strictly decodes output and applies the same schema as data packs',async t => {
  const {load} = fixture(t);
  await assert.rejects(load(replace(roleExtension([role]),'Build',[0xff,...Buffer.from('uild')])),invalid);
  await assert.rejects(load(roleExtension([{...role,tools:['shell']}])),invalid);
  const duplicate = roleExtension([{...role,extra1:'read'}]);
  await assert.rejects(load(replace(duplicate,'extra1','preset')),invalid);
});

test('limits concurrency, cancels and releases the worker for a later import',async t => {
  const {home,load} = fixture(t);
  const bytes = roleExtension([role]), env = approved(bytes);
  const controller = new AbortController();
  const pending = load(bytes,env,controller.signal);
  const duplicate = extensionPack(home,undefined,env);
  controller.abort();
  await Promise.all([
    assert.rejects(pending,{code:'unavailable'}),assert.rejects(duplicate,{code:'busy'}),
    assert.rejects(extensionPack(home,controller.signal,env),{code:'unavailable'}),
  ]);
  assert.deepEqual((await load(bytes)).roles,[role]);
});
