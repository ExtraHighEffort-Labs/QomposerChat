import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { inspectRelease, stageRelease } from '../scripts/release-files.js';
import { releaseStore } from '../scripts/releases.js';

const build = '0123456789abcdef';
const base = 'node_modules/@deepseek-ai/dsh-base/';
const stamp = base + 'intelligence/version.js';
const cache = base + 'intelligence/.ts-cache';
const bytecode = cache + '/v24.24.0-x64-964aae3f/cec37fc6';
const manifest = {name:'@deepseek-ai/dsh',version:'0.4.0-rc.1',type:'module',bin:{dsh:'lib/bin.js'}};
const runtime = {
  'package.json':JSON.stringify(manifest),
  'lib/bin.js':'throw Error("must never load bin");',
  [base + 'remote.js']:'throw Error("must never load remote");',
  [stamp]:'export const buildId = "' + build + '";\n',
  '.pro-source':'fixture',
  'node_modules/.bin/demo':'example',
  'lib/assets/data.bin':Buffer.alloc(270000,0xa1),
  'lib/assets/empty':'',
};

async function put(root,name,data) {
  const path = join(root,name);
  await fs.mkdir(dirname(path),{recursive:true});
  await fs.writeFile(path,data);
}

async function fixture(t) {
  const root = await fs.mkdtemp(join(await fs.realpath(tmpdir()),'orbit-stage-'));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const source = join(root,'source copy'), pool = join(root,'pool');
  await fs.mkdir(pool);
  await fs.mkdir(join(source,'empty'),{recursive:true});
  for (const [name,data] of Object.entries(runtime)) await put(source,name,data);
  return {root,source,pool,target:join(pool,build)};
}

test('stamped versions are part of the verified receipt, never executable metadata',async t => {
  const {root,source} = await fixture(t);
  const pool=join(root,'private');
  const store=await releaseStore(pool,{create:true});
  const appVersion='1.2.3-alpha.1+local.04';
  const writeVersion = value => put(source,stamp,runtime[stamp]+'export const appVersion = "'+value+'";\n');
  for (const invalid of ['','v1.2.3','1.0','01.2.3','1.2.3-07','1.2.3-a..b','1.2.3+','1.2.3+bad!',
    '1.2.3"; throw Error("injected','1.2.3+'+'a'.repeat(60)]) {
    await writeVersion(invalid);
    await assert.rejects(store.stage(source),/invalid/);
  }
  assert.deepEqual(await fs.readdir(pool),[]);
  await writeVersion(appVersion);
  const result=await store.stage(source);
  assert.equal(result.appVersion,appVersion);
  assert.deepEqual(store.staged().build,result);
  assert.equal(await store.verify(result),join(pool,build));
  await assert.rejects(store.verify({...result,appVersion:'1.2.4'}),/Invalid local/);
  const {appVersion:ignored,...stripped}=result;
  await assert.rejects(store.verify(stripped),/Invalid local/);
  await writeVersion('1.2.4');
  await assert.rejects(store.stage(source),/changed/);
});

test('active and staged manifests accept legacy and mixed releases but reject extra or malformed fields',async t=>{
  const {root,source}=await fixture(t);
  const pool=join(root,'private');
  const store=await releaseStore(pool,{create:true});
  const legacy=await store.stage(source);
  const {tag}=store.staged();
  assert.equal(Object.hasOwn(legacy,'appVersion'),false);
  store.save({tag,current:legacy,previous:null});
  assert.deepEqual(store.selection().current,legacy);
  assert.equal(await store.verify(legacy),join(pool,build));
  const next={...legacy,build:'b'.repeat(16),appVersion:'0.1.1'};
  store.save({tag,current:next,previous:legacy});
  assert.deepEqual(store.selection(),{version:1,tag,current:next,previous:legacy});
  store.save({tag,current:legacy,previous:next});
  assert.deepEqual(store.selection().previous,next);
  for (const bad of [{...legacy,extra:'other'},{...next,extra:true},{...next,appVersion:null},{...next,appVersion:'bad'}]) {
    await put(pool,'stage.json',JSON.stringify({version:1,tag,build:bad}));
    await put(pool,'active.json',JSON.stringify({version:1,tag,current:legacy,previous:bad}));
    assert.throws(store.staged,/Invalid local/);
    assert.throws(store.selection,/Invalid local/);
  }
});

