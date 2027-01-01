import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createCompareClient, initialCompareSnapshot } from '../src/ui/compare-client.js';

const id = 'c'.repeat(32);
const sourceRevision='b'.repeat(32);
const plan = {
  id,sourceId:'source',title:'Format dates',brief:'Handle UTC dates.',files:['src/date.js'],
  check:'node-test',review:true,requestLimit:24,minutes:5,concurrency:2,
  variants:[
    {id:'a',name:'Small',focus:'Change few lines.',mode:'flash'},
    {id:'b',name:'Clear',focus:'Prefer readability.',mode:'architect'},
  ],
};
const idle = {
  comparisons:[],sources:[{id:'source',route:'account',revision:sourceRevision}],concurrency:2,busy:false,historyUnavailable:false,historyFull:false,
  checks:[{id:'node-test',label:'Node.js',command:'node --test'}],
};
function board(status='completed',revision=4,changes={}) {
  const busy = ['preparing','running'].includes(status);
  const {brief,files,variants,...settings} = plan;
  const run = {
    ...settings,status,revision,requests:0,createdAt:1,updatedAt:20,deadline:300001,
    variants:variants.map(({focus,...v})=>({...v,status:busy?'waiting':status,requests:0,stages:[]})),
  };
  if (status==='completed') {
    for (const item of run.variants) {
      const roles = ['editor','tester','reviewer'];
      if (item.mode==='architect') roles.unshift('architect');
      item.stages = roles.map(role=>({role,status:'passed',requests:2}));
      Object.assign(item.stages[0],{inputTokens:120,outputTokens:null});
      Object.assign(item,{status:'passed',requests:roles.length*2,files,added:null,removed:0,
        evidence:{status:'passed',passed:3,failed:0}});
      run.requests += item.requests;
    }
    run.judge = {role:'judge',status:'passed',requests:1};
    run.requests++;
    run.recommended = 'b';
    run.reason = 'Smaller change.';
  }
  Object.assign(run,changes);
  return {...idle,busy,comparisons:[run]};
}

// Deliberately allow the transport to deliver late replies after abort.
function fixture(t,root='/') {
  const calls = [], updates = [];
  const {window,document} = globalThis;
  globalThis.window = new EventTarget();
  globalThis.document = {querySelector:()=>({content:root})};
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(globalThis,'fetch',(path,options)=>{
    const reply = Promise.withResolvers();
    calls.push({path,options,body:JSON.parse(options.body),...reply});
    return reply.promise;
  });
  const client = createCompareClient(next=>updates.push(next));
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

test('only explicit start carries consent, with a validated plan and the mounted owner route',async t=>{
  const f = fixture(t,'/workspace/');
  const {client,calls} = f;
  assert.equal(await client.start(plan,sourceRevision),false);
  assert.equal(await client.refresh(),false);
  assert.equal(calls.length,0);
  const disconnect = client.connect();
  assert.equal(client.connect(),disconnect);
  assert.equal(f.view.pending,true);
  assert.deepEqual(calls[0].body,{action:'list'});
  await f.respond(idle);
  assert.deepEqual(f.view,{...idle,pending:false});
  t.mock.timers.tick(60000);
  assert.equal(calls.length,1);
  const actions = [
    [()=>client.start(plan,sourceRevision),{action:'start',plan,sourceRevision,confirmed:true},board('preparing',0)],
    [()=>client.cancel(id),{action:'cancel',id},board('cancelled',1)],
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
    assert.equal(path,'/workspace/orbit/compare');
    assert.equal(options.method,'POST');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.headers['content-type'],'application/json');
    assert.equal(options.headers['x-orbit-compare'],'1');
  }
  disconnect();
  assert.deepEqual(f.view,initialCompareSnapshot());
});

test('a start requires a fresh id, eligible source, offered check, available host and valid budget',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  client.connect();
  await f.respond(idle);
  assert.equal(await client.start(plan,'0'.repeat(32)),false);
  assert.equal(f.view.error,'source_unavailable');
  for (const [change,error] of [
    [{confirmed:true},'invalid_plan'],[{requestLimit:14},'invalid_plan'],[{sourceId:'gone'},'source_unavailable'],
    [{check:'npm-test'},'invalid_plan'],
  ]) {
    assert.equal(await client.start({...plan,...change},sourceRevision),false);
    assert.equal(f.view.error,error);
  }
  for (const [value,error] of [
    [{...idle,historyUnavailable:true},'history_unavailable'],[{...idle,historyFull:true},'history_full'],
    [board('running'),'busy'],[board(),'id_conflict'],
  ]) {
    const refresh = client.refresh();
    await f.respond(value);
    assert.equal(await refresh,true);
    assert.equal(await client.start(plan,sourceRevision),false);
    assert.equal(f.view.error,error);
  }
  assert.equal(calls.length,5);
  assert.ok(calls.every(call=>call.body.action==='list'));
});

