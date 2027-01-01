import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { compareRoute } from '../src/compare-route.js';

const id='a'.repeat(32);
const plan={id,sourceId:'session-a',title:'Totals',brief:'Update "x: y" in the totals.\nVerify ☀.',
  files:['src/fee.js'],check:'node-test',review:true,requestLimit:15,minutes:1,concurrency:2,variants:[
    {id:'a',name:'Simple',focus:'Fewest changes',mode:'flash'},
    {id:'b',name:'Fast',focus:'Minimize overhead',mode:'architect'},
  ]};
const sourceRevision='b'.repeat(32);
const start={action:'start',plan,sourceRevision,confirmed:true};
const choose={action:'choose',id,variantId:'a',revision:0};
const headers={host:'localhost:7111',origin:'http://localhost:7111','sec-fetch-site':'same-origin',
  'content-type':'application/json; charset=UTF-8','x-orbit-compare':'1'};
const snapshot={comparisons:[],sources:[{id:plan.sourceId,route:'account',revision:sourceRevision}],
  concurrency:2,busy:false,historyUnavailable:false,historyFull:false,checks:[]};
const owner=()=>({principal:{kind:'owner'},signal:new AbortController().signal});

async function request(handle,options={}) {
  const {input={action:'list'},chunks=[Buffer.from(JSON.stringify(input))],peer=owner(),...overrides}=options;
  const req=Object.assign(Readable.from(chunks),{url:'/orbit/compare',method:'POST',headers},overrides);
  const res={writeHead(status,head){this.status=status;this.headers=head;},end(json){this.body=JSON.parse(json);}};
  const route=compareRoute(handle,2);
  assert.deepEqual([route.kind,route.path,route.auth],['exact','/orbit/compare','required']);
  await route.handler(req,res,peer);
  assert.match(res.headers['Cache-Control'],/private, no-store/);
  assert.match(res.headers['Content-Type'],/^application\/json/);
  assert.equal(res.headers['X-Content-Type-Options'],'nosniff');
  return res;
}

test('only the four exact comparison actions reach the host, with explicit consent and a canonical plan',async()=>{
  for (const input of [{action:'list'},{action:'cancel',id},choose,{...choose,variantId:'d',revision:9},
    {...start,plan:{...plan,title:' Totals '}}]) {
    const peer=owner();
    let received;
    const result=await request((value,actual,admitted)=>{
      received={value,actual,admitted:admitted()};
      return snapshot;
    },{input,peer});
    assert.equal(result.status,200);
    assert.deepEqual(result.body,snapshot);
    assert.equal(received.actual,peer);
    assert.equal(received.admitted,true);
    assert.deepEqual(received.value,input.action==='start'?start:input);
  }
  let calls=0;
  for (const input of [null,[],{},'start',{action:'constructor'},{action:'list',id},
    {action:'start',plan},{action:'start',plan,confirmed:true},{...start,sourceRevision:'x'},
    {...start,confirmed:false},{...start,confirmed:1},{...start,confirmed:'true'},
    {...start,confirmed:[true]},{...start,model:'override'},{action:'cancel',id,revision:1},
    {action:'cancel',id:'A'.repeat(32)},{action:'cancel',id:[id]},{...choose,id:'x'},
    {...choose,variantId:'e'},{...choose,variantId:['a']},{...choose,variantId:undefined},
    {...choose,revision:'1'},{...choose,revision:-1},{...choose,revision:1.5},
    {...choose,revision:Number.MAX_SAFE_INTEGER+1},{...choose,merge:true}]) {
    const result=await request(()=>{calls++;},{input});
    assert.equal(result.status,400);
    assert.deepEqual(result.body,{error:'invalid'});
  }
  assert.equal(calls,0);
});

test('confirmed launches still require exact nested fields, safe files, host concurrency and enough budget',async()=>{
  let calls=0;
  const [a,b]=plan.variants;
  for (const bad of [null,{...plan,confirmed:true},{...plan,requestLimit:14},{...plan,files:['../private-marker']},
    {...plan,variants:[a,{...b,model:'private-marker'}]},{...plan,check:'private-marker'},
    {...plan,requestLimit:30,concurrency:3,variants:[a,b,{...a,id:'c',name:'Third'}]}]) {
    const result=await request(()=>{calls++;},{input:{...start,plan:bad}});
    assert.equal(result.status,400);
    assert.deepEqual(result.body,{error:'invalid_plan'});
  }
  assert.equal(calls,0);
});

test('duplicated keys cannot override consent, action or nested plan fields, even using escaped spellings',async()=>{
  let calls=0;
  const raw=JSON.stringify(start);
  for (const duplicate of [
    raw.replace('"confirmed":','"conf\\u0069rmed":false,"confirmed":'),
    raw.replace('"action":','"action":"list","action":'),
    raw.replace('"requestLimit":','"requestLimit":100,"requestLimit":'),
    raw.replace('"focus":','"foc\\u0075s":"private-marker","focus":'),
    JSON.stringify(choose).replace('"revision":','"revision":1,"revision":'),
  ]) {
    const result=await request(()=>{calls++;},{chunks:[Buffer.from(duplicate)]});
    assert.equal(result.status,400);
    assert.deepEqual(result.body,{error:'invalid'});
  }
  assert.equal(calls,0);
});

