import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { harness } from '../scripts/harness.js';

// Load the pinned schemas, but keep the journal and write barriers in memory.
const stock=harness();
const hook=registerHooks({
  resolve(name,context,next) {
    if (context.parentURL===new URL('../src/compare-history.js',import.meta.url).href &&
        ['zod','@deepseek-ai/dsh-storage-domain'].includes(name))
      return {url:pathToFileURL(stock.resolve(name)).href,shortCircuit:true};
    return next(name,context);
  },
});
const {compareHistory}=await import('../src/compare-history.js').finally(()=>hook.deregister());

const id=n=>n.toString(16).padStart(32,'0');
const marker='private-marker';
function comparison(n,status='completed') {
  let session=n*8;
  const stage=role=>({role,status:'passed',requests:role==='judge'?1:2,inputTokens:10,outputTokens:null,
    sessionId:'session-orbit-'+id(session++)+(role==='reviewer'?'-review':'-worker'),handoff:marker});
  const variant=(id,mode,roles)=>({
    id,mode,status:'passed',requests:roles.length*2,startedAt:n+1,finishedAt:n+8,
    name:marker,focus:marker,issueSummary:marker,tree:'C:\\'+marker,branch:marker,files:[marker],
    added:3,removed:null,evidence:{status:'passed',passed:3,failed:0,checks:1,stale:false,output:marker},
    stages:roles.map(stage),
  });
  return {
    id:id(n),sourceId:'session-a',status,revision:7,review:true,createdAt:n,updatedAt:n+10,deadline:n+60000,
    requestLimit:24,requests:15,minutes:1,concurrency:2,
    title:marker,brief:marker,check:'node-test',base:'b'.repeat(40),reason:marker,messages:[marker],
    variants:[variant('a','flash',['editor','tester','reviewer']),
      variant('b','architect',['architect','editor','tester','reviewer'])],
    judge:stage('judge'),...(status==='completed' && {recommended:'a',finishedAt:n+10}),
  };
}

function journal(initial) {
  const state={value:initial,writes:0,closes:0};
  state.open=async spec=>{
    state.spec=spec;
    return {global:{
      get:()=>state.value??spec.global.initial,
      async set(value) {
        state.writes++;
        await state.beforeWrite?.(value);
        state.value=structuredClone(value);
      },
    },async close(){state.closes++;}};
  };
  return state;
}

test('durable comparison summaries keep counts, unknowns and safe IDs without retaining private text',async()=>{
  const storage=journal();
  const history=await compareHistory(storage);
  assert.equal(storage.spec.name,'orbit_comparisons');
  assert.deepEqual(history.list(),[]);
  const input=comparison(1);
  input.code=marker;
  input.variants[0].code=marker;
  input.variants[0].stages[0].sessionId='C:\\'+marker;
  const pending=history.save([input]);
  input.variants[0].evidence.passed=999;
  assert.equal(await pending,true);
  assert(storage.spec.global.schema.safeParse(storage.value).success);
  assert.doesNotMatch(JSON.stringify(storage.value),
    /private-marker|brief|command|title|messages|focus|files|handoff|tree|branch|issueSummary|reason|node-test|base/);
  const [row]=history.list();
  assert.equal(row.historical,true);
  assert.equal(row.sourceId,'session-a');
  assert.equal(row.requests,15);
  assert.equal(row.recommended,'a');
  assert.equal(row.winner,undefined);
  assert.equal(row.judge.requests,1);
  assert.equal(row.variants[1].mode,'architect');
  assert.equal(row.variants[1].stages[0].inputTokens,10);
  assert.equal(row.variants[1].stages[0].outputTokens,null);
  assert.equal(row.variants[1].stages[3].sessionId,input.variants[1].stages[3].sessionId);
  assert.equal(row.variants[0].added,3);
  assert.equal(row.variants[0].removed,null);
  assert.deepEqual(row.variants[0].evidence,{status:'passed',passed:3,failed:0,checks:1,stale:false});
  row.variants[0].evidence.passed=0;
  assert.equal(history.list()[0].variants[0].evidence.passed,3);
  assert.equal(storage.value.comparisons[0].variants[0].evidence.passed,3);
  await history.close();
});

