import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkpoints } from '../scripts/checkpoints.js';
import { listRecovery, saveCheckpoint } from '../src/checkpoints.js';

async function fixture(t,changes) {
  const base = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'orbit-restore-'));
  t.after(() => fs.rmSync(base,{recursive:true,force:true}));
  const home = join(base,'home');
  const root = join(base,'work');
  fs.mkdirSync(root);
  const path = file => join(root,file);
  const read = file => fs.readFileSync(path(file),'utf8');
  fs.writeFileSync(path('unrelated'),'my other work');
  for (const {file,after} of changes) if (after !== null) fs.writeFileSync(path(file),after);
  const {id} = await saveCheckpoint({home,root,sessionId:'fixture',turn:1,changes});
  const recovery = () => listRecovery({home,root});
  const restore = () => checkpoints(['restore',id,'--apply'],{home,root});
  t.mock.method(console,'log',() => {});
  return {path,read,restore,recovery};
}

test('journal precedes writes and rollback covers completed, recreated and partially written files', async t => {
  const changes = [
    {file:'first',before:'x',after:'original draft\r\n'},
    {file:'missing',before:'bring back',after:null},
    {file:'second',before:'λambda',after:'longer draft'},
    {file:'new',before:null,after:'created'},
  ];
  const {path,read,restore,recovery} = await fixture(t,changes);
  const write = fs.writeSync;
  let interrupted = false;
  t.mock.method(fs,'writeSync',(fd,data,offset,length,position) => {
    if (data.toString() === 'x') {
      const records = recovery();
      assert.equal(records.length,1);
      const journal = JSON.parse(fs.readFileSync(records[0].path,'utf8'));
      assert.equal(journal.kind,'restore');
      assert.deepEqual(journal.changes.map(({file,before}) => [file,before]),
        changes.map(({file,after}) => [file,after]));
    }
    if (data.toString() === 'λambda') {
      if (offset === 0) return write(fd,data,0,1,position);
      interrupted = true;
      throw Error('injected write failure');
    }
    return write(fd,data,offset,length,position);
  });
  await assert.rejects(restore(),/injected write failure/);
  assert(interrupted);
  assert.equal(read('first'),changes[0].after);
  assert(!fs.existsSync(path('missing')));
  assert.equal(read('second'),changes[2].after);
  assert.equal(read('new'),'created');
  assert.equal(read('unrelated'),'my other work');
});

test('a later failure preserves a concurrent edit and the private recovery record', async t => {
  const {path,read,restore,recovery} = await fixture(t,[
    {file:'first',before:'past',after:'private draft'},
    {file:'second',before:'fail here',after:'current'},
  ]);
  const write = fs.writeSync;
  t.mock.method(fs,'writeSync',(fd,data,...args) => {
    if (data.toString() === 'fail here') {
      fs.writeFileSync(path('first'),'mine');
      return 0;
    }
    return write(fd,data,...args);
  });
  await assert.rejects(restore(),error => {
    assert.match(error.message,/Rollback incomplete.*Recovery.*no progress/);
    assert.doesNotMatch(error.message,/private draft/);
    return true;
  });
  assert.equal(read('first'),'mine');
  assert.equal(read('second'),'current');
  assert.equal(read('unrelated'),'my other work');
  const records = recovery();
  assert.equal(records.length,1);
  assert.equal(JSON.parse(fs.readFileSync(records[0].path,'utf8')).changes[0].before,'private draft');
});

test('rollback skips a replacement even when its bytes match the interrupted restore', async t => {
  const {path,read,restore,recovery} = await fixture(t,[
    {file:'first',before:'past',after:'draft'},
    {file:'second',before:'fail here',after:'current'},
  ]);
  const write = fs.writeSync;
  t.mock.method(fs,'writeSync',(fd,data,...args) => {
    if (data.toString() === 'fail here') {
      fs.renameSync(path('first'),path('moved'));
      fs.writeFileSync(path('first'),'past');
      throw Error('injected failure');
    }
    return write(fd,data,...args);
  });
  await assert.rejects(restore(),/Rollback incomplete.*injected failure/);
  assert.equal(read('first'),'past');
  assert.equal(read('moved'),'past');
  assert.equal(read('second'),'current');
  assert.equal(recovery().length,1);
});

test('failure removing the last creation restores earlier removals and edits', async t => {
  const {path,read,restore} = await fixture(t,[
    {file:'edit',before:'before',after:'after'},
    {file:'one',before:null,after:'one'},
    {file:'two',before:null,after:'two'},
  ]);
  const rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to) => {
    if (from === path('two')) throw Error('injected rename failure');
    return rename(from,to);
  });
  await assert.rejects(restore(),/injected rename failure/);
  for (const name of ['one','two']) assert.equal(read(name),name);
  assert.equal(read('edit'),'after');
  assert.equal(read('unrelated'),'my other work');
});

test('successful recreation discards recovery and restores original POSIX permissions', async t => {
  const {path,read,restore,recovery} = await fixture(t,[
    {file:'tool',before:'executable',mode:0o751,after:null},
  ]);
  await restore();
  assert.equal(read('tool'),'executable');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path('tool')).mode & 0o777,0o751);
  assert.deepEqual(recovery(),[]);
});