test('only one busy poll runs, cancellation supersedes it and a late denial cannot clear newer data',async t=>{
  const f = fixture(t,'//other.example/');
  const {client,calls} = f;
  client.connect();
  assert.equal(calls[0].path,'/orbit/compare');
  await f.respond(board('running',1));
  t.mock.timers.tick(2000);
  const poll = calls[1];
  assert.deepEqual(poll.body,{action:'list'});
  assert.equal(poll.options.priority,'low');
  assert.equal(f.view.pending,false);
  t.mock.timers.tick(9000);
  const cancel = client.cancel(id);
  assert.equal(poll.options.signal.aborted,true);
  assert.equal(await client.cancel(id),false);
  assert.equal(await client.refresh(),false);
  assert.equal(await client.start(plan,sourceRevision),false);
  await f.respond(board('cancelled',2));
  assert.equal(await cancel,true);
  const count = f.updates.length;
  poll.resolve(new Response(null,{status:403}));
  await tick();
  assert.equal(f.updates.length,count);
  assert.equal(f.view.comparisons[0].status,'cancelled');
  t.mock.timers.tick(60000);
  assert.equal(calls.length,3);
});

test('polling tracks the active run through settlement and stops once idle',async t=>{
  const f = fixture(t);
  f.client.connect();
  await f.respond(board('preparing',0));
  t.mock.timers.tick(2000);
  await f.respond(board('running',1));
  assert.equal(f.view.comparisons[0].status,'running');
  t.mock.timers.tick(2000);
  await f.respond({...board(),busy:true});
  assert.equal(await f.client.choose(id,'a',4),false);
  assert.equal(f.view.error,'busy');
  t.mock.timers.tick(2000);
  await f.respond(board());
  assert.equal(f.view.busy,false);
  assert.equal(f.view.error,undefined);
  t.mock.timers.tick(60000);
  assert.deepEqual(f.calls.map(call=>call.body.action),['list','list','list','list']);
});

test('lost launch replies allow a reconciliation read but never replay a mutation',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  client.connect();
  await f.respond(idle);
  const start = client.start(plan,sourceRevision);
  assert.equal(await client.start(plan,sourceRevision),false);
  calls[1].reject(Error('private transport detail'));
  assert.equal(await start,false);
  assert.equal(f.view.error,'unconfirmed');
  assert.equal(await client.start(plan,sourceRevision),false);
  t.mock.timers.tick(2000);
  await f.respond(board());
  t.mock.timers.tick(60000);
  assert.deepEqual(calls.map(c=>c.body.action),['list','start','list']);
  assert.equal(f.view.comparisons[0].id,id);
  assert.equal(await client.start(plan,sourceRevision),false);
  assert.doesNotMatch(JSON.stringify(f.updates),/private|confirmed":true|Handle UTC/);
});

test('only a current, checked alternative can win, independently of the recommendation',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  client.connect();
  await f.respond(board());
  assert.equal(await client.cancel(id),false);
  assert.equal(await client.choose(id,'a',3),false);
  assert.equal(f.view.error,'stale_revision');
  assert.equal(await client.choose(id,'c',4),false);
  assert.equal(f.view.error,'invalid_choice');
  const choice = client.choose(id,'a',4);
  assert.deepEqual(calls[1].body,{action:'choose',id,variantId:'a',revision:4});
  assert.equal(await client.choose(id,'b',4),false);
  await f.respond(board('completed',5,{winner:'a'}));
  assert.equal(await choice,true);
  assert.equal(await client.choose(id,'b',5),false);
  assert.equal(f.view.error,'already_chosen');
  assert.equal(calls.length,2);
  const stale = client.refresh();
  await f.respond(board('completed',6));
  assert.equal(await stale,false);
  assert.equal(f.view.comparisons[0].winner,'a');
});

test('a mismatched reply cannot confirm a choice, and unavailable history blocks recording it',async t=>{
  const f = fixture(t);
  f.client.connect();
  await f.respond({...board(),historyUnavailable:true});
  assert.equal(await f.client.choose(id,'a',4),false);
  assert.equal(f.view.error,'history_unavailable');
  const refresh = f.client.refresh();
  await f.respond(board());
  assert.equal(await refresh,true);
  const choice = f.client.choose(id,'a',4);
  await f.respond(board('completed',5,{winner:'b'}));
  assert.equal(await choice,false);
  assert.equal(f.view.error,'unconfirmed');
  assert.equal(await f.client.choose(id,'a',4),false);
  t.mock.timers.tick(2000);
  await f.respond(board('completed',5,{winner:'b'}));
  assert.equal(f.view.comparisons[0].winner,'b');
  assert.deepEqual(f.calls.map(call=>call.body.action),['list','list','choose','list']);
});

