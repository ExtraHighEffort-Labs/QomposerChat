import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { projectPack } from '../src/profile-project.js';

const allow = () => true;
const authorize = async () => allow;
const invalid = {code:'invalid_pack',message:'invalid_pack'};
const denied = {code:'permission_denied',message:'permission_denied'};
const aborted = {code:'unavailable',message:'unavailable'};
const roles = [{name:'Résumé reviewer',instructions:'Review the summary.',preset:'read'}];
const pack = JSON.stringify({version:1,roles});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const windows = process.platform === 'win32';

function fixture(t) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-pack-'));
  t.after(() => rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const root = join(base,'source project');
  const dir = join(root,'.orbit');
  const path = join(dir,'roles.json');
  mkdirSync(dir,{recursive:true});
  writeFileSync(path,pack);
  return {base,root,dir,path};
}

test('only reads the fixed project path and hashes the original bytes on every request',async t => {
  const {root,path} = fixture(t);
  const example = readFileSync(new URL('../examples/roles.json',import.meta.url));
  writeFileSync(path,example);
  const requests = [];
  const grant = async file => { requests.push(file); return allow; };
  const expected = JSON.parse(example).roles;
  const preview = await projectPack(root,grant,t.signal);
  assert.deepEqual(preview,{digest:sha256(example),roles:expected});
  preview.roles[0].instructions = 'Changed in the caller';
  const next = JSON.stringify({version:1,roles:expected}) + '\r\n';
  writeFileSync(path,next);
  assert.deepEqual(await projectPack(root,grant,t.signal),{digest:sha256(next),roles:expected});
  assert.notEqual(sha256(next),preview.digest);
  assert.deepEqual(requests,[path,path]);
  renameSync(path,join(root,'roles.json'));
  await assert.rejects(projectPack(root,grant),invalid);
});

test('requires an explicit synchronous guard before reading and again before release',async t => {
  const {root,path} = fixture(t);
  const throws = () => { throw Object.assign(Error('private details'),{code:'private'}); };
  writeFileSync(path,'malformed JSON');
  const guards = [null,false,() => false,() => 1,async () => true,async () => throws(),throws];
  for (const grant of [undefined,allow,throws,async () => throws(),...guards.map(guard => async () => guard)]) {
    await assert.rejects(projectPack(root,grant),denied);
  }
  writeFileSync(path,pack);
  let checks = 0;
  await assert.rejects(projectPack(root,async () => () => ++checks === 1),denied);
  assert.equal(checks,2);
});

test('cancellation stops pending authorization and suppresses late results and private reasons',async t => {
  const {root} = fixture(t);
  const stop = new AbortController();
  const pending = Promise.withResolvers();
  const result = projectPack(root,() => pending.promise,stop.signal);
  stop.abort(Error('private details'));
  await assert.rejects(result,aborted);
  pending.resolve(allow);
  let called = false;
  await assert.rejects(projectPack(root,() => { called = true; return allow; },stop.signal),aborted);
  assert.equal(called,false);
  const late = new AbortController();
  let checks = 0;
  await assert.rejects(projectPack(root,async () => () => {
    if (++checks === 2) late.abort();
    return true;
  },late.signal),aborted);
});

test('enforces 64 KiB in bytes, fatal UTF-8 and strict data-only JSON',async t => {
  const {root,path} = fixture(t);
  const full = pack + ' '.repeat(65536 - Buffer.byteLength(pack));
  writeFileSync(path,full);
  assert.deepEqual(await projectPack(root,authorize),{digest:sha256(full),roles});
  const malformed = Buffer.from(pack);
  malformed[malformed.indexOf('Review')] = 0xff;
  for (const data of ['',full+' ',malformed,'{"private details":',
    pack.replace('"version":1','"version":1,"version":1'),
    JSON.stringify({version:1,roles:[{...roles[0],command:'private details'}]})]) {
    writeFileSync(path,data);
    await assert.rejects(projectPack(root,authorize),invalid);
  }
});

test('refuses relative, noncanonical and linked roots, including directory junctions',async t => {
  const {root,base,dir} = fixture(t);
  const alias = join(base,'alias');
  symlinkSync(root,alias,windows ? 'junction' : 'dir');
  for (const candidate of ['.',root+sep+'.',dir+sep+'..',alias])
    await assert.rejects(projectPack(candidate,authorize),invalid);
  const moved = join(base,'moved');
  renameSync(dir,moved);
  symlinkSync(moved,dir,windows ? 'junction' : 'dir');
  await assert.rejects(projectPack(root,authorize),invalid);
});

test('refuses hard links and non-regular files',async t => {
  const {base,root,path} = fixture(t);
  linkSync(path,join(base,'other.json'));
  await assert.rejects(projectPack(root,authorize),invalid);
  unlinkSync(path);
  mkdirSync(path);
  await assert.rejects(projectPack(root,authorize),invalid);
});

test('refuses a linked pack entry before authorizing the read',async t => {
  const {base,root,path} = fixture(t);
  const other = join(base,'other.json');
  renameSync(path,other);
  try { symlinkSync(other,path,'file'); }
  catch (error) {
    if (!windows || error.code!=='EPERM') throw error;
    // Without file-symlink privileges, put a real NTFS junction directly
    // at the file slot. The earlier directory test covers its ancestors.
    const target = join(base,'other');
    mkdirSync(target);
    renameSync(other,join(target,'roles.json'));
    symlinkSync(target,path,'junction');
    t.diagnostic('Windows denied file symlinks. Used a junction at roles.json.');
  }
  assert(lstatSync(path).isSymbolicLink());
  let called=false;
  await assert.rejects(projectPack(root,async()=>{called=true;return allow;}),invalid);
  assert.equal(called,false);
});

test('authorization cannot transfer to a replacement workspace, parent or identical file',async t => {
  for (const target of ['root','dir','path']) {
    const scope = fixture(t);
    const {base,root,dir,path} = scope;
    const moved = join(base,'moved');
    await assert.rejects(projectPack(root,async () => {
      renameSync(scope[target],moved);
      if (target === 'path') writeFileSync(path,pack);
      else {
        mkdirSync(scope[target]);
        if (target === 'root') renameSync(join(moved,'.orbit'),dir);
        else renameSync(join(moved,'roles.json'),path);
      }
      return allow;
    }),invalid);
    assert.deepEqual((await projectPack(root,authorize)).roles,roles);
  }
});

test('a change during the final permission check invalidates the read',async t => {
  const {root,path} = fixture(t);
  let checks = 0;
  await assert.rejects(projectPack(root,async () => () => {
    if (++checks === 2) writeFileSync(path,pack+' ');
    return true;
  }),invalid);
  assert.equal(checks,2);
});
