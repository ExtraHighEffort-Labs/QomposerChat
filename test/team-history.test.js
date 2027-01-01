import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { harness } from '../scripts/harness.js';

// Resolve the real schema dependencies from the pinned installation.
// All journal data and durability barriers stay in this in-memory domain.
const stock=harness();
const hook=registerHooks({
  resolve(name,context,next) {
    if (context.parentURL===new URL('../src/team-history.js',import.meta.url).href &&
        ['zod','@deepseek-ai/dsh-storage-domain'].includes(name))
      return {url:pathToFileURL(stock.resolve(name)).href,shortCircuit:true};
    return next(name,context);
  },
});
const {teamHistory}=await import('../src/team-history.js').finally(()=>hook.deregister());

const id=n=>n.toString(16).padStart(32,'0');
const marker='private-marker';
const sessionId='session-orbit-'+id(103)+'-review';
function team(n,status='completed') {
  return {
    id:id(n),sourceId:'session-a',status,revision:7,round:1,createdAt:n,updatedAt:n+10,deadline:n+60000,
    requestLimit:20,requests:8,minutes:1,concurrency:2,canRepair:true,
    title:marker,tree:'C:\\'+marker,branch:marker,notes:[{text:marker,at:1}],feedback:marker,
    tasks:[
      {id:'t2',role:'implementer',status:'passed',round:0,requests:2,files:[marker],title:marker,brief:marker},
      {id:'t5',role:'tester',status:'passed',round:1,requests:2,command:marker,check:'node-test',
        evidence:{status:'passed',passed:3,failed:0,checks:1,stale:false,output:marker,command:marker}},
      {id:'t8',role:'reviewer',status:status==='waiting'?'approval':'passed',round:1,
        requests:2,sessionId,handoff:marker},
      {id:'repair',role:'integrator',status:'passed',round:1,requests:2,brief:marker},
    ],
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

test('history stores only bounded summaries and returns detached, non-actionable records',async()=>{
  const storage=journal();
  const history=await teamHistory(storage);
  assert.equal(storage.spec.name,'orbit_teams');
  assert.deepEqual(history.list(),[]);
  const input=team(1,'waiting');
  input.code=marker;
  input.tasks[0].sessionId='C:\\'+marker;
  input.tasks[0].code=marker;
  const pending=history.save([input]);
  input.tasks[1].evidence.passed=999;
  assert.equal(await pending,true);
  assert(storage.spec.global.schema.safeParse(storage.value).success);
  assert.doesNotMatch(JSON.stringify(storage.value),/private-marker|brief|command|title|notes|feedback|files|handoff|tree|branch|node-test/);
  const [row]=history.list();
  assert.equal(row.historical,true);
  assert.equal(row.canRepair,false);
  assert.equal(row.sourceId,'session-a');
  assert.equal(row.requests,8);
  assert.equal(row.tasks[2].sessionId,sessionId);
  assert.equal(row.tasks[3].round,1);
  assert.deepEqual(row.tasks[1].evidence,{status:'passed',passed:3,failed:0,checks:1,stale:false});
  row.tasks[1].evidence.passed=0;
  assert.equal(history.list()[0].tasks[1].evidence.passed,3);
  assert.equal(storage.value.teams[0].tasks[1].evidence.passed,3);
  await history.close();
});

test('startup interrupts pending tasks and approval waits, preserves terminal results and never replays',async()=>{
  const storage=journal();
  const first=await teamHistory(storage);
  const states=['preparing','running','waiting','completed','cancelled','failed','interrupted'];
  const teams=states.map((status,i)=>team(i,status));
  teams[0].tasks[0].status='waiting';
  teams[1].tasks[0].status='running';
  teams[5].tasks[0].status='failed';
  teams[5].code='request_limit';
  teams[5].finishedAt=15;
  assert.equal(await first.save(teams),true);
  await first.close();
  const second=await teamHistory(storage);
  const row=n=>second.list().find(r=>r.id===id(n));
  for (let n=0;n<3;n++) {
    assert.equal(row(n).status,'interrupted');
    assert.equal(row(n).canRepair,false);
    assert.equal(row(n).tasks[n===2?2:0].status,'interrupted');
    assert.equal(row(n).tasks[1].status,'passed');
    assert(second.has(id(n)));
    assert.equal(await second.save([team(n,'preparing')]),false);
  }
  for (let n=3;n<states.length;n++) assert.equal(row(n).status,states[n]);
  assert.equal(row(5).code,'request_limit');
  assert.equal(row(5).finishedAt,15);
  assert.equal(storage.writes,1);
  assert.equal(await second.save([team(9),...second.list()]),true);
  assert.equal(storage.value.teams.find(t=>t.id===id(2)).status,'interrupted');
  await second.close();
});

test('preserve the newest 32 summaries and remember evicted team IDs across restarts',async()=>{
  const storage=journal();
  const first=await teamHistory(storage);
  assert.equal(await first.save(Array.from({length:35},(_,i)=>team(i))),true);
  assert.deepEqual(first.list().map(row=>row.id),Array.from({length:32},(_,i)=>id(34-i)));
  assert.equal(storage.value.retired.length,3);
  assert(first.has(id(0)));
  await first.close();
  const second=await teamHistory(storage);
  for (let n=0;n<35;n++) assert(second.has(id(n)));
  assert.equal(await second.save([team(0)]),false);
  assert.equal(await second.save([team(35,'preparing')]),true);
  assert.equal(second.list()[0].id,id(35));
  assert.equal(second.list().length,32);
  assert.equal(storage.value.retired.length,4);
  await second.close();
});

test('a full retired ID ledger refuses new IDs without evicting replay protection',async()=>{
  const storage=journal({retired:Array.from({length:4096},(_,i)=>id(i)),teams:[]});
  const history=await teamHistory(storage);
  assert.equal(history.full,false);
  assert.equal(await history.save(Array.from({length:32},(_,i)=>team(4096+i))),true);
  assert.equal(history.full,true);
  assert.equal(await history.save([team(4128)]),false);
  assert.equal(history.has(id(4128)),false);
  assert.equal(await history.save([{...team(4127),revision:8}]),true);
  assert.equal(history.has(id(0)),true);
  assert.equal(history.unavailable,false);
  assert.equal(storage.value.retired.length,4096);
  await history.close();
});

test('reservations are immediate and each save and close waits for the correct durable write',async()=>{
  const storage=journal();
  const history=await teamHistory(storage);
  const started=[Promise.withResolvers(),Promise.withResolvers()];
  const release=[Promise.withResolvers(),Promise.withResolvers()];
  storage.beforeWrite=()=>{
    const index=storage.writes-1;
    started[index].resolve();
    return release[index].promise;
  };
  const finished=[];
  const first=history.save([team(1,'preparing')]).then(ok=>finished.push(ok));
  assert(history.has(id(1)));
  assert.deepEqual(history.list(),[]);
  const second=history.save([{...team(1,'running'),revision:8}]).then(ok=>finished.push(ok));
  const close=history.close();
  await started[0].promise;
  assert.deepEqual(finished,[]);
  assert.equal(storage.writes,1);
  release[0].resolve();
  await first;
  await started[1].promise;
  assert.equal(storage.value.teams[0].status,'preparing');
  assert.equal(history.list()[0].status,'preparing');
  assert.deepEqual(finished,[true]);
  assert.equal(storage.closes,0);
  release[1].resolve();
  await Promise.all([second,close,history.close()]);
  assert.deepEqual(finished,[true,true]);
  assert.equal(storage.value.teams[0].revision,8);
  assert.equal(storage.closes,1);
  assert.equal(await history.save([team(2)]),false);
});

test('opening, validation and queued write failures fail closed without resetting a journal',async()=>{
  for (const storage of [{open(){throw Error(marker);}},journal({teams:[],retired:[marker]})]) {
    const history=await teamHistory(storage);
    assert(history.unavailable);
    assert.deepEqual(history.list(),[]);
    assert.equal(await history.save([team(1)]),false);
    await history.close();
  }
  const storage=journal();
  const history=await teamHistory(storage);
  assert.equal(await history.save([team(1)]),true);
  assert.equal(await history.save([{...team(1),revision:6}]),false);
  assert.equal(await history.save([{...team(1,'preparing'),revision:8}]),false);
  assert.equal(history.unavailable,false);
  assert.equal(await history.save([{...team(2),requests:101}]),false);
  assert(history.unavailable);
  assert.equal(storage.writes,1);
  await history.close();
  const reopened=await teamHistory(storage);
  storage.beforeWrite=()=>{throw Error(marker);};
  const results=await Promise.all([reopened.save([team(2)]),reopened.save([team(3)])]);
  assert.deepEqual(results,[false,false]);
  assert(reopened.unavailable);
  assert.deepEqual(reopened.list().map(row=>row.id),[id(1)]);
  assert.equal(await reopened.save([team(4)]),false);
  assert.equal(storage.writes,2);
  assert.equal(storage.value.teams[0].id,id(1));
  await reopened.close();
});
