import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createTeamClient, initialTeamSnapshot } from '../src/ui/team-client.js';

const id = 'a'.repeat(32);
const plan = {
  id,sourceId:'source',title:'Update dates',requestLimit:12,minutes:5,concurrency:2,
  tasks:[
    {id:'t3',title:'Edit',role:'implementer',brief:'Change the format.',files:['src/date.js'],
      dependsOn:[],gate:'approval',check:null},
    {id:'t7',title:'Review',role:'reviewer',brief:'Check the output.',files:[],
      dependsOn:['t3'],gate:'approval',check:null},
  ],
};
const idle = {
  teams:[],sources:['source'],concurrency:2,busy:false,historyUnavailable:false,
  checks:[{id:'node-test',label:'Node.js',command:'node --test'}],
};
function board(revision=1,changes={}) {
  const team = {
    ...plan,revision,status:'waiting',requests:4,createdAt:1,updatedAt:20,deadline:300001,
    notes:[],round:0,canRepair:true,
    tasks:plan.tasks.map(({brief,...task})=>({...task,status:task.role==='reviewer'?'approval':'passed',
      requests:2,round:0})),...changes,
  };
  return {...idle,busy:true,teams:[team]};
}

// Keep fetch fully controlled, including transports which deliver a response
// after abort. Timers only advance when a test explicitly ticks the clock.
function fixture(t,root='/') {
  const calls = [], updates = [];
  const {window,document} = globalThis;
  globalThis.window = new EventTarget();
  globalThis.document = {querySelector:key=>key==='meta[name="orbit-root"]'?{content:root}:null};
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(globalThis,'fetch',(path,options)=>{
    const reply = Promise.withResolvers();
    calls.push({path,options,body:JSON.parse(options.body),...reply});
    return reply.promise;
  });
  const client = createTeamClient(next=>updates.push(next));
  t.after(()=>{
    client.dispose();
    if (window===undefined) delete globalThis.window;
    else globalThis.window = window;
    if (document===undefined) delete globalThis.document;
    else globalThis.document = document;
  });
  return {client,calls,updates,get view(){return updates.at(-1);},async respond(data,status=200) {
    calls.at(-1).resolve(Response.json(data,{status}));
    await tick();
  }};
}

test('connect reads the mounted owner endpoint and writes only the reviewed action',async t=>{
  const f = fixture(t,'/workspace/');
  const {client,calls} = f;
  assert.equal(await client.refresh(),false);
  assert.equal(await client.start(plan),false);
  assert.equal(calls.length,0);
  const disconnect = client.connect();
  assert.equal(f.view.pending,true);
  assert.deepEqual(calls[0].body,{action:'list'});
  await f.respond(idle);
  assert.deepEqual(f.view,{...idle,pending:false});
  const first = board(1,{canRepair:false});
  first.teams[0].tasks[0].status = 'approval';
  first.teams[0].tasks[1].status = 'waiting';
  const actions = [
    [()=>client.start(plan),{action:'start',plan},first],
    [()=>client.approve(id,'t3',1),{action:'approve',id,taskId:'t3',revision:1},board(2)],
    [()=>client.note(id,2,'Check UTC'),{action:'note',id,revision:2,text:'Check UTC'},board(3)],
    [()=>client.repair(id,3,'Use UTC'),{action:'repair',id,revision:3,feedback:'Use UTC'},
      board(4,{canRepair:false,round:1,status:'running'})],
    [()=>client.cancel(id),{action:'cancel',id},{...board(5,{canRepair:false,status:'cancelled'}),busy:false}],
    [()=>client.refresh(),{action:'list'},idle],
  ];
  for (const [act,body,result] of actions) {
    const operation = act();
    assert.equal(f.view.pending,true);
    assert.deepEqual(calls.at(-1).body,body);
    await f.respond(result);
    assert.equal(await operation,true);
    assert.deepEqual(f.view,{...result,pending:false});
  }
  for (const {path,options} of calls) {
    assert.equal(path,'/workspace/orbit/teams');
    assert.equal(options.method,'POST');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.headers['content-type'],'application/json');
    assert.equal(options.headers['x-orbit-teams'],'1');
  }
  disconnect();
  assert.deepEqual(f.view,initialTeamSnapshot());
  assert.equal(await client.cancel(id),false);
  t.mock.timers.tick(60000);
  assert.equal(calls.length,actions.length+1);
});