test('restart interrupts unfinished alternatives, stages and judges and locks every historical ID',async()=>{
  const storage=journal();
  const first=await compareHistory(storage);
  const states=['preparing','running','completed','cancelled','failed','interrupted'];
  const rows=states.map((status,i)=>comparison(i,status));
  rows[0].variants[0].status='waiting';
  rows[0].variants[0].stages[0].status='waiting';
  rows[1].variants[0].status='running';
  rows[1].variants[0].stages[1].status='running';
  rows[1].judge.status='running';
  rows[4].code='request_limit';
  assert.equal(await first.save(rows),true);
  await first.close();
  const second=await compareHistory(storage);
  const row=n=>second.list().find(r=>r.id===id(n));
  for (let n=0;n<states.length;n++) {
    assert.equal(row(n).status,n<2?'interrupted':states[n]);
    assert(row(n).historical);
    assert(second.has(id(n)));
    assert.equal(await second.save([comparison(n)]),false);
  }
  assert.equal(row(0).variants[0].status,'interrupted');
  assert.equal(row(0).variants[0].stages[0].status,'interrupted');
  assert.equal(row(1).variants[0].stages[1].status,'interrupted');
  assert.equal(row(1).variants[1].status,'passed');
  assert.equal(row(1).judge.status,'interrupted');
  assert.equal(row(4).code,'request_limit');
  assert.equal(storage.writes,1);
  assert.equal(await second.save([comparison(10),...second.list()]),true);
  assert.equal(storage.value.comparisons.find(r=>r.id===id(1)).status,'interrupted');
  await second.close();
});

test('one newer owner choice can differ from the recommendation and cannot be undone or replayed',async()=>{
  const storage=journal();
  const history=await compareHistory(storage);
  const run=comparison(1);
  assert(await history.save([run]));
  assert.equal(await history.save([{...run,revision:6}]),false);
  assert.equal(await history.save([{...run,winner:'a'}]),false);
  assert.equal(await history.save([{...comparison(1,'running'),revision:8}]),false);
  assert(await history.save([{...run,revision:8,winner:'b'}]));
  assert.equal(await history.save([{...run,revision:9,winner:'a'}]),false);
  assert.equal(await history.save([{...run,revision:9}]),false);
  assert.equal(history.unavailable,false);
  assert.equal(storage.writes,2);
  await history.close();
  const reopened=await compareHistory(storage);
  assert.equal(reopened.list()[0].recommended,'a');
  assert.equal(reopened.list()[0].winner,'b');
  assert.equal(await reopened.save([{...run,revision:9,winner:'a'}]),false);
  await reopened.close();
});

test('without review only a previously passing alternative is eligible for a choice',async()=>{
  const history=await compareHistory(journal());
  const run=comparison(1);
  run.review=false;
  delete run.judge;
  delete run.recommended;
  run.requests=10;
  for (const variant of run.variants) {
    variant.stages.pop();
    variant.requests-=2;
  }
  const failed=structuredClone(run);
  const b=failed.variants[1];
  b.status=b.stages.at(-1).status='failed';
  b.evidence={status:'failed',passed:0,failed:1,checks:1};
  assert(await history.save([failed]));
  assert.equal(await history.save([{...run,winner:'b',revision:8}]),false);
  assert(await history.save([{...failed,winner:'a',revision:8}]));
  assert.equal(history.list()[0].variants[1].evidence.failed,1);
  await history.close();
});

test('keep 32 summaries, prioritize in-progress work and remember retired IDs across restarts',async()=>{
  const storage=journal();
  const first=await compareHistory(storage);
  const rows=Array.from({length:35},(_,i)=>comparison(i));
  rows[0]=comparison(0,'running');
  assert(await first.save(rows));
  assert.deepEqual(first.list().map(row=>row.id),[id(0),...Array.from({length:31},(_,i)=>id(34-i))]);
  assert.equal(storage.value.retired.length,3);
  assert(first.has(id(1)));
  await first.close();
  const second=await compareHistory(storage);
  for (let n=0;n<35;n++) assert(second.has(id(n)));
  assert.equal(await second.save([comparison(1)]),false);
  assert(await second.save([comparison(35,'preparing')]));
  assert.equal(second.list()[0].id,id(35));
  assert.equal(second.list().length,32);
  assert.equal(storage.value.retired.length,4);
  await second.close();
});

