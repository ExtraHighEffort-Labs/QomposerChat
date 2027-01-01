import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkTarget, fileIdentity, getCheckpoint, getReviewTurn, listCheckpoints,
  listRecovery, listReviewTurns, reviewCatalog, saveCheckpoint } from '../src/checkpoints.js';

function fixture(t) {
  const base=mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-review-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const scope={root:join(base,'work'),home:join(base,'home'),sessionId:'private-session'};
  mkdirSync(scope.root);
  const path=file=>join(scope.root,file);
  const record=id=>{
    const dir=join(scope.home,'pro','checkpoints');
    return join(dir,readdirSync(dir)[0],id+'.json');
  };
  function edit(file,after) {
    const target=path(file), info=fileIdentity(target);
    const before=info ? readFileSync(target,'utf8') : null;
    if (after===null) unlinkSync(target);
    else writeFileSync(target,after);
    return {file,before,after,beforeVersion:info?.version,mode:info?.mode};
  }
  const save=(turn,changes,extra)=>saveCheckpoint({...scope,turn,changes,review:true,...extra});
  const turns=()=>listReviewTurns(scope).map(row=>row.turn);
  const get=turn=>getReviewTurn(scope,turn);
  return {base,scope,path,record,edit,save,turns,get};
}

test('a shared workspace catalog reads each record only once and returns only requested sessions',async t=>{
  const {scope,edit,save}=fixture(t);
  for (const id of ['a','b','private']) await save(1,[edit(id,'content of '+id)],{sessionId:id});
  let reads=0;
  const open=fs.openSync;
  const mock=t.mock.method(fs,'openSync',(file,...args)=>{
    if (typeof file==='string' && file.startsWith(scope.home) && file.endsWith('.json')) reads++;
    return open(file,...args);
  });
  syncBuiltinESMExports();
  try {
    const list=reviewCatalog(scope,['a','b','a','absent']);
    assert.deepEqual(list.map(s=>s.sessionId).sort(),['a','b']);
    assert.equal(reads,3);
    assert(!JSON.stringify(list).includes('content of'));
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});

test('warm history hashes every record but decodes only selected changes and returns independent results',async t=>{
  const {scope,record,edit,save,get}=fixture(t);
  const saved=[await save(1,[edit('a','λ\r\n')]),await save(2,[edit('a','second')]),
    await save(2,[edit('b','third')]),await save(2,[edit('c','other')],{sessionId:'other'})];
  const raw=saved.map(({id})=>readFileSync(record(id),'utf8'));
  const catalog=()=>reviewCatalog(scope,[scope.sessionId]);
  const fresh=await import('../src/checkpoints.js?reference');
  const expected=fresh.reviewCatalog(scope,[scope.sessionId]);
  const selected=fresh.getReviewTurn(scope,2), combined=fresh.getReviewTurn(scope,0);
  const listed=fresh.listCheckpoints(scope);
  const first=catalog();
  assert.deepEqual(first,expected);
  first[0].turns[0].files=999;
  catalog()[0].turns.pop();
  get(2).changes[0].after='caller edit';

  const hashes=[], decoded=[], afterImages=[];
  const {update}=Hash.prototype, {parse}=JSON;
  t.mock.method(Hash.prototype,'update',function(value,...args) {
    if (Buffer.isBuffer(value)) hashes.push(value.toString());
    else if (['λ\r\n','second','third','other'].includes(value)) afterImages.push(value);
    return update.call(this,value,...args);
  });
  t.mock.method(JSON,'parse',(value,...args)=>{
    if (Buffer.isBuffer(value)) decoded.push(value.toString());
    return parse(value,...args);
  });
  function check(actual,expected,indices) {
    assert.deepEqual(actual,expected);
    assert.deepEqual(hashes.splice(0).sort(),raw.toSorted());
    assert.deepEqual(decoded.splice(0).sort(),indices.map(i=>raw[i]).sort());
  }
  check(catalog(),expected,[]);
  check(listCheckpoints(scope),listed,[]);
  check(get(2),selected,[1,2]);
  assert.deepEqual(afterImages.splice(0).sort(),['second','third']);
  check(get(0),combined,[0,1,2]);
  assert.deepEqual(afterImages.sort(),['second','third','λ\r\n']);
});

test('three full workspaces with 32 sessions each retain their warm catalog entries',async t=>{
  const ids=Array.from({length:32},(_,i)=>'chat-'+i);
  const sha=value=>createHash('sha256').update(value).digest('hex');
  const scopes=[];
  for (let n=0;n<3;n++) {
    const {scope,save,edit,record}=fixture(t);
    const seed=await save(1,[edit('a','content')],{sessionId:ids[0]});
    const value=JSON.parse(readFileSync(record(seed.id)));
    for (const id of ids.slice(1)) {
      const body=JSON.stringify({...value,session:sha(id)});
      writeFileSync(record(sha(body).slice(0,32)),body,{flag:'wx',mode:0o600});
    }
    scopes.push(scope);
  }
  const list=()=>scopes.flatMap(scope=>reviewCatalog(scope,ids));
  const expected=list();
  assert.equal(expected.length,96);
  const {parse}=JSON, {update}=Hash.prototype;
  let decoded=0,hashed=0;
  t.mock.method(JSON,'parse',(value,...args)=>{
    if (Buffer.isBuffer(value)) decoded++;
    return parse(value,...args);
  });
  t.mock.method(Hash.prototype,'update',function(value,...args){
    if (Buffer.isBuffer(value)) hashed++;
    return update.call(this,value,...args);
  });
  assert.deepEqual(list(),expected);
  assert.deepEqual({hashed,decoded},{hashed:96,decoded:0});
});

test('warm catalogs still require an open and unchanged handle through the end of the read',async t=>{
  const {record,edit,save,turns}=fixture(t);
  const {id}=await save(1,[edit('a','original')]);
  const path=record(id);
  assert.deepEqual(turns(),[1]);
  const {openSync,readSync}=fs;
  let phase='denied';
  const open=t.mock.method(fs,'openSync',(name,...rest)=>{
    if (name===path && phase==='denied') throw Object.assign(Error('denied'),{code:'EACCES'});
    return openSync(name,...rest);
  });
  const read=t.mock.method(fs,'readSync',(...args)=>{
    const bytes=readSync(...args);
    if (phase==='changed') {
      utimesSync(path,1,1);
      phase='restored';
    }
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(turns(),[]);
    phase='changed';
    assert.deepEqual(turns(),[]);
    assert.equal(phase,'restored');
    assert.deepEqual(turns(),[1]);
  } finally {
    open.mock.restore();
    read.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a transient after-image validation failure does not hide a turn on the next refresh',async t=>{
  const {edit,save,turns,get}=fixture(t);
  await save(1,[edit('a','first')]);
  await save(2,[edit('a','second')]);
  const {update}=Hash.prototype;
  const fault=t.mock.method(Hash.prototype,'update',function(value,...args){
    if (value==='first') throw Error('interrupted validation');
    return update.call(this,value,...args);
  });
  try { assert.deepEqual(turns(),[2]); }
  finally { fault.mock.restore(); }
  assert.deepEqual(turns(),[0,2,1]);
  assert.equal(get(0).changes[0].after,'second');
});

test('a local timestamp that stops parsing cannot survive in the index or catalog',async t=>{
  const {scope,edit,save,record,turns,get}=fixture(t);
  const original=await save(1,[edit('a','content')]);
  const value=JSON.parse(readFileSync(record(original.id)));
  // The last representable local midnight is out of range west of UTC.
  value.at='+275760-09-13T00:00:00';
  const body=JSON.stringify(value);
  const id=createHash('sha256').update(body).digest('hex').slice(0,32);
  renameSync(record(original.id),record(original.id)+'.held');
  writeFileSync(record(id),body,{flag:'wx',mode:0o600});
  const prior=process.env.TZ;
  try {
    process.env.TZ='UTC';
    assert.deepEqual(turns(),[1]);
    process.env.TZ='America/New_York';
    assert.deepEqual(turns(),[]);
    assert.deepEqual(listCheckpoints(scope),[{id,status:'unavailable'}]);
    assert.throws(()=>get(1),/Review turn unavailable/);
  } finally {
    if (prior===undefined) delete process.env.TZ;
    else process.env.TZ=prior;
  }
});

test('warm metadata cannot hide unavailable records in another session or cross workspace identities',async t=>{
  const {base,scope,record,edit,save,turns,get}=fixture(t);
  await save(1,[edit('a','wanted')]);
  const {id}=await save(2,[edit('b','hidden')],{sessionId:'other'});
  const path=record(id), original=readFileSync(path,'utf8');
  const closed=()=>{
    assert.deepEqual(turns(),[]);
    assert.throws(()=>get(1),/unavailable/);
  };
  assert.deepEqual(turns(),[1]);
  const alias=join(base,'alias');
  linkSync(path,alias);
  closed();
  unlinkSync(alias);
  assert.deepEqual(turns(),[1]);
  const stamp=new Date('2025-01-01T00:00:00Z');
  utimesSync(path,stamp,stamp);
  assert.deepEqual(turns(),[1]);
  writeFileSync(path,original.replace('hidden','edited'));
  utimesSync(path,stamp,stamp);
  closed();
  assert.deepEqual(listCheckpoints(scope).find(row=>row.id===id),{id,status:'unavailable'});
  const fallback=await save(3,[edit('c','fallback')],{sessionId:'other'});
  assert.equal(JSON.parse(readFileSync(record(fallback.id))).review,undefined);
  writeFileSync(path,original);
  assert.deepEqual(turns(),[1]);

  const other=fixture(t);
  await other.save(1,[other.edit('a','different workspace')]);
  assert.deepEqual(other.turns(),[1]);
  writeFileSync(other.record(id),original,{flag:'wx',mode:0o600});
  assert.deepEqual(other.turns(),[]);
  assert.throws(()=>other.get(1),/unavailable/);
  assert.deepEqual(turns(),[1]);
});

test('replacing a member with a new checksum rechecks schema, after-images and predecessor continuity',async t=>{
  const {scope,record,edit,save,turns,get}=fixture(t);
  await save(1,[edit('a','first')]);
  const second=await save(2,[edit('a','second')]);
  const path=record(second.id), value=JSON.parse(readFileSync(path));
  const combined=get(0);
  assert.deepEqual(turns(),[0,2,1]);
  renameSync(path,path+'.held');
  const variants=[
    ['{"version":',[]],
    [JSON.stringify({...value,turn:'2'}),[]],
    [JSON.stringify({...value,changes:[{...value.changes[0],file:'../other'}]}),[]],
    [JSON.stringify({...value,review:{...value.review,order:{toString:null}}}),[1]],
    [JSON.stringify({...value,review:{...value.review,after:['edited']}}),[1]],
    [JSON.stringify({...value,review:{...value.review,previous:second.id}}),[1]],
  ];
  for (const [body,expected] of variants) {
    const id=createHash('sha256').update(body).digest('hex').slice(0,32);
    writeFileSync(record(id),body,{flag:'wx',mode:0o600});
    const cold=await import('../src/checkpoints.js?case='+id);
    assert.deepEqual(listReviewTurns(scope),cold.listReviewTurns(scope));
    assert.deepEqual(turns(),expected);
    for (const turn of [0,2]) assert.throws(()=>get(turn),/unavailable/);
    unlinkSync(record(id));
  }
  renameSync(path+'.held',path);
  assert.deepEqual(turns(),[0,2,1]);
  assert.deepEqual(get(0),combined);
});

test('only explicit review saves retain after text, scoped to the session and workspace identity',async t=>{
  const {scope,path,record,edit,save,turns,get}=fixture(t);
  assert.deepEqual(turns(),[]);
  for (const [i,review] of [undefined,false,'on',1].entries()) {
    const change=edit('draft','private new body '+i);
    const {id}=await save(i+1,[change],{review});
    assert(!readFileSync(record(id),'utf8').includes(change.after));
    assert.throws(()=>get(i+1),/unavailable/);
  }
  const change=edit('draft','unique after body');
  const {id,at}=await save(5,[change]);
  assert.deepEqual(listReviewTurns(scope),[{turn:5,at,files:1}]);
  assert.equal(get(5).changes[0].after,change.after);
  for (const turn of [0,'5',5.5,-1,undefined]) assert.throws(()=>get(turn),/unavailable/);
  const raw=readFileSync(record(id),'utf8');
  assert(raw.includes(change.after) && !raw.includes(scope.sessionId) && !raw.includes(scope.root));
  const publicData=[listReviewTurns(scope),listCheckpoints(scope),getCheckpoint(scope,id)];
  assert(!JSON.stringify(publicData).includes(change.after));
  for (const sessionId of ['',undefined,'other']) {
    assert.deepEqual(listReviewTurns({...scope,sessionId}),[]);
    assert.throws(()=>getReviewTurn({...scope,sessionId},5),/unavailable/);
  }
  renameSync(scope.root,scope.root+'-old');
  mkdirSync(scope.root);
  assert.deepEqual(turns(),[]);
  assert.throws(()=>get(5),/unavailable/);
  assert.equal(fileIdentity(path('draft')),undefined);
});

test('same timestamps retain exact order, revisions and byte images across reloads and turns',async t=>{
  const {scope,path,record,edit,save,get}=fixture(t);
  t.mock.timers.enable({apis:['Date'],now:1710000000000});
  const original='\ufeffλ\r\n', final='\ufeffchanged\r\n\r\n';
  writeFileSync(path('a'),original);
  writeFileSync(path('b'),'deleted');
  const first=edit('a','middle');
  const a=await save(1,[first,edit('new','')]);
  const early=get(1).revision;
  const b=await save(1,[edit('a',final),edit('b',null),edit('new','final')]);
  const one=get(1);
  assert.match(one.revision,/^[a-f0-9]{64}$/);
  assert.notEqual(one.revision,early);
  assert.deepEqual(one.changes.map(c=>[c.file,c.before,c.after]),
    [['a',original,final],['new',null,'final'],['b','deleted',null]]);
  assert.equal(one.changes[0].beforeVersion,first.beforeVersion);
  assert.equal(one.changes[0].mode,first.mode);
  assert.equal(one.changes[1].created,fileIdentity(path('new')).version);
  for (const entry of one.changes) assert.equal(checkTarget(scope.root,entry).version,entry.afterVersion);
  const c=await save(2,[edit('a','turn two')]);
  assert.equal(a.at,b.at);
  assert.equal(b.at,c.at);
  for (const {id,at} of [a,b,c]) utimesSync(record(id),new Date(at),new Date(at));
  assert.deepEqual(listReviewTurns(scope),[
    {turn:0,at:c.at,files:3},{turn:2,at:c.at,files:1},{turn:1,at:b.at,files:3},
  ]);
  const fresh=await import('../src/checkpoints.js?reloaded');
  assert.deepEqual(fresh.getReviewTurn(scope,1),one);
  assert.equal(get(2).changes[0].before,final);
  const combined=get(0);
  assert.equal(combined.changes[0].before,original);
  assert.equal(combined.changes[0].after,'turn two');
  assert.notEqual(combined.revision,get(2).revision);
  assert.throws(()=>checkTarget(scope.root,one.changes[0]),/conflict/);
  renameSync(path('a'),path('moved'));
  writeFileSync(path('a'),'turn two');
  assert.throws(()=>checkTarget(scope.root,combined.changes[0]),/conflict/);
  assert.deepEqual(get(0),combined);
});

test('overlapping saves serialize per workspace without merging unrelated sessions',async t=>{
  const {edit,save,get,turns,scope}=fixture(t);
  const other={sessionId:'unrelated'};
  await Promise.all([save(1,[edit('one','A')]),save(1,[edit('two','B')],other),
    save(1,[edit('three','C')]),save(1,[edit('four','D')])]);
  assert.deepEqual(turns(),[1]);
  assert.deepEqual(get(1).changes.map(c=>c.file),['one','three','four']);
  assert.deepEqual(getReviewTurn({...scope,...other},1).changes.map(c=>c.file),['two']);
});

test('only an unbroken identity, version and text chain can coalesce repeated paths',async t=>{
  const {path,edit,save,get,turns}=fixture(t);
  await save(1,[edit('a','middle')]);
  renameSync(path('a'),path('replaced'));
  writeFileSync(path('a'),'middle');
  await save(1,[edit('a','final')]);
  await save(2,[edit('b','middle')]);
  await save(2,[{...edit('b','final'),before:'wrong'}]);
  await save(3,[edit('c','middle')]);
  await save(3,[{...edit('c','final'),beforeVersion:undefined}]);
  writeFileSync(path('d'),'old');
  await save(4,[edit('d',null)]);
  await save(4,[edit('d','recreated')]);
  await save(5,[edit('e','legacy')],{review:false});
  await save(5,[edit('f','review')]);
  assert.deepEqual(turns(),[]);
  for (const turn of [0,1,2,3,4,5]) assert.throws(()=>get(turn),/unavailable/);
});

test('retained-range review refuses gaps and stale overlaps without losing individual turns',async t=>{
  const {path,record,edit,save,get,turns}=fixture(t);
  await save(1,[edit('a','first')]);
  const second=await save(2,[edit('b','second')]);
  await save(3,[edit('c','third')]);
  assert.deepEqual(turns(),[0,3,2,1]);
  renameSync(record(second.id),record(second.id)+'.held');
  assert.deepEqual(turns(),[3,1]);
  assert.throws(()=>get(0),/unavailable/);
  renameSync(record(second.id)+'.held',record(second.id));
  renameSync(path('a'),path('moved'));
  writeFileSync(path('a'),'first');
  await save(4,[edit('a','fourth')]);
  assert.deepEqual(turns(),[4,3,2,1]);
  assert.throws(()=>get(0),/unavailable/);
});

test('rotating away part of a turn cannot publish its remaining suffix as a review',async t=>{
  const {scope,record,edit,save,get,turns}=fixture(t);
  const first=await save(1,[edit('one','start')]);
  const second=await save(1,[edit('two','end')]);
  const tied=new Date('2024-01-01T00:00:00Z');
  for (const {id} of [first,second]) utimesSync(record(id),tied,tied);
  for (let i=0;i<31;i++) await save(2,[edit('counter',String(i))]);
  assert.equal(listCheckpoints(scope).length,32);
  assert.throws(()=>statSync(record(first.id)),{code:'ENOENT'});
  assert(statSync(record(second.id)).isFile());
  assert.deepEqual(turns(),[2]);
  assert.equal(get(2).changes[0].after,'30');
  assert.throws(()=>get(1),/unavailable/);
  await save(3,[edit('three','after rotation')]);
  assert.deepEqual(turns(),[0,3,2]);
});

test('net-zero creations disappear and edit-then-delete keeps the original restore metadata',async t=>{
  const {scope,path,edit,save,get}=fixture(t);
  writeFileSync(path('gone'),'first draft');
  const first=edit('gone','changed');
  await save(1,[first,edit('temp','temporary')]);
  await save(1,[edit('gone',null),edit('temp',null)]);
  const {changes}=get(1);
  assert.equal(changes.length,1);
  const [deleted]=changes;
  assert.equal(deleted.file,'gone');
  assert.equal(deleted.before,'first draft');
  assert.equal(deleted.beforeVersion,first.beforeVersion);
  assert.equal(deleted.mode,first.mode);
  assert.equal(deleted.after,null);
  assert.equal(deleted.afterHash,null);
  assert.equal(checkTarget(scope.root,deleted).version,undefined);
  writeFileSync(path('gone'),'user work');
  assert.throws(()=>checkTarget(scope.root,deleted),/conflict/);
});

test('unsafe, changed or oversized review data never becomes a partial restore',async t=>{
  const {base,scope,path,record,edit,save,turns,get}=fixture(t);
  const change=edit('large','\t'.repeat(2**20));
  const old=await save(1,[change]);
  assert.equal(getCheckpoint(scope,old.id).changes[0].afterBytes,2**20);
  assert.equal(statSync(record(old.id)).size<2**21,true);
  assert.deepEqual(turns(),[]);
  const stale=edit('normal','before');
  const version=fileIdentity(path('normal')).version;
  renameSync(path('normal'),path('replaced'));
  writeFileSync(path('normal'),stale.after);
  await assert.rejects(save(2,[{...stale,afterVersion:version}]),/Invalid/);
  const {id}=await save(2,[edit('normal','after')]);
  const alias=join(base,'alias');
  linkSync(record(id),alias);
  assert.deepEqual(turns(),[]);
  assert.throws(()=>get(2),/unavailable/);
  unlinkSync(alias);
  assert.deepEqual(turns(),[2]);
  writeFileSync(record(id),readFileSync(record(id),'utf8').replace('"after"','"other"'));
  assert.deepEqual(turns(),[]);
  assert.throws(()=>get(2),/unavailable/);
});

// Exercise the actual capture hooks without booting a native provider. The
// source checkout resolves the sandbox and policy packages only at build time.
const sandbox='data:text/javascript,export default class Sandbox {}';
const substitutes=new Map([
  ['@deepseek-ai/dsh-fs-sandbox',sandbox],
  ['./intelligence/permissions.js','data:text/javascript,export const readPolicy=ctx=>({allow:ctx.allow})'],
  ['./verification.js','data:text/javascript,export function installVerification(){throw Error()}'],
]);
const hooks=registerHooks({
  resolve(name,context,next) {
    if (context.parentURL===new URL('../src/changes.js',import.meta.url).href && substitutes.has(name))
      return {url:substitutes.get(name),shortCircuit:true};
    return next(name,context);
  },
});
const {installChanges}=await import('../src/changes.js').finally(()=>hooks.deregister());
const {default:Sandbox}=await import(sandbox);

function worker(scope,features) {
  const handlers={}, logs=[], definition={};
  const agent={session:{id:scope.sessionId,header:{}},model:{current:()=>({provider:'deepseek-official'})}};
  const state={agent,turn:1,controller:new AbortController(),log:(...args)=>logs.push(args)};
  const ctx={
    on:(event,fn)=>{handlers[event]=fn;},
    tools:{get:()=>definition},
    workingDirectory:{host:()=>undefined,get:()=>scope.root},
    get:()=>({resolve:()=>({mode:'workspace-write',workspaceRoot:scope.root})}),
    allow:async()=>true,
    fs:Object.assign(new Sandbox(),{
      processPath:target=>target.path,
      async stat({path}) {
        const info=fileIdentity(path);
        if (info) return {type:'file',version:info.version,size:statSync(path).size};
      },
      readBytes:async target=>readFileSync(target.path),
    }),
  };
  const review=installChanges(ctx,new Map([[agent,state]]),features,scope.home);
  async function write(file,after) {
    const target={targetKey:file,path:join(scope.root,file)};
    const exec={name:'write',agent,definition,signal:state.controller.signal,toolStep:{declares:()=>true}};
    const guard=await handlers['fs/write-intent']?.(target,exec,async()=>undefined);
    writeFileSync(target.path,after);
    handlers['fs/observed']?.(target,{kind:'present',version:fileIdentity(target.path).version},exec);
    const result={value:{path:target.path,after:'normalized tool display'}};
    const decision=await review(exec,result,{kind:'accept'});
    const orbit=decision[Symbol.for('orbit-code.review')];
    handlers['tools/result']?.(exec,{...result,meta:{orbit}});
    return {guard,orbit};
  }
  return {write,logs,ctx,state};
}

test('delegated worker checkpoints use authorized bytes, preserve guards and log only summary data',async t=>{
  const {scope,turns,get}=fixture(t);
  scope.sessionId='session-orbit-'+'a'.repeat(32)+'-worker';
  const {write,logs,ctx,state}=worker(scope,{DSH_PRO_CHECKPOINTS:'on',DSH_PRO_REVIEW:'on'});
  const first=await write('private.txt','\ufeffprivate body\r\n');
  assert.equal(first.guard.kind,'createIfAbsent');
  assert(first.orbit.checkpoint);
  const second=await write('private.txt','\ufeffprivate final\r\n');
  assert.equal(second.guard.kind,'replaceIfVersion');
  assert(second.orbit.checkpoint);
  assert.deepEqual(turns(),[1]);
  assert.equal(get(1).changes[0].before,null);
  assert.equal(get(1).changes[0].after,'\ufeffprivate final\r\n');
  state.turn=2;
  ctx.allow=async()=>false;
  assert.equal((await write('denied','not retained')).orbit.checkpointUnavailable,true);
  assert.deepEqual(turns(),[1]);
  assert.equal(listCheckpoints(scope).length,2);
  assert.deepEqual(listRecovery(scope),[]);
  assert.equal(logs.length,3);
  for (const [event,data] of logs) {
    assert.equal(event,'checkpoint');
    assert.deepEqual(Object.keys(data).sort(),['files','ms','saved']);
  }
  assert.doesNotMatch(JSON.stringify(logs),/private|denied|session-orbit|[a-f0-9]{32}/);
});

test('both feature flags are required to persist review text through the mutation hooks',async t=>{
  const {scope,record,turns}=fixture(t);
  const noHistory=worker(scope,{DSH_PRO_REVIEW:'on'});
  assert.equal((await noHistory.write('one','first body')).orbit,undefined);
  assert.deepEqual(listCheckpoints(scope),[]);
  const undoOnly=worker(scope,{DSH_PRO_CHECKPOINTS:'on'});
  const {orbit}=await undoOnly.write('two','second body');
  assert(orbit.checkpoint);
  assert(!readFileSync(record(orbit.checkpoint),'utf8').includes('second body'));
  assert.deepEqual(turns(),[]);
  assert.deepEqual(listRecovery(scope),[]);
});
