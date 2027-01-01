import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { countedRead, dashboard } from '../bench/agent-snapshot.js';
import { runtime, runtimeName, version } from '../scripts/harness.js';

async function fixture(t,projects=1,resident=3,runs=[]) {
  assert.equal(runtimeName,'offline-'+version);
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-snapshot-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const roots=Array.from({length:projects},(_,i)=>{
    const root=join(dir,'root-'+i);
    mkdirSync(root);
    return root;
  });
  const view=await dashboard(runtime,roots,{total:resident,resident,runs});
  t.after(()=>view.close());
  async function read() {
    const response=await view.request();
    assert.equal(response.status,200);
    return JSON.parse(response.body);
  }
  return {...view,dir,roots,read,ids:[...view.agents.keys()],rows:[...view.agents.values()]};
}

test('snapshot uses durable ownership, including unindexed ids, without changing visibility or order',async t=>{
  const {registry,hidden,ids,read}=await fixture(t,2,6);
  const [left,right]=registry.list();
  hidden.add(ids[2]);
  assert(!left.sessionIds.includes(ids[2]));
  assert.equal(registry.resolveBySession(ids[2]),left);
  const lookup=registry.resolveBySessions([ids[2],ids[1],'missing',ids[1]]);
  assert.equal(lookup.size,2);
  for (const id of [ids[2],ids[1],'missing']) assert.equal(lookup.get(id),registry.resolveBySession(id));
  assert.deepEqual((await read()).sources,ids);
  assert(!left.sessionIds.includes(ids[2]));
  hidden.clear();
  // The displayed project order may change independently of the entity map.
  registry.state.workspaceIds.reverse();
  assert.deepEqual((await read()).sources,ids);
  await left.detachSession(ids[0]);
  assert.deepEqual((await read()).sources,ids.slice(1));
  await right.attachSession(ids[0]);
  assert.equal(registry.resolveBySessions(ids).get(ids[0]),right);
  assert.deepEqual((await read()).sources,ids);
  registry.entities.delete(right.id);
  assert.deepEqual((await read()).sources,[ids[2],ids[4]]);
  registry.entities.set(right.id,right);
  assert.deepEqual((await read()).sources,ids);
});

test('permissions and readiness remain per session even at one root',async t=>{
  const {ids,rows,agents,states,read,request}=await fixture(t);
  const agent=rows[1],s=agent.session;
  const remaining=[ids[0],ids[2]];
  for (const [target,key,value] of [
    [agent,'status','running'],[agent,'plan',{pending:true}],[agent,'plan',{active:true}],
    [s,'host','remote'],[s,'directory','different'],[s,'policyRoot','different'],[s,'additionalRoots',['another']],
    [s,'approval','never'],[s,'mode','read-only'],[s,'permission','read-only'],[s,'preset','custom'],
    [s.header,'origin','subagent'],[s.header,'parentSession','other'],[s.header,'isSeeded',true],
    [s,'inheritedEventCount',1],[agent.selection,'model','unknown'],[agent.selection,'provider','other'],
    [agent,'denied','read'],[agent,'denied','edit'],[agent.model,'current',()=>{throw Error('unavailable');}],
  ]) {
    const previous=target[key];
    target[key]=value;
    assert.deepEqual((await read()).sources,remaining,key);
    target[key]=previous;
    assert.deepEqual((await read()).sources,ids,key);
  }
  agents.set(agent.id,{...agent});
  assert.deepEqual((await read()).sources,remaining);
  agents.set(agent.id,agent);
  states.delete(agent);
  assert.deepEqual((await read()).sources,remaining);
  assert.equal((await request({kind:'member'})).status,403);
});

test('exact root spelling and a fresh filesystem check on every dashboard and start',async t=>{
  const {dir,roots:[root],ids,rows,read,request}=await fixture(t);
  const alias=join(dir,'alias');
  symlinkSync(root,alias,process.platform==='win32'?'junction':'dir');
  try {
    assert.equal(realpathSync.native(alias),root);
    for (const spelling of [alias,root+sep+'.',root+sep,root+sep+'..'+sep+'root-0']) {
      rows[1].session.header.cwd=spelling;
      assert.deepEqual((await read()).sources,[ids[0],ids[2]]);
    }
  } finally { unlinkSync(alias); }
  rows[1].session.header.cwd=root;
  const start=async()=>JSON.parse((await request({start:ids[1]})).body).error;
  assert.equal(await start(),'invalid_request_limit');
  assert.deepEqual((await read()).sources,ids);
  renameSync(root,join(dir,'moved'));
  assert.equal(await start(),'source_unavailable');
  assert.deepEqual((await read()).sources,[]);
  writeFileSync(root,'file');
  assert.deepEqual((await read()).sources,[]);
  unlinkSync(root);
  mkdirSync(root);
  assert.deepEqual((await read()).sources,ids);
  assert.equal(await start(),'invalid_request_limit');
});

test('immediate mutations, independent registries and archived history never share a snapshot',async t=>{
  const sourceId='session-000000000000';
  const runs=[{id:'1',sourceId,status:'completed',finishedAt:1},{id:'2',sourceId,status:'running'}];
  const {registry,ids,rows,read,request}=await fixture(t,1,3,runs);
  const other=await fixture(t);
  const project=registry.list()[0];
  for (let i=0;i<4;i++) {
    assert.deepEqual((await read()).sources,ids);
    await project.detachSession(sourceId);
    assert.equal(JSON.parse((await request({start:sourceId})).body).error,'source_unavailable');
    assert.deepEqual((await read()).sources,ids.slice(1));
    await project.attachSession(sourceId);
    assert.deepEqual((await read()).sources,ids);
    registry.state.archivedSessionIds=[sourceId];
    const snapshot=await read();
    assert.deepEqual(snapshot.sources,ids.slice(1));
    assert.deepEqual(snapshot.runs.map(run=>run.id),['2']);
    assert.deepEqual((await other.read()).sources,ids);
    registry.state.archivedSessionIds=[];
    assert.deepEqual((await read()).runs.map(run=>run.id),['1','2']);
    rows[0].session.permission='read-only';
    assert.equal(JSON.parse((await request({start:sourceId})).body).error,'source_unavailable');
    rows[0].session.permission='workspace-write';
  }
});

test('one batch and one realpath/stat pair per valid root on each GET',async t=>{
  const view=await fixture(t,3,24);
  for (let i=0;i<2;i++) {
    const {counts,response}=await countedRead(view);
    assert.deepEqual(JSON.parse(response.body).sources,view.ids);
    assert.deepEqual(counts,{accounts:0,batches:1,realpaths:3,stats:3});
  }
  // A registry without the batch method must still resolve every session.
  view.registry.resolveBySessions=undefined;
  await view.registry.list()[0].detachSession(view.ids[0]);
  assert.deepEqual((await view.read()).sources,view.ids.slice(1));
  const single=await fixture(t,1,1);
  assert.deepEqual((await countedRead(single)).counts,{accounts:1,batches:0,realpaths:1,stats:1});
  single.states.clear();
  assert.deepEqual((await single.read()).sources,[]);
});
