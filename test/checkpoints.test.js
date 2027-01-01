import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileIdentity, saveCheckpoint, writeRecovery } from '../src/checkpoints.js';
import { checkpoints } from '../scripts/checkpoints.js';

function fixture(t) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-cp-'));
  t.after(() => rmSync(base,{recursive:true,force:true}));
  const root = join(base,'work');
  const home = join(base,'home');
  mkdirSync(root);
  const sessionId = 'private-fixture-session';
  const save = changes => saveCheckpoint({root,home,sessionId,turn:4,changes});
  const path = name => join(root,name);
  const write = (name,value) => writeFileSync(path(name),value);
  const read = name => readFileSync(path(name),'utf8');
  const output = t.mock.method(console,'log',() => {});
  const cli = async (...args) => {
    await checkpoints(args,{home,root});
    return JSON.parse(output.mock.calls.at(-1).arguments[0]);
  };
  const record = id => {
    const dir = join(home,'pro','checkpoints');
    return join(dir,readdirSync(dir)[0],id + '.json');
  };
  return {base,root,home,save,path,write,read,cli,record,sessionId};
}

test('list, show and dry-run are read-only, with opaque IDs and no source or session in output', async t => {
  const {root,home,write,read,save,cli,record,sessionId} = fixture(t);
  assert.deepEqual(await cli('list'),[]);
  assert(!existsSync(home));
  const before = '\ufeffmy draft\r\nλ\r\n', after = 'updated text\n';
  write('one',after);
  const {id} = await save([{file:'one',before,after}]);
  assert.match(id,/^[0-9a-f]{32}$/);
  const data = readFileSync(record(id),'utf8');
  assert(!data.includes(sessionId) && !data.includes(root) && !data.includes(after));
  if (process.platform !== 'win32') assert.equal(statSync(record(id)).mode & 0o777,0o600);
  const list = await cli('list');
  assert.equal(list[0].id,id);
  assert.equal(list[0].turn,4);
  const show = await cli('show',id,'one');
  assert.deepEqual(show.changes,[{file:'one',restore:'edit',beforeBytes:Buffer.byteLength(before),afterBytes:13}]);
  const plan = await cli('restore',id);
  assert.equal(plan.status,'dry-run');
  assert.doesNotMatch(JSON.stringify([list,show,plan]),/my draft|updated text|private-fixture-session/);
  assert.equal(read('one'),after);
  assert.equal((await cli('restore',id,'--apply')).status,'restored');
  assert.equal(read('one'),before);
  await assert.rejects(cli('restore',id,'--apply'),/conflict/);
});

test('grouped edit, creation and deletion restore exact contents and preserve unrelated work', async t => {
  const {root,path,write,read,save,cli} = fixture(t);
  mkdirSync(path('nested'));
  write('nested/edited','longer text');
  write('new','');
  write('untouched','work in progress');
  const {id} = await save([
    {file:'nested/edited',before:'',after:'longer text'},
    {file:'new',before:null,after:''},
    {file:'gone',before:'restored draft',after:null},
  ]);
  assert.equal((await cli('list'))[0].files,3);
  const plan = await cli('restore',id);
  assert.deepEqual(plan.changes.map(e=>e.restore),['edit','remove','recreate']);
  assert(existsSync(path('new')) && !existsSync(path('gone')));
  await cli('restore',id,'--apply');
  assert.equal(read('nested/edited'),'');
  assert.equal(read('gone'),'restored draft');
  assert.equal(read('untouched'),'work in progress');
  assert.deepEqual(readdirSync(root).sort(),['gone','nested','untouched']);
});

test('same-size conflict blocks a group before writing, with explicit single-file restore', async t => {
  const {write,read,save,cli} = fixture(t);
  write('a','v2');
  write('b','v2');
  const {id} = await save(['a','b'].map(file=>({file,before:'v1',after:'v2'})));
  write('b','v3');
  for (const extra of [[],['--apply']]) await assert.rejects(cli('restore',id,...extra),/conflict/);
  assert.equal(read('a'),'v2');
  await cli('restore',id,'a','--apply');
  assert.equal(read('a'),'v1');
  assert.equal(read('b'),'v3');
});

test('fresh CLI process can replay successive mutations in reverse without session state', async t => {
  const {home,root,write,read,save} = fixture(t);
  write('doc','v2');
  const first = await save([{file:'doc',before:'draft',after:'v2'}]);
  write('doc','v3');
  const second = await save([{file:'doc',before:'v2',after:'v3'}]);
  const run = (id,apply) => execFileSync(process.execPath,['--input-type=module','-e',
    "import { checkpoints } from './scripts/checkpoints.js';" +
    (apply ? 'await checkpoints(process.argv.slice(3),{home:process.argv[1],root:process.argv[2]});' : ''),
    home,root,'restore',id,'--apply'],{encoding:'utf8',windowsHide:true});
  assert.equal(run(second.id,false),'');
  assert.equal(read('doc'),'v3');
  assert.equal(JSON.parse(run(second.id,true)).status,'restored');
  assert.equal(read('doc'),'v2');
  assert.equal(JSON.parse(run(first.id,true)).status,'restored');
  assert.equal(read('doc'),'draft');
});

test('preserves recreated deletions, edited creations and even identical replacement files', async t => {
  const {path,write,read,save,cli} = fixture(t);
  write('new','same');
  const {id} = await save([{file:'new',before:null,after:'same'},{file:'gone',before:'old',after:null}]);
  write('gone','mine');
  await assert.rejects(cli('restore',id,'gone','--apply'),/conflict/);
  renameSync(path('new'),path('moved'));
  write('new','same');
  await assert.rejects(cli('restore',id,'new','--apply'),/conflict/);
  write('new','mine');
  await assert.rejects(cli('restore',id,'new','--apply'),/conflict/);
  assert.equal(read('gone'),'mine');
  assert.equal(read('new'),'mine');
});