test('unknown, failed, stale and incomplete checks cannot authorize a choice',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  client.connect();
  await f.respond(board('running',1));
  assert.equal(await client.choose(id,'a',1),false);
  for (const change of [
    {status:'failed'},{evidence:undefined},{evidence:{status:'passed',passed:1}},
    ...[{status:'unknown'},{failed:1},{passed:0},{stale:true},{checks:2}].map(fields=>({
      evidence:{status:'passed',passed:1,failed:0,...fields},
    })),
  ]) {
    const data = board();
    Object.assign(data.comparisons[0].variants[0],change);
    const refresh = client.refresh();
    await f.respond(data);
    assert.equal(await refresh,true);
    assert.equal(await client.choose(id,'a',4),false);
    assert.equal(f.view.error,'invalid_choice');
  }
  assert.ok(calls.every(call=>call.body.action==='list'));
});

test('history can replace a live run on restart but cannot become actionable again',async t=>{
  const f = fixture(t);
  f.client.connect();
  await f.respond(board());
  const history = board('completed',2,{historical:true});
  const run = history.comparisons[0];
  delete run.title;
  delete run.check;
  delete run.reason;
  run.variants = run.variants.map(({name,files,...row})=>row);
  const refresh = f.client.refresh();
  await f.respond(history);
  assert.equal(await refresh,true);
  assert.deepEqual(f.view.comparisons,[run]);
  assert.equal(await f.client.choose(id,'a',2),false);
  assert.equal(await f.client.cancel(id),false);
  const stale = f.client.refresh();
  await f.respond(board());
  assert.equal(await stale,false);
  assert.equal(f.view.comparisons[0].historical,true);
  assert.equal(f.calls.length,3);
});

test('disconnect, disposal and revoked access invalidate late replies and erase private state',async t=>{
  const f = fixture(t);
  const {client,calls} = f;
  const old = client.connect();
  client.dispose();
  assert.equal(calls[0].options.signal.aborted,true);
  for (const reason of ['disconnect','signout',401,403]) {
    const disconnect = client.connect();
    old();
    await f.respond(board('running'));
    calls[0].resolve(Response.json(idle));
    await tick();
    const cancel = client.cancel(id);
    const call = calls.at(-1);
    if (typeof reason==='number') call.resolve(new Response('private',{status:reason}));
    else {
      if (reason==='disconnect') disconnect();
      else window.dispatchEvent(new Event('orbit:signout'));
      assert.equal(call.options.signal.aborted,true);
      call.resolve(Response.json(board('cancelled',5)));
    }
    assert.equal(await cancel,false);
    const empty = initialCompareSnapshot();
    if (reason!=='disconnect') empty.error = 'forbidden';
    assert.deepEqual(f.view,empty);
    const count = calls.length;
    assert.equal(await client.refresh(),false);
    assert.equal(await client.cancel(id),false);
    t.mock.timers.tick(60000);
    assert.equal(calls.length,count);
  }
});

test('only known server errors and selected display fields reach the panel',async t=>{
  const f = fixture(t);
  f.client.connect();
  const data = board();
  const run = data.comparisons[0], item = run.variants[0];
  data.extra = run.brief = run.judge.message = item.focus = item.stages[0].handoff = item.evidence.output = 'private';
  run.files = ['private'];
  run.code = 'private detail';
  await f.respond(data);
  assert.deepEqual(f.view,{...board(),pending:false});
  for (const error of ['stale_revision','already_chosen','private']) {
    const choice = f.client.choose(id,'a',4);
    await f.respond({error,message:'private'},409);
    assert.equal(await choice,false);
    assert.equal(f.view.error,error==='private'?'unconfirmed':error);
    assert.equal(f.view.pending,false);
  }
  assert.doesNotMatch(JSON.stringify(f.updates),/private/);
});

test('invalid snapshots and regressing revisions cannot replace the last valid view',async t=>{
  const f = fixture(t);
  f.client.connect();
  await f.respond(board());
  const [run] = board().comparisons;
  const [a,b] = run.variants;
  for (const value of [null,{},board('completed',3),{...idle,comparisons:[run,run]},
    {...idle,sources:[{}]},{...idle,busy:0},board('completed',5,{variants:[a,a]}),
    ...[{files:'raw'},{stages:null},{stages:[{role:'judge',status:'passed'}]},
      {stages:[{role:'editor',status:'passed',sessionId:'not-a-session'}]},
      {evidence:{status:'passed',passed:'2',failed:0}}]
      .map(fields=>board('completed',5,{variants:[{...a,...fields},b]})),
  ]) {
    const refresh = f.client.refresh();
    await f.respond(value);
    assert.equal(await refresh,false);
    assert.equal(f.view.error,'unavailable');
    assert.deepEqual(f.view.comparisons,[run]);
  }
});
