import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import test from 'node:test';
import { allOff, configured, demoEnabled } from '../src/features.js';
import { parseReviewRequest, reviewRoute } from '../src/review-route.js';
import { readAsset, checkStatic, serveStatic } from '../src/demo-target.js';
import { captureDemo, verifyRows } from '../src/demo-runner.js';
import { loadDemos, publishDemo } from '../src/demo-store.js';
import { demoTrace, reviewDemo } from '../src/demo.js';
import { getReviewTurn, saveCheckpoint } from '../src/checkpoints.js';
import { latestReport } from '../scripts/report.js';
import { demoProbe } from '../scripts/demo-probe.js';
import { runtime } from '../scripts/harness.js';

const pin={sessionId:'sample',turn:1,revision:'a'.repeat(64)};
const configuration='b'.repeat(64);
const settings={mode:'static',target:'index.html',routes:['/'],viewports:['desktop'],timeoutMs:15000};
const local={...settings,mode:'loopback',target:'http://localhost:3100/app/'};
const save={...pin,action:'demoSave',configuration,...settings};
const inspect={...pin,action:'demoInspect',load:true};
const capture={...pin,action:'demoCapture',configuration};
const parse=value=>parseReviewRequest(JSON.stringify(value));
const access=async()=>()=>true;
const signal=new AbortController().signal;
function fixture(t){
  const folder=mkdtempSync(join(realpathSync.native(tmpdir()),'oc-d-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true,maxRetries:5}));
  const root=join(folder,'src'),home=join(folder,'home');
  mkdirSync(root);mkdirSync(home,{mode:0o700});
  writeFileSync(join(root,'index.html'),'<p>Fixture</p>');
  return {root,home,sessionId:pin.sessionId,turn:1};
}
const leftovers=scope=>readdirSync(join(scope.home,'pro','demos')).filter(f=>!f.endsWith('.json'));

test('demo needs all three launcher switches and doctor exercises the offline build',async()=>{
  const on={DSH_PRO_DEMO:'on',DSH_PRO_CHECKPOINTS:'on',DSH_PRO_REVIEW:'on'};
  assert.equal(allOff.DSH_PRO_DEMO,'off');
  assert(demoEnabled(configured(on,true)));
  for(const key of Object.keys(on)) assert(!demoEnabled(configured({...on,[key]:'off'},true)));
  for(const value of ['ON','1','',false]) {
    assert.throws(()=>configured({...on,DSH_PRO_DEMO:value},true),/Unknown DSH_PRO_DEMO/);
    assert(!demoEnabled(configured({...on,DSH_PRO_DEMO:value})));
  }
  assert.deepEqual(await demoProbe(runtime),{validation:true,stale:true,disabled:true,browserLaunched:false});
});

test('strict demo actions accept only local targets and bounded selections',()=>{
  for(const value of [save,inspect,capture,{...save,...local},
    {...save,target:'public',routes:['/','/docs/'],viewports:['desktop','mobile']},
    {...save,...local,target:'http://127.0.0.1:8080/'}]) assert.deepEqual(parse(value),value);
  for(const target of ['http://example.com:1234/','https://localhost:42','http://localhost/',
    'file:///path','http://localhost:1234@outside.test/','http://name:pass@127.0.0.1:3000/',
    'http://localhost:0','http://127.0.0.1:65536','http://[::1]:1234','http://127.1:42',
    'http://127.0.0.1:80//other.host/','http://localhost:4/%2f','http://localhost:4/../',
    'http://localhost:4/app?token=sensitive','http://localhost:4/#fragment','http://localhost:4\\path'])
    assert.throws(()=>parse({...save,...local,target}),{code:'invalid'});
  for(const target of ['', '.', '..', 'a/../../b', 'a/.git', 'a\\index.html', 'C:/outside', '/absolute',
    'CON','token.html','../index.html','//server/foo', 'node_modules/pkg/index.html','folder/.env','page.js'])
    assert.throws(()=>parse({...save,target}),{code:'invalid'});
  for(const value of [{...capture,turn:0},{...inspect,load:1},{...save,timeoutMs:30001},{...save,timeoutMs:0},
    {...capture,revision:'a'.repeat(63)},{...capture,configuration:'X'.repeat(64)},
    {...save,viewports:['mobile','mobile']},{...save,viewports:['wide']},{...save,routes:['/','/']},
    {...save,routes:['/','/a','/b','/c','/d']},{...save,routes:['/../../x']},{...save,routes:['/x%2fy']},
    {...capture,command:'echo nope'},{...capture,root:'a'},{...capture,url:local.target}])
    assert.throws(()=>parse(value),{code:'invalid'});
  assert.throws(()=>parseReviewRequest(JSON.stringify(save).replace('{','{"targ\\u0065t":"x",')),{code:'invalid'});
});

test('review route rejects wrong peers, framing and duplicate keys before admission',async()=>{
  let calls=0;
  const route=reviewRoute(()=>{calls++;return {ok:true}});
  const origin='http://127.0.0.1:4321';
  async function run({body=JSON.stringify(capture),kind='owner',headers={},path=route.path}={}){
    const req=Object.assign(Readable.from([Buffer.from(body)]),{method:'POST',url:path,
      headers:{host:'127.0.0.1:4321',origin,'content-type':'application/json','x-orbit-review':'1',...headers}});
    const res={writeHead(code,h){this.code=code;this.h=h;},end(){}};
    await route.handler(req,res,{principal:{kind},signal});
    assert.equal(res.h['Cache-Control'],'private, no-store');
    assert.equal(res.h['X-Content-Type-Options'],'nosniff');
    return res.code;
  }
  for(const bad of [{kind:'member'},{path:route.path+'?x'},{headers:{origin:'http://localhost:4321'}},
    {headers:{'x-orbit-review':'0'}},{headers:{'sec-fetch-site':'cross-site'}}])
    assert.equal(await run(bad),403);
  for(const body of [JSON.stringify(save)+' '.repeat(49153),JSON.stringify(capture).replace('{','{"turn":1,'),
    Buffer.from([0xff]),'{"action":"demoCapture"}'])assert.equal(await run({body}),400);
  assert.equal(calls,0);
  assert.equal(await run(),200);
  assert.equal(calls,1);
});

test('only approved, canonical, single-link preview assets can be served',async t=>{
  const {root,home}=fixture(t);
  const link=join(root,'linked');
  symlinkSync(home,link,process.platform==='win32'?'junction':'dir');
  writeFileSync(join(home,'index.html'),'private');
  assert.throws(()=>readAsset(root,'linked/index.html'),{code:'forbidden'});
  linkSync(join(home,'index.html'),join(root,'duplicated.html'));
  assert.throws(()=>readAsset(root,'duplicated.html'),{code:'forbidden'});
  assert.throws(()=>readAsset(root,'../home/index.html'),{code:'invalid'});
  await assert.rejects(checkStatic(root,settings,async()=>()=>false),{code:'forbidden'});
  const server=await serveStatic(root,settings,access,signal);
  try{
    const headers={'x-orbit-asset':server.key};
    assert.equal((await fetch(server.origin)).status,403);
    assert.equal((await fetch(server.origin,{method:'POST',headers})).status,403);
    assert.equal(await (await fetch(server.origin,{headers})).text(),'<p>Fixture</p>');
    assert.equal((await fetch(server.origin+'/linked/index.html',{headers})).status,403);
    assert.throws(()=>server.manifest(),{code:'forbidden'});
  } finally {await server.close();}
});

test('private settings reject overlap, aliases, concurrent saves and tampering',async t=>{
  const scope=fixture(t);
  await assert.rejects(loadDemos({...scope,home:scope.root}));
  await assert.rejects(loadDemos({...scope,home:join(scope.root,'private')}));
  const linked=join(scope.home,'pro');
  symlinkSync(scope.root,linked,process.platform==='win32'?'junction':'dir');
  await assert.rejects(loadDemos(scope));
  unlinkSync(linked);
  const {configuration}=await loadDemos(scope);
  await assert.rejects(publishDemo(scope,configuration,{settings},()=>false),{code:'stale'});
  const saved=await publishDemo(scope,configuration,{settings},()=>true);
  assert.notEqual(saved.configuration,configuration);
  await assert.rejects(publishDemo(scope,configuration,{settings},()=>true),{code:'conflict'});
  const dir=join(scope.home,'pro','demos');
  const file=join(dir,readdirSync(dir)[0]);
  const original=readFileSync(file,'utf8');
  writeFileSync(file,original.replace('index.html','other.html'));
  await assert.rejects(loadDemos(scope));
  assert.deepEqual(leftovers(scope),[]);
});

test('capture is serialized, releases its slot and removes profiles on exit, failure, abort and timeout',
  {timeout:30000},async t=>{
    const scope=fixture(t), opts={scope,access,signal,settings:local};
    const started=Promise.withResolvers(), stop=new AbortController();
    let calls=0;
    const pause=async({profile,signal})=>{
      calls++;writeFileSync(join(profile,'dummy'),'fixture');started.resolve(profile);
      await once(signal,'abort');throw Error('aborted');
    };
    const pending=captureDemo({...opts,signal:stop.signal},pause);
    const profile=await started.promise;
    await assert.rejects(captureDemo(opts,pause),{code:'busy'});
    stop.abort();
    await assert.rejects(pending,{code:'forbidden'});
    assert.equal(calls,1);
    assert(!existsSync(profile));
    await assert.rejects(captureDemo(opts,async()=>{calls++;throw Error('launch');}),{code:'unavailable'});
    assert.equal(calls,2);
    await assert.rejects(captureDemo({...opts,programs:{executablePath:join(scope.home,'missing.exe')}}),
      {code:'unavailable'});
    const keepAlive=setTimeout(()=>{},5000);
    try {
      await assert.rejects(captureDemo({...opts,settings:{...local,timeoutMs:1000}},pause),{code:'timeout'});
    }finally{clearTimeout(keepAlive);}
    assert.equal(calls,3);
    assert.deepEqual(leftovers(scope),[]);
    const data=await captureDemo(opts,async()=>({rows:[skipped()]}));
    assert.equal(data.rows[0].skipped,'navigation-or-capture');
    assert.deepEqual(leftovers(scope),[]);
  });

function skipped(){
  return {route:0,viewport:'desktop',status:0,failed:0,blocked:1,consoleErrors:[],
    pageErrors:[],durationMs:1,skipped:'navigation-or-capture'};
}

test('PNG and report projection enforce caps and never carry raw diagnostics into trace summaries',t=>{
  for(const row of [{...skipped(),viewport:'custom'}, {...skipped(),skipped:null,png:'not PNG'},
    {...skipped(),skipped:null,png:'a'.repeat((2<<20)+1)}, {...skipped(),consoleErrors:Array(7).fill('x')}])
    assert.throws(()=>verifyRows(settings,[row]));
  const scope=fixture(t), dir=join(scope.home,'pro','reports');
  mkdirSync(dir,{recursive:true});
  const marker='not-for-reports';
  const row={...skipped(),consoleErrors:[marker],pageErrors:[marker]};
  const summary=demoTrace('partial',[row],145);
  assert.doesNotMatch(JSON.stringify(summary),/not-for-reports/);
  writeFileSync(join(dir,'test.jsonl'),JSON.stringify({event:'demo',...summary,path:marker,url:marker,png:marker,dom:marker}));
  assert.deepEqual(latestReport(scope.home).demos,[summary]);
  assert.deepEqual(summary,{status:'partial',stale:false,durationMs:145,viewports:1,screenshots:0,skipped:1,errors:3});
});

test('a changed review, cancellation or revoked access during capture cannot publish evidence',async t=>{
  const scope=fixture(t);
  await saveCheckpoint({...scope,changes:[{file:'index.html',before:null,after:'<p>Fixture</p>'}],review:true});
  const {revision}=getReviewTurn(scope,1);
  let allowed=true;
  const ctx={scope,access,attached:()=>true,quiet:()=>true,readable:()=>allowed,signal,log:()=>{}};
  const saved=await reviewDemo({...save,...settings,revision,configuration:(await loadDemos(scope)).configuration},ctx);
  const request={...capture,revision,configuration:saved.configuration};
  const stub=()=>({rows:[skipped()],manifest:[],durationMs:1});
  await assert.rejects(reviewDemo(request,ctx,async()=>{allowed=false;return stub()}));
  allowed=true;
  assert.equal((await loadDemos(scope)).record,undefined);
  await reviewDemo(request,ctx,stub);
  writeFileSync(join(scope.root,'second.js'),'value');
  await saveCheckpoint({...scope,turn:2,changes:[{file:'second.js',before:null,after:'value'}],review:true});
  const stale=await reviewDemo({...inspect,revision},ctx);
  assert.equal(stale.stale,true);
  assert.equal(stale.evidence,null);
  const cancelled=AbortSignal.abort();
  await assert.rejects(reviewDemo(request,{...ctx,signal:cancelled},stub));
});

test('the last four distinct turns stay scoped to a workspace and turning it off drops their data',async t=>{
  const scope=fixture(t);
  const {configuration}=await loadDemos(scope);
  const saved=await publishDemo(scope,configuration,{settings},()=>true);
  for(let turn=1;turn<=5;turn++) {
    await publishDemo({...scope,turn},saved.configuration,{bundle:{turn,revision:pin.revision}},()=>true);
  }
  assert.equal((await loadDemos(scope)).record,undefined);
  assert.equal((await loadDemos({...scope,turn:2})).record.turn,2);
  assert.equal((await loadDemos({...scope,turn:5,sessionId:'other'})).record,undefined);
  await publishDemo(scope,saved.configuration,{settings:{...settings,mode:'off',target:''}},()=>true);
  assert.equal((await loadDemos({...scope,turn:5})).record,undefined);
});