test('a full ledger allows updates but refuses new IDs without discarding earlier reservations',async()=>{
  const storage=journal({retired:Array.from({length:4096},(_,i)=>id(i)),comparisons:[]});
  const history=await compareHistory(storage);
  assert.equal(history.full,false);
  assert(await history.save(Array.from({length:32},(_,i)=>comparison(4096+i))));
  assert.equal(history.full,true);
  assert.equal(await history.save([comparison(4128)]),false);
  assert.equal(history.has(id(4128)),false);
  assert(await history.save([{...comparison(4127),revision:8,winner:'a'}]));
  assert.equal(history.has(id(0)),true);
  assert.equal(history.unavailable,false);
  assert.equal(storage.value.retired.length,4096);
  await history.close();
});

test('reserve immediately, expose only committed revisions and drain pending writes before close',async()=>{
  const storage=journal();
  const history=await compareHistory(storage);
  const started=[Promise.withResolvers(),Promise.withResolvers()];
  const release=[Promise.withResolvers(),Promise.withResolvers()];
  storage.beforeWrite=()=>{
    const index=storage.writes-1;
    started[index].resolve();
    return release[index].promise;
  };
  const first=history.save([comparison(1,'preparing')]);
  assert(history.has(id(1)));
  assert.deepEqual(history.list(),[]);
  const second=history.save([{...comparison(1,'running'),revision:8}]);
  const close=history.close();
  await started[0].promise;
  assert.equal(storage.writes,1);
  release[0].resolve();
  assert(await first);
  await started[1].promise;
  assert.equal(storage.value.comparisons[0].status,'preparing');
  assert.equal(history.list()[0].status,'preparing');
  assert.equal(storage.closes,0);
  release[1].resolve();
  assert(await second);
  await Promise.all([close,history.close()]);
  assert.equal(storage.value.comparisons[0].revision,8);
  assert.equal(storage.closes,1);
  assert.equal(await history.save([comparison(2)]),false);
});

test('unavailable storage, bad records and unverified choices fail closed without resetting history',async()=>{
  const run=comparison(1);
  const stale=structuredClone(run);
  stale.variants[0].evidence.stale=true;
  const missing=structuredClone(run);
  delete missing.variants[0].evidence.failed;
  const repeated=structuredClone(run);
  repeated.variants[0].evidence.checks=2;
  const failed=structuredClone(run);
  failed.variants[1].status='failed';
  delete failed.recommended;
  for (const storage of [{open(){throw Error(marker);}},journal({comparisons:[],retired:[marker]}),
    journal({comparisons:[run],retired:[run.id]}),journal({comparisons:[run,run],retired:[]})]) {
    const history=await compareHistory(storage);
    assert(history.unavailable);
    assert.deepEqual(history.list(),[]);
    assert.equal(await history.save([run]),false);
    await history.close();
  }
  for (const bad of [stale,missing,repeated,{...run,requests:25},{...run,requests:14},
    {...run,winner:'c'},{...failed,winner:'b'},
    {...run,variants:[run.variants[0],run.variants[0]]},{...comparison(1,'running'),winner:'a'}]) {
    const storage=journal();
    const history=await compareHistory(storage);
    assert.equal(await history.save([bad]),false);
    assert(history.unavailable);
    assert.equal(storage.writes,0);
    await history.close();
  }
});

test('a failed write stops queued reservations and preserves the last acknowledged snapshot',async()=>{
  const storage=journal();
  const history=await compareHistory(storage);
  assert(await history.save([comparison(1)]));
  storage.beforeWrite=()=>{throw Error(marker);};
  const results=await Promise.all([history.save([comparison(2)]),history.save([comparison(3)])]);
  assert.deepEqual(results,[false,false]);
  assert(history.unavailable);
  assert.deepEqual(history.list().map(row=>row.id),[id(1)]);
  assert.equal(await history.save([comparison(4)]),false);
  assert.equal(storage.writes,2);
  assert.equal(storage.value.comparisons[0].id,id(1));
  await history.close();
});
