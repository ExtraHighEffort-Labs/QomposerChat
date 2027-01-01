import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { parseTeamRequest, teamRoute } from '../src/team-route.js';

const id='a'.repeat(32);
const plan={id,sourceId:'session-a',title:'Totals',requestLimit:4,minutes:1,concurrency:2,tasks:[
  {id:'t2',title:'Update',role:'implementer',brief:'Change "x: y" in src\\fee.js.',
    files:['src/fee.js'],dependsOn:[],gate:'completion',check:null},
  {id:'t8',title:'Review',role:'reviewer',brief:'Check the change.',
    files:[],dependsOn:['t2'],gate:'approval',check:null},
]};
const approval={action:'approve',id,taskId:'t8',revision:0};
const note={action:'note',id,revision:1,text:'Look at "a:b".\nThen check tax.'};
const repair={action:'repair',id,revision:2,feedback:'Round the total.'};
const headers={host:'localhost:7111',origin:'http://localhost:7111','sec-fetch-site':'same-origin',
  'content-type':'application/json; charset=UTF-8','x-orbit-teams':'1'};
const snapshot={teams:[],sources:[plan.sourceId],concurrency:2,busy:false,historyUnavailable:false,checks:[]};
const owner=()=>({principal:{kind:'owner'},signal:new AbortController().signal});

async function request(handle,options={}) {
  const {chunks=[Buffer.from('{"action":"list"}')],peer=owner(),...overrides}=options;
  const req=Object.assign(Readable.from(chunks),{url:'/orbit/teams',method:'POST',headers},overrides);
  const res={writeHead(status,head){this.status=status;this.headers=head;},end(json){this.body=JSON.parse(json);}};
  const route=teamRoute(handle,2);
  assert.deepEqual([route.kind,route.path,route.auth],['exact','/orbit/teams','required']);
  await route.handler(req,res,peer);
  assert.match(res.headers['Cache-Control'],/private, no-store/);
  assert.match(res.headers['Content-Type'],/^application\/json/);
  assert.equal(res.headers['X-Content-Type-Options'],'nosniff');
  return res;
}

test('only exact team actions and canonical plans reach the controller',async()=>{
  for (const input of [{action:'list'},{action:'cancel',id},approval,note,repair,
    {...note,text:'x'.repeat(500)},{...repair,feedback:'x'.repeat(1600)},
    {action:'start',plan:{...plan,title:' Totals '}}]) {
    const peer=owner();
    let received;
    const result=await request((value,actual,current)=>{
      received={value,actual,admitted:current()};
      return snapshot;
    },{chunks:[Buffer.from(JSON.stringify(input))],peer});
    assert.equal(result.status,200);
    assert.deepEqual(result.body,snapshot);
    assert.equal(received.actual,peer);
    assert.equal(received.admitted,true);
    assert.deepEqual(received.value,input.action==='start'?{action:'start',plan}:input);
  }
  for (const bad of [null,[],{},'list',{action:'constructor'},{action:'list',id},
    {action:'start'},{action:'start',plan,model:'override'},{action:'cancel',id,revision:1},
    {action:'cancel',id:'A'.repeat(32)},{action:'cancel',id:[id]},
    {...approval,taskId:'t0'},{...approval,taskId:'repair'},{...approval,revision:-1},
    {...approval,revision:1.5},{...approval,revision:Number.MAX_SAFE_INTEGER+1},
    {...note,revision:'1'},{...note,text:'\ud800'},{...note,text:'  '},{...note,text:'x'.repeat(501)},
    {...repair,feedback:'\0'},{...repair,feedback:'\n\t'},{...repair,feedback:'x'.repeat(1601)},
    {...repair,feedback:undefined},{...repair,command:'override'}]) {
    assert.throws(()=>parseTeamRequest(JSON.stringify(bad)),{code:'invalid'});
  }
});