test('owner actions supersede a poll and remain single-flight until the reply settles',async t=>{
  const f = fixture(t,'//other.example/');
  const {client,calls} = f;
  client.connect();
  assert.equal(calls[0].path,'/orbit/teams');
  await f.respond(board());
  t.mock.timers.tick(2000);
  const poll = calls[1];
  assert.equal(poll.options.priority,'low');
  assert.equal(f.view.pending,false);
  const action = client.approve(id,'t7',1);
  assert.equal(poll.options.signal.aborted,true);
  assert.equal(await client.approve(id,'t7',1),false);
  assert.equal(await client.refresh(),false);
  assert.equal(await client.cancel(id),false);
  t.mock.timers.tick(4000);
  assert.equal(calls.length,3);
  await f.respond(board(2,{status:'completed',canRepair:false}));
  assert.equal(await action,true);
  const count = f.updates.length;
  poll.resolve(Response.json({error:'forbidden'},{status:403}));
  await tick();
  assert.equal(f.updates.length,count);
  assert.equal(f.view.teams[0].revision,2);
});

test('a lost launch reply is unconfirmed and polls can only list, never resubmit',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  client.connect();
  await f.respond(idle);
  const submission = client.start(plan);
  assert.equal(await client.start(plan),false);
  calls[1].reject(Error('private exception'));
  assert.equal(await submission,false);
  assert.equal(f.view.error,'unconfirmed');
  t.mock.timers.tick(12000);
  await f.respond(board());
  assert.deepEqual(calls.map(call=>call.body.action),['list','start','list']);
  assert.equal(f.view.teams[0].id,id);
  assert.equal(await client.start(plan),false);
  assert.equal(calls.length,3);
});

test('launch requires an eligible source, a valid plan and a new team ID',async t=>{
  const f = fixture(t);
  f.client.connect();
  await f.respond(idle);
  assert.equal(await f.client.start({...plan,command:'ignored'}),false);
  assert.equal(f.view.error,'invalid_plan');
  assert.equal(await f.client.start({...plan,sourceId:'other'}),false);
  assert.equal(f.view.error,'source_unavailable');
  const refresh = f.client.refresh();
  await f.respond({...board(6,{status:'cancelled',canRepair:false}),busy:false});
  assert.equal(await refresh,true);
  assert.equal(await f.client.start(plan),false);
  assert.equal(f.view.error,'id_conflict');
  assert.deepEqual(f.calls.map(call=>call.body.action),['list','list']);
});

test('profiled starts need owner opt-in and send only validated IDs and both revisions on the team endpoint',async t=>{
  const f = fixture(t);
  const profiles = {revision:7,sourceRevision:'b'.repeat(32),bindings:[{taskId:'t7',roleId:'builtin-reader'}]};
  f.client.connect();
  await f.respond(idle);
  assert.equal(await f.client.start(plan,profiles),false);
  assert.equal(f.view.error,'profile_unavailable');
  document.querySelector = selector=>selector==='meta[name="orbit-profiles"][content="on"]'?{content:'on'}:null;
  assert.equal(await f.client.start(plan,{revision:7,bindings:profiles.bindings}),false);
  assert.equal(await f.client.start(plan,{...profiles,sourceRevision:'bad'}),false);
  assert.equal(await f.client.start(plan,{...profiles,instructions:'private'}),false);
  assert.equal(f.view.error,'invalid_plan');
  assert.equal(f.calls.length,1);
  const stale = f.client.start(plan,profiles);
  assert.equal(f.calls.at(-1).path,'/orbit/teams');
  assert.deepEqual(f.calls.at(-1).body,{action:'start',plan,profiles});
  await f.respond({error:'stale_revision'},409);
  assert.equal(await stale,false);
  assert.equal(f.view.error,'profile_unavailable');
  const updated = {...profiles,revision:8};
  const staleSource = f.client.start(plan,updated);
  await f.respond({error:'source_unavailable'},409);
  assert.equal(await staleSource,false);
  assert.equal(f.view.error,'source_unavailable');
  const current = {...updated,sourceRevision:'c'.repeat(32)};
  const fresh = f.client.start(plan,current);
  assert.deepEqual(f.calls.at(-1).body,{action:'start',plan,profiles:current});
  await f.respond(board());
  assert.equal(await fresh,true);
  assert.deepEqual(f.calls.map(call=>call.path),Array(4).fill('/orbit/teams'));
  assert.doesNotMatch(JSON.stringify(f.updates),/private|builtin-reader|bindings|sourceRevision/);
});

test('disconnect and dispose invalidate late replies and allow a fresh Strict Mode connection',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  const old = client.connect();
  client.dispose();
  assert.equal(calls[0].options.signal.aborted,true);
  const disconnect = client.connect();
  old();
  await f.respond(board());
  calls[0].resolve(Response.json(idle));
  await tick();
  assert.equal(f.view.teams[0].revision,1);
  const note = client.note(id,1,'Check the dates');
  disconnect();
  assert.equal(calls[2].options.signal.aborted,true);
  const count = f.updates.length;
  await f.respond(board(2));
  assert.equal(await note,false);
  assert.equal(f.updates.length,count);
  assert.deepEqual(f.view,initialTeamSnapshot());
  t.mock.timers.tick(60000);
  assert.equal(calls.length,3);
});

