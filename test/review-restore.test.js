import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileIdentity, getCheckpoint, listRecovery, saveCheckpoint } from '../src/checkpoints.js';
import { restoreEntries } from '../src/restore.js';

const allowed = () => true;
const partial = ({beforeVersion,...entry},before) => ({...entry,before});

async function fixture(t,changes) {
  const base = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'orbit-review-restore-'));
  t.after(() => fs.rmSync(base,{recursive:true,force:true}));
  const options = {home:join(base,'home'),root:join(base,'work')};
  fs.mkdirSync(options.root);
  const path = file => join(options.root,file);
  const read = file => fs.readFileSync(path(file),'utf8');
  for (const change of changes) {
    const {file,before,after,mode} = change;
    if (before !== null) {
      fs.writeFileSync(path(file),before);
      if (mode !== undefined && process.platform !== 'win32') fs.chmodSync(path(file),mode);
      change.beforeVersion = fileIdentity(path(file)).version;
    }
    if (after === null) fs.unlinkSync(path(file));
    else fs.writeFileSync(path(file),after);
  }
  const {id} = await saveCheckpoint({...options,sessionId:'fixture',turn:1,changes});
  const entries = getCheckpoint(options,id).changes;
  const recovery = () => listRecovery(options);
  return {options,entries,path,read,recovery};
}

test('partial undo writes only the requested bytes and publishes no full-version link', async t => {
  const before = '\ufeffold\r\nλ\nlast';
  const after = '\ufefflonger edit\r\nλ\nkept edit';
  const target = '\ufeffold\r\nλ\nkept edit';
  const {options,entries,path,read,recovery} = await fixture(t,[
    {file:'tool',before,after,mode:0o751},
    {file:'other',before:'draft',after:'unchanged'},
  ]);
  const selected = [partial(entries[0],target)];
  const original = fileIdentity(path('tool'));
  await restoreEntries(options,selected,false,allowed);
  assert.equal(read('tool'),after);
  assert.deepEqual(recovery(),[]);
  await restoreEntries(options,selected,true,allowed);
  assert.deepEqual(fs.readFileSync(path('tool')),Buffer.from(target));
  assert.equal(fileIdentity(path('tool')).source,original.source);
  assert.equal(fileIdentity(path('tool')).mode,original.mode);
  assert.equal(read('other'),'unchanged');
  assert.equal(entries[0].before,before);
  assert.deepEqual(recovery(),[]);
  assert(!fs.readdirSync(options.home,{recursive:true}).some(file => file.endsWith('.restored')));
});

test('partial undo rejects stale text, missing versions and same-inode ABA for the entire selection', async t => {
  const {options,entries,path,read,recovery} = await fixture(t,[
    {file:'first',before:'v1',after:'v2'},
    {file:'second',before:'one\ntwo',after:'ONE\nTWO'},
  ]);
  const selection = [entries[0],partial(entries[1],'one\nTWO')];
  await assert.rejects(restoreEntries(options,[{...selection[1],afterVersion:undefined}],true,allowed),/conflict/);
  fs.writeFileSync(path('second'),'ONE\nnew');
  await assert.rejects(restoreEntries(options,selection,true,allowed),/conflict/);
  assert.equal(read('second'),'ONE\nnew');
  fs.writeFileSync(path('second'),'ONE\nTWO');
  fs.utimesSync(path('second'),1,1);
  const current = fileIdentity(path('second'));
  assert.equal(current.source,entries[1].afterSource);
  assert.notEqual(current.version,entries[1].afterVersion);
  for (const commit of [false,true]) {
    await assert.rejects(restoreEntries(options,selection,commit,allowed),/conflict/);
  }
  // A CLI preview still accepts the original same-source, same-content file.
  await restoreEntries(options,entries,false);
  assert.equal(read('first'),'v2');
  assert.equal(read('second'),'ONE\nTWO');
  assert.deepEqual(recovery(),[]);
});

test('guard must allow access synchronously and remain valid after journaling', async t => {
  const {options,entries,path,recovery} = await fixture(t,[{file:'one',before:'past',after:'now'}]);
  const version = fileIdentity(path('one')).version;
  for (const guard of [() => false,async () => true]) {
    await assert.rejects(restoreEntries(options,[{file:'../invalid'}],false,guard),/revoked/);
  }
  assert.deepEqual(recovery(),[]);
  let active = true;
  const pending = restoreEntries(options,entries,true,() => active);
  active = false;
  await assert.rejects(pending,/Restore stopped.*Recovery.*revoked/);
  assert.equal(fileIdentity(path('one')).version,version);
  assert.equal(recovery().length,1);
});