test('start enforces host concurrency, exact nested shapes and complete dependency and gate rules',async()=>{
  let calls=0;
  for (const bad of [null,{...plan,concurrency:3},{...plan,requestLimit:3},
    {...plan,tasks:[{...plan.tasks[0],files:['../private-marker']},plan.tasks[1]]},
    {...plan,tasks:[{...plan.tasks[0],extra:'private-marker'},plan.tasks[1]]},
    {...plan,tasks:[plan.tasks[0],{...plan.tasks[1],dependsOn:[]}]},
    {...plan,tasks:[plan.tasks[0],{...plan.tasks[1],gate:'completion'}]}]) {
    const result=await request(()=>{calls++;},{chunks:[Buffer.from(JSON.stringify({action:'start',plan:bad}))]});
    assert.equal(result.status,400);
    assert.deepEqual(result.body,{error:'invalid_plan'});
  }
  assert.equal(calls,0);
});

test('only start can carry explicit role bindings at approved library and source revisions',async()=>{
  const worker={taskId:'t2',roleId:'b'.repeat(32)}, reviewer={taskId:'t8',roleId:'builtin-reader'};
  const profiles={revision:0,sourceRevision:'c'.repeat(32),bindings:[worker,reviewer]};
  const start={action:'start',plan,profiles};
  const raw=JSON.stringify(start);
  let received;
  const reply=await request(input=>{received=input;return snapshot;},{chunks:[Buffer.from(raw)]});
  assert.equal(reply.status,200);
  assert.deepEqual(received,start);
  assert.deepEqual(reply.body,snapshot);
  const check={id:'t3',title:'Tests',brief:'Verify.',role:'tester',check:'node-test',
    files:[],dependsOn:['t2'],gate:'tests'};
  const checked={...plan,requestLimit:6,tasks:[plan.tasks[0],check,{...plan.tasks[1],dependsOn:['t2','t3']}]};
  const reject=input=>assert.throws(()=>parseTeamRequest(JSON.stringify(input)),{code:'invalid'});
  for (const input of [note,approval,repair,{action:'list'},{action:'cancel',id}]) reject({...input,profiles});
  reject({...start,plan:checked,profiles:{...profiles,bindings:[{...worker,taskId:check.id}]}});
  for (const value of [null,[],{},false,{bindings:[worker]},{revision:0}, {...profiles,extra:'ignored'},
    {revision:0,bindings:[reviewer]},{...profiles,revision:undefined},{...profiles,bindings:undefined},
    ...[null,0,[profiles.sourceRevision],'a'.repeat(31),'a'.repeat(33),'A'.repeat(32),'g'.repeat(32)]
      .map(sourceRevision=>({...profiles,sourceRevision})),
    ...[-1,0.5,'0',Number.MAX_SAFE_INTEGER+1].map(revision=>({...profiles,revision}))])
    reject({...start,profiles:value});
  for (const bindings of [null,worker,[],[null],[worker,worker],[reviewer,reviewer,reviewer],
    [{...worker,instructions:'ignored'}],[{...worker,taskId:'t1'}],[{...worker,taskId:'repair'}],
    [{...worker,roleId:'builtin-reader'}],[{...reviewer,roleId:'builtin-implementer'}],
    [{...reviewer,roleId:'builtin-other'}],[{...worker,roleId:'B'.repeat(32)}],[{...worker,roleId:[worker.roleId]}]])
    reject({...start,profiles:{...profiles,bindings}});
  for (const duplicate of [
    raw.replace('"profiles":','"profiles":null,"profiles":'),
    raw.replace('"revision":','"revision":1,"revision":'),
    raw.replace('"sourceRevision":','"source\\u0052evision":"other","sourceRevision":'),
    raw.replace('"roleId":','"role\\u0049d":"other","roleId":'),
  ]) assert.throws(()=>parseTeamRequest(duplicate),{code:'invalid'});
});

test('duplicate names, including escaped spellings at every object depth, cannot override a value',async()=>{
  const raw=JSON.stringify({action:'start',plan});
  assert.deepEqual(parseTeamRequest(raw.replace('"brief"', '"br\\u0069ef"')),{action:'start',plan});
  let calls=0;
  for (const duplicate of [
    raw.replace('"action":','"action":"list","action":'),
    raw.replace('"plan":','"pl\\u0061n":{"secret":"private-marker"},"plan":'),
    raw.replace('"requestLimit":','"request\\u004cimit":100,"requestLimit":'),
    raw.replace('"tasks":','"tasks":[],"tasks":'),
    raw.replace('"brief":','"br\\u0069ef":"private-marker","brief":'),
    raw.replace('"dependsOn":','"dependsOn":["t2"],"dependsOn":'),
    '{"action":"list","acti\\u006fn":"list"}',
  ]) {
    const result=await request(()=>{calls++;},{chunks:[Buffer.from(duplicate)]});
    assert.equal(result.status,400);
    assert.deepEqual(result.body,{error:'invalid'});
  }
  assert.equal(calls,0);
});