test('sign-out and revoked access forget private rows, block writes and stop polling',async t=>{
  const f = fixture(t);
  for (const status of [401,403,null]) {
    f.client.connect();
    await f.respond(board());
    const operation = f.client.repair(id,1,'Check the month');
    const call = f.calls.at(-1);
    if (status) call.resolve(new Response('private error',{status}));
    else {
      window.dispatchEvent(new Event('orbit:signout'));
      assert.equal(call.options.signal.aborted,true);
      call.resolve(Response.json(board(2)));
    }
    assert.equal(await operation,false);
    assert.deepEqual(f.view,{...initialTeamSnapshot(),error:'forbidden'});
    const count = f.calls.length;
    assert.equal(await f.client.refresh(),false);
    assert.equal(await f.client.note(id,1,'Ignored'),false);
    t.mock.timers.tick(60000);
    assert.equal(f.calls.length,count);
  }
});

test('stale revisions, historical teams and invalid actions never reach the host',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  client.connect();
  await f.respond(board(4));
  for (const [result,error] of [
    [()=>client.note(id,3,'Old'),'stale_revision'],
    [()=>client.repair(id,3,'Old'),'stale_revision'],
    [()=>client.approve(id,'t7',3),'stale_revision'],
    [()=>client.approve(id,'t3',4),'invalid_approval'],
    [()=>client.note(id,4,'  '),'invalid_note'],
    [()=>client.note(id,4,'x'.repeat(501)),'invalid_note'],
    [()=>client.repair(id,4,'x'.repeat(1601)),'invalid_feedback'],
    [()=>client.repair(id,4,'\0'),'invalid_feedback'],
    [()=>client.cancel('missing'),'inactive'],
  ]) {
    assert.equal(await result(),false);
    assert.equal(f.view.error,error);
  }
  assert.equal(calls.length,1);
  const refresh = client.refresh();
  const history = board(2,{historical:true,status:'interrupted',canRepair:false});
  const summary = history.teams[0];
  delete summary.title;
  delete summary.notes;
  summary.tasks = summary.tasks.map(({id,role,round,requests})=>({id,role,round,requests,status:'interrupted'}));
  await f.respond(history);
  assert.equal(await refresh,true);
  assert.deepEqual(f.view.teams,[summary]);
  assert.equal(await client.approve(id,'t7',2),false);
  assert.equal(await client.repair(id,2,'Fix'),false);
  assert.equal(await client.cancel(id),false);
  assert.equal(calls.length,2);
  const stale = client.refresh();
  await f.respond(board(5));
  assert.equal(await stale,false);
  assert.equal(f.view.teams[0].historical,true);
});

test('only safe server codes reach the panel and no failure resubmits feedback',async t=>{
  const f = fixture(t);
  f.client.connect();
  await f.respond(board());
  for (const error of ['stale_revision','invalid_approval','invalid_feedback','invalid_note',
    'repair_unavailable','inactive','private text','constructor']) {
    const action = f.client.note(id,1,'A note');
    await f.respond({error,message:'private detail'},409);
    assert.equal(await action,false);
    assert.equal(f.view.error,['private text','constructor'].includes(error)?'unconfirmed':error);
    assert.equal(f.view.pending,false);
  }
  assert.equal(f.calls.length,9);
  assert.doesNotMatch(JSON.stringify(f.updates),/private|constructor/);
});

test('invalid and regressing snapshots cannot replace the last good board or expose raw work',async t=>{
  const f = fixture(t);
  f.client.connect();
  const data = board(4);
  data.extra = data.teams[0].feedback = 'private';
  data.teams[0].code = 'private raw message';
  data.teams[0].tasks[1].evidence = {status:'private raw message'};
  Object.assign(data.teams[0].tasks[0],{brief:'private',handoff:'private',
    evidence:{status:'passed',passed:2,failed:0,output:'private'}});
  await f.respond(data);
  assert.doesNotMatch(JSON.stringify(f.view),/private/);
  assert.deepEqual(f.view.teams[0].tasks[0].evidence,{status:'passed',passed:2,failed:0});
  assert.deepEqual(f.view.teams[0].tasks[1].evidence,{status:'unknown'});
  const task = data.teams[0].tasks[0];
  for (const value of [null,{},board(3),{...idle,teams:[...data.teams,...data.teams]},
    {...idle,sources:[{}]},{...idle,busy:'false'},board(5,{tasks:null}),board(5,{tasks:[task,task]}),
    board(5,{tasks:[{...task,files:'private'}]}),board(5,{notes:[{text:{},at:0}]})]) {
    const request = f.client.refresh();
    await f.respond(value);
    assert.equal(await request,false);
    assert.equal(f.view.error,'unavailable');
    assert.equal(f.view.teams[0].revision,4);
  }
});