test('stage copies all immutable content, reuses identical snapshots and never loads modules',async t => {
  const {source,pool,target} = await fixture(t);
  const result = await inspectRelease(source);
  assert.match(result.digest,/^[a-f0-9]{64}$/);
  assert.deepEqual(result,{build,digest:result.digest,files:Object.keys(runtime).length,
    bytes:Object.values(runtime).reduce((sum,data) => sum + Buffer.byteLength(data),0)});
  assert.deepEqual(await stageRelease(source,pool),result);
  assert.deepEqual(await inspectRelease(target),result);
  assert.deepEqual(await fs.readdir(join(target,'empty')),[]);
  for (const [name,data] of Object.entries(runtime)) {
    assert.deepEqual(await fs.readFile(join(target,name)),Buffer.from(data));
  }
  const held = await fs.stat(join(target,stamp),{bigint:true});
  assert.deepEqual(await stageRelease(source,pool),result);
  assert.equal((await fs.stat(join(target,stamp),{bigint:true})).ino,held.ino);
  await put(source,'.pro-source','another');
  assert.notEqual((await inspectRelease(source)).digest,result.digest);
  await assert.rejects(stageRelease(source,pool));
  assert.deepEqual(await inspectRelease(target),result);
  await fs.rename(join(target,'.pro-source'),join(target,'.other'));
  assert.notEqual((await inspectRelease(target)).digest,result.digest);
});

test('only genuine cache paths are omitted, never copied or accepted in a pool copy',async t => {
  const {source,pool,target} = await fixture(t);
  const result = await inspectRelease(source);
  await put(source,bytecode,'cache');
  assert.deepEqual(await stageRelease(source,pool),result);
  await assert.rejects(fs.lstat(join(target,cache)),{code:'ENOENT'});
  await put(source,bytecode,'worker rewrote this');
  assert.deepEqual(await inspectRelease(source),result);
  await put(target,bytecode,'extra');
  await assert.rejects(inspectRelease(target));
  await assert.rejects(stageRelease(source,pool));
  await put(source,'lib/.ts-cache/included','immutable');
  assert.notEqual((await inspectRelease(source)).digest,result.digest);
  await put(source,cache + '/extra.js','unexpected');
  await assert.rejects(inspectRelease(source));
});

test('rejects malformed identity, missing or empty entry points before allocating',async t => {
  const {source,pool} = await fixture(t);
  for (const data of ['{',JSON.stringify({...manifest,version:'0.4.0'}),
    JSON.stringify({...manifest,name:'elsewhere'}),JSON.stringify({...manifest,bin:{dsh:'../lib/bin.js'}})]) {
    await put(source,'package.json',data);
    await assert.rejects(stageRelease(source,pool));
  }
  await put(source,'package.json',runtime['package.json']);
  for (const data of [runtime[stamp] + 'throw Error();',runtime[stamp].replace(build,build.toUpperCase()),
    runtime[stamp].replace(build,'../other'),runtime[stamp].replace(build,build + '0')]) {
    await put(source,stamp,data);
    await assert.rejects(stageRelease(source,pool));
  }
  await put(source,stamp,runtime[stamp]);
  for (const name of ['lib/bin.js',base + 'remote.js',stamp,'package.json']) {
    await fs.unlink(join(source,name));
    await assert.rejects(stageRelease(source,pool));
    await put(source,name,'');
    await assert.rejects(stageRelease(source,pool));
    await put(source,name,runtime[name]);
  }
  assert.deepEqual(await fs.readdir(pool),[]);
});

test('refuses aliases, overlap, missing pools and preexisting incomplete releases',async t => {
  const {root,source,pool,target} = await fixture(t);
  for (const path of ['relative',source + sep,source + sep + '..' + sep + 'source copy',
    source + ':stream','\\\\server\\share','\\\\?\\C:\\device']) {
    await assert.rejects(inspectRelease(path),/Unsafe/);
  }
  await assert.rejects(stageRelease(source,join(root,'absent')));
  await assert.rejects(stageRelease(source,join(source,'empty')));
  await assert.rejects(stageRelease(source,root));
  await put(target,'.keep-existing','original');
  await assert.rejects(stageRelease(source,pool));
  assert.deepEqual(await fs.readdir(target),['.keep-existing']);
  assert.equal(await fs.readFile(join(target,'.keep-existing'),'utf8'),'original');
});