test('exact same-origin owner POST and unencoded, strictly decoded JSON are required',async()=>{
  let calls=0;
  const handle=()=>{calls++;return snapshot;};
  for (const options of [
    {method:'GET'},{method:'PUT'},{url:'/orbit/teams/'},{url:'/orbit/teams?x=1'},
    {peer:null},{peer:{principal:{kind:'guest'}}},{aborted:true},
    {headers:{...headers,host:undefined}},{headers:{...headers,origin:'null'}},
    {headers:{...headers,origin:'https://example.invalid'}},{headers:{...headers,'sec-fetch-site':'same-site'}},
    {headers:{...headers,'x-orbit-teams':undefined}},{headers:{...headers,'x-orbit-teams':'0'}},
    {headersDistinct:{'content-type':['application/json','text/plain']}},
    {headers:{...headers,'content-encoding':'gzip'}},{headers:{...headers,'content-type':'text/plain'}},
    {headers:{...headers,'content-type':'application/json;charset=utf-16'}},
    {chunks:[Buffer.from('{"action":"note","text":"'),Buffer.from([255]),
      Buffer.from('","revision":0,"id":"'+id+'"}')]},
    {chunks:[]},{chunks:[Buffer.from('{private-marker')]},
  ]) {
    const result=await request(handle,options);
    assert([400,403,405].includes(result.status));
    assert.deepEqual(result.body,{error:({400:'invalid',403:'forbidden',405:'unsupported'})[result.status]});
  }
  assert.equal(calls,0);
  assert.equal((await request(handle,{headers:{...headers,origin:'https://'+headers.host,
    'sec-fetch-site':undefined}})).status,200);
  assert.equal(calls,1);
});

test('streamed body cap counts bytes, including split UTF-8 input and trailing whitespace',async()=>{
  const json=Buffer.from(JSON.stringify({...note,text:'☀'}));
  const split=json.indexOf('☀')+1;
  const chunks=[json.subarray(0,split),json.subarray(split),Buffer.alloc(131072-json.length,32)];
  let calls=0;
  const handle=()=>{calls++;return snapshot;};
  assert.equal((await request(handle,{chunks})).status,200);
  assert.equal((await request(handle,{chunks:[...chunks,Buffer.from(' ')]})).status,400);
  assert.equal((await request(handle,{headers:{...headers,'content-length':'131073'}})).status,400);
  assert.equal(calls,1);
});

test('owner revocation while receiving or handling a request prevents dispatch or response disclosure',async()=>{
  const controller=new AbortController(),peer={...owner(),signal:controller.signal};
  async function* chunks() {
    yield Buffer.from('{"action":"list"}');
    controller.abort();
  }
  let calls=0;
  const before=await request(()=>{calls++;},{peer,chunks:chunks()});
  assert.equal(calls,0);
  assert.deepEqual(before.body,{error:'forbidden'});
  const after=await request((_,current,admitted)=>{
    assert(admitted());
    current.principal.kind='guest';
    assert(!admitted());
    return {private:'private-marker'};
  });
  assert.deepEqual(after.body,{error:'forbidden'});
});

test('controller failures release only fixed error codes',async()=>{
  for (const code of ['stale_revision','invalid_approval','repair_unavailable','busy','history_full',
    'history_unavailable','source_unavailable','stale_id','forbidden','profile_unavailable',
    'permission_denied','storage_unavailable','private-marker']) {
    const result=await request(async()=>{throw Object.assign(Error('private-marker'),{code});});
    assert.equal(result.status,code==='forbidden'?403:409);
    assert.deepEqual(result.body,{error:code==='private-marker'?'failed':code});
  }
  const result=await request(()=>{throw {get code(){throw Error('private-marker');}};});
  assert.deepEqual(result.body,{error:'failed'});
  const failure=await request(()=>({error:'private-marker',details:'private-marker'}));
  assert.deepEqual(failure.body,{error:'failed'});
});
