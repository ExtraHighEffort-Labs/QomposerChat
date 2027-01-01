import test from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync,
  unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { promisify } from 'node:util';
import { normalizeNote, readMemory, readMemorySnapshot, updateMemory } from '../src/project-memory.js';

const windows = process.platform === 'win32';
const generic = {message:'Invalid project memory'};
const add = (text,kind = 'lesson') => ({action:'add',kind,text});
const clear = {action:'clear'};

function fixture(t) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-mem-'));
  t.after(() => rmSync(base,{recursive:true,force:true}));
  const root = join(base,'work'), home = join(base,'home');
  mkdirSync(root);
  const dir = join(home,'pro','memory');
  const path = () => join(dir,readdirSync(dir).find(name => name.endsWith('.json')));
  const read = () => readMemory({home,root});
  const update = op => updateMemory({home,root},op);
  return {base,home,root,dir,path,read,update};
}

test('empty reads leave no files, explicit notes retain insertion order and stable IDs', async t => {
  const {root,home,dir,path,read,update} = fixture(t);
  writeFileSync(join(root,'README.md'),'unrelated workspace material');
  assert.deepEqual(await read(),[]);
  assert(!existsSync(home));
  const [first] = await update(add('  Use   cafe\u0301  ','decision'));
  assert.deepEqual(Object.keys(first),['id','kind','text','at']);
  assert.equal(first.text,'Use café');
  assert.match(first.id,/^[a-f0-9]{12}$/);
  assert.equal(new Date(first.at).toISOString(),first.at);
  const before = statSync(path(),{bigint:true}).ino;
  assert.deepEqual(await update(add('Use café','decision')),[first]);
  assert.equal(statSync(path(),{bigint:true}).ino,before);
  await update(add('Use café','convention'));
  await update(add('npm test','command'));
  const notes = await update(add('Keep fixtures isolated'));
  assert.deepEqual(notes.map(n => n.kind),['decision','convention','command','lesson']);
  assert.deepEqual(await read(),notes);
  assert.deepEqual(notes[0],first);
  assert.equal(new Set(notes.map(n => n.id)).size,4);
  assert.deepEqual(readdirSync(root),['README.md']);
  assert.equal(readdirSync(dir).length,1);
  assert(!readFileSync(path(),'utf8').includes('unrelated workspace material'));
  const forget = {action:'forget',id:notes[1].id};
  assert.deepEqual(await update(forget),[first,...notes.slice(2)]);
  await assert.rejects(update(forget),generic);
  assert.deepEqual(await update(clear),[]);
  assert.deepEqual(await read(),[]);
  assert(!readFileSync(path(),'utf8').includes('Use café'));
});

test('rejects malformed notes and common credentials before touching storage without echoing input', async t => {
  const {home,update} = fixture(t);
  assert.equal(normalizeNote('🙂'.repeat(128)),'🙂'.repeat(128));
  for (const text of [null,42,{},'','   ','🙂'.repeat(129),'x'.repeat(513),'x\0','x\n','a\rb',
    'x\t','a\u0085b','a\u2028b','a\u2029b','a\u202eb','a\u200bb','\udfff','sk-proj-example123',
    'GITHUB_TOKEN=neverprint','"apiKey": "neverprint"','--password neverprint','Bearer neverprint',
    'access token neverprint','API key is neverprint','hf_neverprint',
    'ghp_example123','github_pat_example123','xoxb-example123','AKIA1234567890EXAMPLE',
    '-----BEGIN OPENSSH PRIVATE KEY-----','eyJxyz.abc.def','https://host/login?next=neverprint',
    'https://host/oauth/callback?code=neverprint','https://user:neverprint@host/']) {
    assert.throws(() => normalizeNote(text),generic);
    await assert.rejects(update(add(text)),generic);
  }
  for (const op of [null,[],{},add('ok','other'),add('ok','Decision'),{action:'forget',id:'../invalid'},
    {action:'forget',id:'123ABC123DEF'},{...clear,id:'123456789abc'},{...add('ok'),at:1},
    {...add('ok'),id:'123456789abc'},{action:'import',text:'no'}]) await assert.rejects(update(op),generic);
  assert(!existsSync(home));
});

test('32 notes fit at maximum escaped size, duplicates are idempotent and overflow preserves all notes', async t => {
  const {update,read} = fixture(t);
  const text = i => String(i).padStart(2,'0') + '"'.repeat(510);
  for (let i=0; i<32; i++) await update(add(text(i)));
  const full = await read();
  assert.equal(full.length,32);
  assert.deepEqual(await update(add(text(0))),full);
  await assert.rejects(update(add('overflow')),generic);
  assert.deepEqual(await read(),full);
});