test('rejects hard links, including in the compiler cache',async t => {
  const {source,root,pool} = await fixture(t);
  const external = join(root,'outside');
  await fs.writeFile(external,'private');
  for (const name of ['.hidden',bytecode]) {
    const path = join(source,name);
    await fs.mkdir(dirname(path),{recursive:true});
    await fs.link(external,path);
    await assert.rejects(stageRelease(source,pool));
    await fs.unlink(path);
  }
  assert.deepEqual(await fs.readdir(pool),[]);
});

test('rejects linked ancestors, pool, destination, hidden and cache directories',async t => {
  const {root,source,pool,target} = await fixture(t);
  const alias = join(root,'alias');
  await fs.symlink(root,alias,'junction');
  await assert.rejects(inspectRelease(join(alias,'source copy')));
  await assert.rejects(stageRelease(source,join(alias,'pool')));
  await fs.unlink(alias);
  for (const path of [join(source,'.hidden'),join(source,cache),target]) {
    await fs.symlink(source,path,'junction');
    await assert.rejects(stageRelease(source,pool));
    await fs.unlink(path);
  }
  assert.deepEqual(await fs.readdir(pool),[]);
});

test('rejects source changes during copying and refuses to overwrite a concurrent creation',async t => {
  const {source,pool,target} = await fixture(t);
  const open = fs.open;
  let inject = true;
  t.mock.method(fs,'open',async (path,flags,...args) => {
    if (inject && flags === 'wx') {
      inject = false;
      await put(source,'lib/.late','unexpected');
    }
    return open(path,flags,...args);
  });
  await assert.rejects(stageRelease(source,pool),/changed/);
  assert.equal(inject,false);
  await assert.rejects(fs.lstat(join(target,stamp)),{code:'ENOENT'});
  assert.equal((await stageRelease(source,pool)).build,build,'interrupted staging is retryable');
  const other = await fixture(t);
  const path = join(other.target,'lib/bin.js');
  t.mock.restoreAll();
  t.mock.method(fs,'open',async (file,flags,...args) => {
    if (file.endsWith(join('lib','bin.js')) && flags === 'wx') await put(other.target,'lib/bin.js','existing');
    return open(file,flags,...args);
  });
  await assert.rejects(stageRelease(other.source,other.pool),/changed/);
  assert.equal(await fs.readFile(path,'utf8'),'existing');
});

test('compares staged bytes even if identity, paths, file count and sizes still match',async t => {
  const {source,pool,target} = await fixture(t);
  const open = fs.open;
  t.mock.method(fs,'open',async (path,flags,...args) => {
    if (path.endsWith(join(stamp)) && flags === 'wx') {
      const [tmp] = (await fs.readdir(pool)).filter(name=>name.startsWith('.staging-'));
      await put(join(pool,tmp),'.pro-source','altered');
    }
    return open(path,flags,...args);
  });
  await assert.rejects(stageRelease(source,pool),/changed/);
  await assert.rejects(fs.lstat(target),{code:'ENOENT'});
  t.mock.restoreAll();
  assert.equal((await stageRelease(source,pool)).build,build);
});

test('inspection bounds parallel reads and detects a same-size edit after opening a file',async t => {
  const {source} = await fixture(t);
  for (let i = 0; i < 24; i++) await put(source,'lib/f' + i,'data');
  const open = fs.open;
  let active = 0, peak = 0, edit = false;
  t.mock.method(fs,'open',async (path,...args) => {
    peak = Math.max(peak,++active);
    const file = await open(path,...args);
    if (edit && path === join(source,'lib/f0')) await fs.writeFile(path,'edit');
    active--;
    return file;
  });
  const result = await inspectRelease(source);
  assert.equal(result.files,Object.keys(runtime).length + 24);
  assert(peak >= 8 && peak <= 16);
  edit = true;
  await assert.rejects(inspectRelease(source),/changed/);
});
