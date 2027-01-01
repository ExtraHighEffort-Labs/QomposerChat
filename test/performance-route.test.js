import assert from 'node:assert/strict';
import test from 'node:test';
import { installPerformanceRoute } from '../src/performance-route.js';

const owner = {principal:{kind:'owner'},signal:new AbortController().signal};
const revoked = {...owner,signal:AbortSignal.abort()};
const member = {principal:{kind:'member'}};

function install({features={},snapshot=()=>({turns:[]}),mount}={}) {
  let route,inject;
  const web = {
    webServer:{register(value){route=value;}},
    effect:fn=>fn(),
    get:key=>key==='webApp' && mount ? {getAdvertisedUrl:()=>mount} : undefined,
    on(event,fn) {
      assert.equal(event,'webserver/index-inject');
      inject=fn;
    },
  };
  installPerformanceRoute({inject(keys,fn) {
    assert.deepEqual(keys,['webServer']);
    fn(web);
  }},{snapshot},features);
  assert.equal(route.kind,'exact');
  assert.equal(route.path,'/orbit/performance');
  assert.equal(route.auth,'required');
  return {
    page(peer) {
      const table=[];
      inject(table,peer);
      return table;
    },
    async request(peer,options={}) {
      let status,headers,body;
      await route.handler({method:'GET',url:route.path,headers:{},...options},{
        writeHead(code,values){status=code;headers=values;},
        end(json){body=JSON.parse(json);},
      },peer);
      assert.equal(headers['Cache-Control'],'private, no-store');
      assert.equal(headers['X-Content-Type-Options'],'nosniff');
      assert.match(headers['Content-Type'],/^application\/json\b/);
      return {status,body};
    },
  };
}

test('only a current owner can see the performance metadata or read a snapshot',async()=>{
  let calls=0;
  const {page,request}=install({snapshot(){calls++;return {turns:[]};}});
  for (const peer of [undefined,member,revoked]) {
    assert.deepEqual(page(peer),[]);
    assert.equal((await request(peer)).status,403);
  }
  for (const options of [
    {aborted:true},{url:'/orbit/performance?project=one'},{url:'/orbit/performance?session=two'},
    {headers:{'sec-fetch-site':'cross-site'}},{headers:{'sec-fetch-site':'same-site'}},
    {headers:{host:'localhost',origin:'https://other.invalid'}},
  ]) assert.equal((await request(owner,options)).status,403);
  for (const method of ['HEAD','POST','PUT','DELETE'])
    assert.equal((await request(owner,{method})).status,405);
  assert.equal(calls,0);
});

test('owner reads current aggregates and effective switches without selecting a session',async()=>{
  const features={DSH_PRO_ESCALATE:'on'};
  let turns=[];
  const {request}=install({features,snapshot(...args) {
    assert.equal(args.length,0);
    return {turns};
  }});
  assert.deepEqual(await request(owner),{status:200,body:{adaptive:false,escalate:false,turns:[]}});
  turns=[{requests:3}];
  features.DSH_PRO_ADAPTIVE='on';
  const headers={host:'localhost:3000',origin:'http://localhost:3000','sec-fetch-site':'same-origin'};
  assert.deepEqual(await request(owner,{headers}),{status:200,body:{adaptive:true,escalate:true,turns}});
  delete features.DSH_PRO_ESCALATE;
  assert.deepEqual(await request(owner),{status:200,body:{adaptive:true,escalate:false,turns}});
});

test('recorder failure returns no internal details',async()=>{
  const {request}=install({snapshot(){throw Error('internal');}});
  assert.deepEqual(await request(owner),{status:503,body:{error:'unavailable'}});
});

test('performance advertises only the public mount path and leaves remote in charge when enabled',()=>{
  const marker='<meta name="orbit-performance" content="on">';
  const mount='https://example.invalid/tools/a&b/?ignore=1';
  for (const [options,extra] of [
    [{},'<meta name="orbit-root" content="/">'],
    [{mount},'<meta name="orbit-root" content="/tools/a&amp;b/">'],
    [{mount,features:{DSH_PRO_REMOTE:'on'}},''],
  ]) assert.deepEqual(install(options).page(owner),[{kind:'html',placement:'head',html:marker+extra}]);
});