test('refuses identical replacement edits and accepts only a verified reverse chain',async t=>{
  const {path,write,read,save,cli}=fixture(t);
  write('one','original');
  const create=await save([{file:'one',before:null,after:'original'}]);
  const beforeVersion=fileIdentity(path('one')).version;
  renameSync(path('one'),path('prior'));
  write('one','modified');
  const edit=await save([{file:'one',before:'original',after:'modified',beforeVersion}]);
  await cli('restore',edit.id,'--apply');
  assert.equal(read('one'),'original');
  await cli('restore',create.id,'--apply');
  assert(!existsSync(path('one')));
  write('file','after');
  const record=await save([{file:'file',before:'before',after:'after'}]);
  renameSync(path('file'),path('old'));
  write('file','after');
  await assert.rejects(cli('restore',record.id,'--apply'),/conflict/);
  assert.equal(read('file'),'after');
});

test('interrupted writes stay private and never become ordinary restore targets',async t=>{
  const {root,home,cli}=fixture(t);
  const record=await writeRecovery({home,root,kind:'edit',changes:[{file:'one',before:'draft body'}]});
  const rows=await cli('interrupted');
  assert.equal(rows[0].id,record.id);
  assert.deepEqual(rows[0].files,['one']);
  assert(!JSON.stringify(rows).includes('draft body'));
  assert.deepEqual(await cli('list'),[]);
  await assert.rejects(cli('restore',record.id,'--apply'),/not found/);
  record.discard();
  assert.deepEqual(await cli('interrupted'),[]);
});

test('refuses unsafe names, aliases, unknown images, stale captures and excessive sizes', async t => {
  const {home,root,save,write} = fixture(t);
  const edit = {file:'safe',before:'old',after:'new'};
  write('safe','new');
  for (const file of ['../outside','C:/file','/absolute','a\\b','a//b','x/.','./here','.git/config',
    'file:ads','test.','NUL.txt','x/CON','aux','a\nb','--apply','']) {
    await assert.rejects(save([{...edit,file}]),/Unsafe/);
  }
  for (const changes of [[],[edit,edit],[{...edit,before:undefined}],[{...edit,after:'bad'}],
    [{...edit,before:'\udfff'}],[{...edit,before:'a\0b'}],[{...edit,before:'a'.repeat(2**21)}],
    Array(17).fill(edit)]) await assert.rejects(save(changes));
  await assert.rejects(saveCheckpoint({home:join(root,'private'),root,changes:[edit]}),/Unsafe/);
  assert(!existsSync(home) && !existsSync(join(root,'private')));
});

test('strict arguments, workspace scope and record integrity prevent unintended restore', async t => {
  const {base,home,write,read,save,cli,record} = fixture(t);
  write('file','value');
  const {id} = await save([{file:'file',before:'draft',after:'value'}]);
  const other = join(base,'other');
  mkdirSync(other);
  await assert.rejects(checkpoints(['restore',id,'--apply'],{home,root:other}),/not found/);
  for (const args of [['restore'],['list','--apply'],['show',id,'--apply'],['restore','../' + id,'--apply'],
    ['restore','--apply',id],['restore',id,'--apply','--apply'],['restore',id,'--force'],['restore',id,'no-such-file','--apply']]) {
    await assert.rejects(cli(...args));
  }
  writeFileSync(record(id),readFileSync(record(id),'utf8').replace('draft','wrong'));
  await assert.rejects(cli('restore',id,'--apply'),/Invalid/);
  assert.deepEqual(await cli('list'),[{id,status:'unavailable'}]);
  assert.equal(read('file'),'value');
});

test('refuses hard links and linked workspace or storage directories', async t => {
  const {base,home,save,cli,write,path,record} = fixture(t);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  const edit = {file:'dir/file',before:'past',after:'present'};
  mkdirSync(path('dir'));
  write('dir/file','present');
  const {id} = await save([edit]);
  const outside = join(base,'outside');
  linkSync(path('dir/file'),outside);
  await assert.rejects(save([edit]),/Unsafe/);
  await assert.rejects(cli('restore',id,'--apply'),/Unsafe/);
  assert.equal(readFileSync(outside,'utf8'),'present');
  unlinkSync(outside);
  renameSync(path('dir'),outside);
  symlinkSync(outside,path('dir'),type);
  await assert.rejects(cli('restore',id,'--apply'),/Unsafe/);
  assert.equal(readFileSync(join(outside,'file'),'utf8'),'present');
  unlinkSync(path('dir'));
  renameSync(outside,path('dir'));
  linkSync(record(id),join(base,'duplicate'));
  await assert.rejects(cli('restore',id,'--apply'),/Unsafe/);
  renameSync(join(home,'pro'),outside);
  symlinkSync(outside,join(home,'pro'),type);
  await assert.rejects(save([edit]),/Unsafe/);
  await assert.rejects(cli('show',id),/Unsafe/);
  unlinkSync(join(home,'pro'));
});

test('retention bounds repeated mutations and leaves unrelated data alone', async t => {
  const {home,write,save,cli,record} = fixture(t);
  write('a','after');
  const capture = () => save([{file:'a',before:'before',after:'after'}]);
  const first = await capture();
  const marker = join(record(first.id),'..','unrelated');
  writeFileSync(marker,'keep');
  for (let i=0;i<32;i++) await capture();
  const list = await cli('list');
  assert.equal(new Set(list.map(e=>e.id)).size,32);
  assert(!existsSync(record(first.id)));
  assert.equal(readFileSync(marker,'utf8'),'keep');
  assert.equal(readdirSync(home,{recursive:true}).filter(p=>p.endsWith('.json')).length,32);
});