test('requires an active owner, exact same-origin POST, comparison header and unencoded UTF-8 JSON',async()=>{
  let calls=0;
  const handle=()=>{calls++;return snapshot;};
  for (const options of [
    {method:'GET'},{url:'/orbit/compare/'},{url:'/orbit/compare?x=1'},{aborted:true},
    {peer:null},{peer:{...owner(),principal:{kind:'guest'}}},{peer:{principal:{kind:'owner'}}},
    {peer:{...owner(),signal:AbortSignal.abort()}},{peer:{get principal(){throw Error('private-marker');}}},
    {headers:{...headers,host:undefined}},{headers:{...headers,origin:'null'}},
    {headers:{...headers,origin:'https://example.invalid'}},{headers:{...headers,'sec-fetch-site':'same-site'}},
    {headers:{...headers,'x-orbit-compare':undefined,'x-orbit-teams':'1'}},{headers:{...headers,'x-orbit-compare':'0'}},
    {headersDistinct:{'x-orbit-compare':['1','1']}},{headersDistinct:{origin:[headers.origin,headers.origin]}},
    {headers:{...headers,'content-encoding':'gzip'}},{headers:{...headers,'content-type':'text/plain'}},
    {headers:{...headers,'content-type':'application/json;charset=utf-16'}},{headers:{...headers,'content-length':'1'}},
    {chunks:[]},{chunks:[Buffer.from('{private-marker')]},
    {chunks:[Buffer.from(JSON.stringify(start).split('☀')[0]),Buffer.from([255]),
      Buffer.from(JSON.stringify(start).split('☀')[1])]},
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

test('the body limit counts bytes across UTF-8 splits, whitespace and undeclared uploads',async()=>{
  const json=Buffer.from(JSON.stringify(start));
  const split=json.indexOf('☀')+1;
  const chunks=[json.subarray(0,split),json.subarray(split),Buffer.alloc(131072-json.length,32)];
  let calls=0;
  const handle=()=>{calls++;return snapshot;};
  assert.equal((await request(handle,{chunks})).status,200);
  assert.equal((await request(handle,{chunks:[...chunks,Buffer.from(' ')]})).status,400);
  assert.equal((await request(handle,{headers:{...headers,'content-length':'131073'}})).status,400);
  assert.equal(calls,1);
});

test('owner revocation blocks dispatch, success data and error disclosure across async work',async()=>{
  const controller=new AbortController(),peer={...owner(),signal:controller.signal};
  async function* chunks() {
    yield Buffer.from(JSON.stringify(start));
    controller.abort();
  }
  let calls=0;
  const before=await request(()=>{calls++;},{peer,chunks:chunks()});
  assert.equal(calls,0);
  assert.deepEqual(before.body,{error:'forbidden'});
  for (const throws of [false,true]) {
    const after=await request(async(_,current,admitted)=>{
      assert(admitted());
      current.principal.kind='guest';
      assert(!admitted());
      if (throws) throw Object.assign(Error('private-marker'),{code:'busy'});
      return {...snapshot,sources:['private-marker']};
    },{input:choose});
    assert.deepEqual(after.body,{error:'forbidden'});
  }
});

test('only display fields reach the owner and only fixed error codes leave the route',async()=>{
  const marker='private-marker';
  const stage={role:'editor',status:'passed',requests:2,handoff:marker};
  const variant={id:'a',name:'Simple',focus:marker,files:['src/fee.js'],stages:[stage],
    evidence:{status:'passed',passed:2,failed:0,output:marker},issueSummary:'Looks good.'};
  const comparison={id,brief:marker,files:[marker],messages:[marker],variants:[variant],judge:{...stage,role:'judge'}};
  const result=await request(()=>({...snapshot,comparisons:[comparison],secret:marker}));
  assert.equal(result.status,200);
  assert.doesNotMatch(JSON.stringify(result.body),/private-marker/);
  assert.deepEqual(result.body.comparisons[0].variants[0].files,['src/fee.js']);
  assert.equal(result.body.comparisons[0].variants[0].issueSummary,'Looks good.');
  for (const code of ['stale_revision','invalid_choice','already_chosen','history_unavailable','stale_id',
    'source_unavailable','stale','busy','forbidden',marker]) {
    const failure=await request(()=>{throw Object.assign(Error(marker),{code});});
    assert.equal(failure.status,code==='forbidden'?403:409);
    assert.deepEqual(failure.body,{error:code===marker?'failed':code});
  }
  for (const handle of [()=>{throw {get code(){throw Error(marker);}};},()=>({...snapshot,error:marker}),
    ()=>({...snapshot,comparisons:Array(33).fill(comparison)}),()=>({...snapshot,sources:[{text:marker}]}),
    ()=>({...snapshot,comparisons:[{...comparison,reason:'x'.repeat(501)}]}),
    ()=>({...snapshot,comparisons:[{...comparison,variants:[{...variant,files:['../private-marker']}]}]}),
    ()=>({...snapshot,comparisons:[{...comparison,judge:{...stage,sessionId:marker}}]})]) {
    assert.deepEqual((await request(handle)).body,{error:'failed'});
  }
});