test('workspace path and directory identity both scope notes, including after replacement', async t => {
  const {base,root,home,read,update} = fixture(t);
  const original = await update(add('original'));
  const moved = join(base,'moved');
  renameSync(root,moved);
  mkdirSync(root);
  assert.deepEqual(await readMemory({home,root:moved}),[]);
  assert.deepEqual(await read(),[]);
  await update(add('new directory'));
  renameSync(root,join(base,'new'));
  renameSync(moved,root);
  assert.deepEqual(await read(),original);
});

test('a repeated Windows recall miss avoids both ACL work and child lookups, never owner checks', {skip:!windows}, async t => {
  const {base,home,root,dir,read,update} = fixture(t);
  const other = join(base,'other');
  mkdirSync(other);
  await updateMemory({home,root:other},add('separate project'));
  let checks = 0, lookups = 0, authorizations = 0;
  const spawn = ChildProcess.prototype.spawn;
  t.mock.method(ChildProcess.prototype,'spawn',function(options) {
    if (options.file.toLowerCase().endsWith('icacls.exe')) checks++;
    return spawn.call(this,options);
  });
  const stat = fs.lstatSync;
  const mock = t.mock.method(fs,'lstatSync',(file,...args) => {
    if (typeof file === 'string' && file.startsWith(dir+'\\')) lookups++;
    return stat(file,...args);
  });
  syncBuiltinESMExports();
  try {
    const recall = () => readMemorySnapshot({home,root},() => { authorizations++; return () => true; });
    for (let i=0; i<3; i++) {
      const snapshot = await recall();
      assert.deepEqual(snapshot.notes,[]);
      assert.equal(snapshot.current(),false);
    }
    assert.deepEqual([checks,lookups,authorizations],[1,1,0]);
    assert.deepEqual(await read(),[]);
    assert.deepEqual([checks,lookups,authorizations],[2,2,0]);
    const notes = await update(add('here'));
    checks = 0;
    for (let i=0; i<2; i++) {
      const snapshot = await recall();
      assert.deepEqual(snapshot.notes,notes);
      assert(snapshot.current());
    }
    assert.deepEqual([checks,authorizations],[4,2]);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});

test('a warm miss never crosses a redirected or newly public memory directory', async t => {
  const {base,home,root,dir} = fixture(t);
  const other = join(base,'other'), moved = join(base,'moved');
  mkdirSync(other);
  await updateMemory({home,root:other},add('different workspace'));
  const recall = () => readMemorySnapshot({home,root},() => assert.fail('no note here'));
  assert.deepEqual((await recall()).notes,[]);
  renameSync(dir,moved);
  symlinkSync(moved,dir,windows ? 'junction' : 'dir');
  try { await assert.rejects(recall(),generic); }
  finally { unlinkSync(dir); renameSync(moved,dir); }
  assert.deepEqual((await recall()).notes,[]);
  if (windows) await promisify(execFile)(join(process.env.SystemRoot,'System32','icacls.exe'),
    [dir,'/grant','*S-1-1-0:R','/Q'],{windowsHide:true});
  else chmodSync(dir,0o755);
  await assert.rejects(recall(),generic);
});

test('only an absent record can skip recall, and later denials or changes invalidate a positive snapshot', async t => {
  const {base,home,root,update} = fixture(t);
  const other = join(base,'other');
  mkdirSync(other);
  const notes = await update(add('this workspace'));
  const missing = await readMemorySnapshot({home,root:other},() => assert.fail('wrong workspace'));
  assert.deepEqual(missing.notes,[]);
  let allowed = true;
  const snapshot = await readMemorySnapshot({home,root},() => () => allowed);
  assert.deepEqual(snapshot.notes,notes);
  assert(snapshot.current());
  allowed = false;
  assert.equal(snapshot.current(),false);
  await assert.rejects(readMemorySnapshot({home,root},() => undefined),generic);
  allowed = true;
  await update(clear);
  assert.equal(snapshot.current(),false);
  assert.equal(missing.current(),false);
  await assert.rejects(readMemorySnapshot({home,root},() => undefined),generic);
});

test('refuses unsafe roots, workspace storage, linked ancestors and redirected data directories', async t => {
  const {base,root,home,dir,read,update} = fixture(t);
  const alias = join(base,'alias');
  const type = windows ? 'junction' : 'dir';
  symlinkSync(root,alias,type);
  mkdirSync(join(root,'sub'));
  for (const options of [{home,root:'.'},{home:'.',root},{home,root:parse(root).root},
    {home,root:join(base,'missing')},{home,root:alias},{home,root:join(alias,'sub')},
    {home:root,root},{home:join(root,'data'),root},{home:join(alias,'data'),root}]) {
    await assert.rejects(readMemory(options),generic);
    await assert.rejects(updateMemory(options,add('blocked')),generic);
  }
  assert(!existsSync(home) && !existsSync(join(root,'data')));
  await update(add('private'));
  await assert.rejects(updateMemory({home,root:join(home,'pro')},clear),generic);
  await assert.rejects(readMemory({home,root:dir}),generic);
  const moved = join(base,'moved');
  renameSync(dir,moved);
  symlinkSync(moved,dir,type);
  await assert.rejects(read(),generic);
  await assert.rejects(update(clear),generic);
  unlinkSync(dir);
  renameSync(moved,dir);
});

test('tampering, copied snapshots, hardlinks and oversized records block reads and writes', async t => {
  const {base,path,read,update} = fixture(t);
  await update(add('original'));
  const file = path(), extra = join(base,'extra');
  const data = readFileSync(file,'utf8');
  const blocked = async () => {
    await assert.rejects(read(),generic);
    await assert.rejects(update(clear),generic);
  };
  linkSync(file,extra);
  await blocked();
  unlinkSync(extra);
  for (const bad of [data.replace('original','modified'),'{neverprint','x'.repeat(65536)]) {
    writeFileSync(file,bad);
    await blocked();
    assert.equal(readFileSync(file,'utf8'),bad);
  }
  writeFileSync(file,data);
  assert.equal((await read())[0].text,'original');
  renameSync(file,extra);
  copyFileSync(extra,file);
  await blocked();
});

test('stored notes are validated independently of the checksum',async t => {
  const {path,read,update} = fixture(t);
  const [note] = await update(add('original'));
  const file = path();
  const record = JSON.parse(readFileSync(file,'utf8'));
  delete record.checksum;
  for (const notes of [[{...note,at:'yesterday'}],[{...note,text:'Bearer neverprint'}],
    [{...note,kind:'auto'}],[{...note,extra:true}],[{...note,text:'  untrimmed'}],
    [note,{...note,text:'same id'}],[note,{...note,id:'fedcba987654'}]]) {
    record.notes = notes;
    const checksum = createHash('sha256').update(JSON.stringify(record)).digest('hex');
    writeFileSync(file,JSON.stringify({...record,checksum}));
    await assert.rejects(read(),generic);
    await assert.rejects(update(clear),generic);
  }
});

test('an unfinished staging record is ignored on read and a linked lock cannot be stolen',async t => {
  const {base,path,read,update} = fixture(t);
  const notes = await update(add('published'));
  const lock = path().replace(/\.json$/,'.lock');
  writeFileSync(lock,'incomplete',{mode:0o600});
  assert.deepEqual(await read(),notes);
  linkSync(lock,join(base,'duplicate'));
  await assert.rejects(update(clear),generic);
  assert.equal(readFileSync(lock,'utf8'),'incomplete');
  assert.deepEqual(await read(),notes);
});

test('data is private and broader permissions are rejected', async t => {
  const {base,dir,path,read,update} = fixture(t);
  await update(add('private'));
  const file = path();
  if (windows) {
    const tool = join(process.env.SystemRoot,'System32','icacls.exe');
    const grant = target => promisify(execFile)(tool,[target,'/grant','*S-1-1-0:R','/Q'],{windowsHide:true});
    await grant(file);
    await assert.rejects(read(),generic);
    await assert.rejects(update(clear),generic);
    unlinkSync(file);
    await grant(dir);
    await assert.rejects(read(),generic);
    await assert.rejects(update(add('blocked')),generic);
    return;
  }
  assert.equal(statSync(dir).mode & 0o777,0o700);
  assert.equal(statSync(file).mode & 0o777,0o600);
  chmodSync(file,0o644);
  await assert.rejects(read(),generic);
  chmodSync(file,0o600);
  chmodSync(dir,0o755);
  await assert.rejects(update(clear),generic);
  chmodSync(dir,0o700);
  const extra = join(base,'extra');
  renameSync(file,extra);
  symlinkSync(extra,file);
  await assert.rejects(read(),generic);
  await assert.rejects(update(clear),generic);
});

test('independent writers serialize without dropped notes and leave no staging files', async t => {
  const {home,root,dir,read} = fixture(t);
  const script = "import { updateMemory } from './src/project-memory.js';" +
    "const [home,root,text] = process.argv.slice(1);" +
    "await updateMemory({home,root},{action:'add',kind:'lesson',text});";
  const values = ['first','second','third','fourth'];
  const results = await Promise.allSettled(values.map(text => promisify(execFile)(process.execPath,
    ['--input-type=module','-e',script,home,root,text],{windowsHide:true,timeout:20000})));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.deepEqual((await read()).map(n => n.text).sort(),values.sort());
  assert.equal(readdirSync(dir).length,1);
});