test('same-byte ABA during journaling stops the group before the first write', async t => {
  const {options,entries,path,read,recovery} = await fixture(t,[
    {file:'first',before:'past',after:'current'},
    {file:'second',before:'one\ntwo',after:'ONE\nTWO'},
  ]);
  const selection = [entries[0],partial(entries[1],'one\nTWO')];
  const pending = restoreEntries(options,selection,true,allowed);
  fs.writeFileSync(path('second'),'other work');
  fs.writeFileSync(path('second'),'ONE\nTWO');
  fs.utimesSync(path('second'),1,1);
  await assert.rejects(pending,/Restore stopped.*Recovery.*conflict/);
  assert.equal(fileIdentity(path('first')).version,entries[0].afterVersion);
  assert.equal(read('second'),'ONE\nTWO');
  assert.equal(recovery().length,1);
});

test('revocation during a short write rolls back earlier edits and recreations and retains the journal', async t => {
  const changes = [
    {file:'first',before:'past',after:'private draft'},
    {file:'missing',before:'recreate',after:null},
    {file:'second',before:'λambda',after:'more text'},
    {file:'new',before:null,after:'created'},
  ];
  const {options,entries,path,read,recovery} = await fixture(t,changes);
  const write = fs.writeSync;
  let active = true, attempts = 0;
  t.mock.method(fs,'writeSync',(fd,data,offset,length,position) => {
    if (data.toString() === 'λambda') {
      attempts++;
      active = false;
      return write(fd,data,offset,1,position);
    }
    return write(fd,data,offset,length,position);
  });
  await assert.rejects(restoreEntries(options,entries,true,() => active),/Restore stopped.*Recovery.*revoked/);
  assert.equal(attempts,1);
  assert.equal(read('first'),'private draft');
  assert(!fs.existsSync(path('missing')));
  assert.equal(read('second'),'more text');
  assert.equal(read('new'),'created');
  const records = recovery();
  assert.equal(records.length,1);
  const journal = JSON.parse(fs.readFileSync(records[0].path,'utf8'));
  assert.equal(journal.kind,'restore');
  assert.deepEqual(journal.changes.map(({file,before}) => [file,before]),changes.map(({file,after}) => [file,after]));
});

test('revocation after a removal rename preserves the original file and rolls back the group', async t => {
  const {options,entries,path,read,recovery} = await fixture(t,[
    {file:'edit',before:'old',after:'new'},
    {file:'added',before:null,after:'created'},
  ]);
  const original = fileIdentity(path('added'));
  const rename = fs.renameSync;
  let active = true;
  t.mock.method(fs,'renameSync',(from,to) => {
    rename(from,to);
    if (from === path('added')) active = false;
  });
  await assert.rejects(restoreEntries(options,entries,true,() => active),/Restore stopped.*Recovery.*revoked/);
  assert.deepEqual(fs.readdirSync(options.root).sort(),['added','edit']);
  assert.equal(fileIdentity(path('added')).source,original.source);
  assert.equal(read('added'),'created');
  assert.equal(read('edit'),'new');
  assert.equal(recovery().length,1);
});

test('revocation while finalizing rolls back a partial restore and preserves concurrent work', async t => {
  const {options,entries,path,read,recovery} = await fixture(t,[
    {file:'first',before:'draft',after:'edited'},
    {file:'second',before:'one\ntwo',after:'ONE\nTWO'},
  ]);
  const selection = [entries[0],partial(entries[1],'one\nTWO')];
  const write = fs.writeSync;
  let active = true;
  t.mock.method(fs,'writeSync',(fd,data,...args) => {
    if (data.toString() === 'one\nTWO') queueMicrotask(() => {
      active = false;
      fs.writeFileSync(path('first'),'other work');
    });
    return write(fd,data,...args);
  });
  await assert.rejects(restoreEntries(options,selection,true,() => active),/Rollback incomplete.*Recovery.*revoked/);
  assert.equal(read('first'),'other work');
  assert.equal(read('second'),'ONE\nTWO');
  assert.equal(recovery().length,1);
});
