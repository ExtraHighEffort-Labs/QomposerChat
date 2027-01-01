import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { run, scratch } from '../bench/harness.js';
import { editFee, fee, verifySettings, version } from '../bench/verification.js';
import { harness, runtime } from '../scripts/harness.js';
import { latestReport } from '../scripts/report.js';
import { inheritedPrimary, limitEscalation, maxProBytes, observeRoute, proSignal, recordAttempt } from '../src/adaptive-transport.js';

const flash = 'deepseek-flash', pro = 'deepseek-v4-pro', provider = 'deepseek-official';
const features = {DSH_PRO_ADAPTIVE:'on',DSH_PRO_ESCALATE:'on',DSH_PRO_PERFORMANCE:'on'};
const file_path = 'amount.txt', read = ['read',{file_path}];
const misses = [7,8].map(n=>['edit',{file_path,old_string:'amount = '+n,new_string:'amount = 10'}]);
const rounds = [[read],[misses[0]],[misses[1]]];
const routes = [flash,flash,flash,pro];

test('auxiliary packages still load against the pinned Cordis runtime',async()=>{
  const load = name=>import(pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-'+name)));
  assert.equal(typeof (await load('experimental-auto-review')).apply,'function');
  assert.equal(typeof (await load('experimental-translator')).default,'function');
  assert.equal(typeof (await load('session-title')).SessionTitleService,'function');
});

function fixture(t,options) {
  const dir = options?.dir ?? scratch();
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  return run({dir,pro:true,features,trace:true,effort:null,writable:true,
    prompt:'Change the amount to 10.',files:{[file_path]:'amount = 5\n'},
    steps:rounds,expectedModels:routes,...options});
}

async function projected(events) {
  // Inspect the actual native projection before an SDK resume can reselect
  // the initialized route and hide a leak from the preceding request.
  const {modelSelectionProjectionDefinition:p} = await import(pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-agent')));
  return events.reduce((state,event)=>p.apply(state,event),p.init());
}

for (const fault of ['none','unavailableAt','overflowAt']) {
  test('terminal Pro request keeps the original pending choice without a retry · '+fault,async t=>{
    const pinned = fault==='none';
    const run = await fixture(t,{nativeRetries:true,...(pinned
      ? {effort:'high',prompt:'[adaptive] Fix the amount.'}
      : {[fault]:3}),patch:[{id:'compaction-basic',config:{auto:true,quoteTokens:0}}]});
    assert.deepEqual(run.requests.map(r=>r.model),routes);
    const {pending,lastUsed} = await projected(run.events);
    assert.deepEqual(pending,{model:flash,provider,...pinned?{reasoningEffort:'high'}:{}});
    assert.equal(lastUsed.model,pro);
    assert.equal(run.events.findLast(e=>e.type==='turn/end').data.reason.kind,pinned?'completed':'error');
    assert(!run.events.some(e=>['llm/retry','llm/retry-started','compaction/start'].includes(e.type)));
    const row = latestReport(join(run.dir,'home')).performance[0];
    assert.equal(row.requests,4);
    assert.equal(row.escalations,1);
    if (!pinned) assert.equal(row.inputTokens,null);
  });
}

test('overflow following a Pro answer inherits Flash for the summary and retry',async t=>{
  const expectedModels = [...routes,flash,flash,flash];
  const run = await fixture(t,{nativeRetries:true,steps:[...rounds,[read],[],[]],expectedModels,overflowAt:4,
    patch:[{id:'compaction-basic',config:{auto:true,quoteTokens:0}}]});
  assert.deepEqual(run.requests.map(r=>r.model),expectedModels);
  assert.equal(run.events.filter(e=>e.type==='compaction/end' && !e.data.error).length,1);
  const row = latestReport(join(run.dir,'home')).performance[0];
  assert.equal(row.requests,6); // The separate summary has purpose=compaction.
  assert.equal(row.escalations,1);
  assert.equal(row.repeatedTools,1);
});

test('parallel edit mismatches count once and a subsequent instruction clears eligibility',async t=>{
  const run = await fixture(t,{steps:[[read],misses,[],[read],[misses[0]]],
    expectedModels:Array(6).fill(flash),followUps:['Recheck the amount.']});
  assert.deepEqual(run.requests.map(r=>r.model),Array(6).fill(flash));
  assert.deepEqual(latestReport(join(run.dir,'home')).performance.map(r=>r.failedEdits),[2,1]);
});

test('real auto-check failures escalate once and a passing repair restores the default',async t=>{
  const run = await fixture(t,{...verifySettings,features:{...verifySettings.features,...features},
    providerEffort:'low',expectedModels:[...routes,flash],
    steps:[[['read',{file_path:fee}]],[editFee(2,4)],[editFee(4,5)],[editFee(5,3)]]});
  assert.equal(readFileSync(join(run.dir,'workspace',fee),'utf8'),version(3)+'\n');
  assert.deepEqual(run.requests.map(r=>r.output_config.effort),['low','low','high','high','low']);
  const report = latestReport(join(run.dir,'home'));
  const [row] = report.performance;
  assert.equal(row.failedEdits,0);
  assert.equal(row.firstCheck,'failed');
  assert.equal(row.escalations,1);
  assert.equal(row.tools,4);
  assert(row.verifiedMs>0 && row.verifiedMs<=row.elapsedMs);
  assert.equal(report.verification.failed,2);
  assert.equal(report.verification.passed,1);
  assert.deepEqual(run.approvals,[]);
});

test('a passing check can reuse the last step’s tool ID and still reset the failure count',async t=>{
  const run = await fixture(t,{...verifySettings,features:{...verifySettings.features,...features},
    providerEffort:'low',expectedModels:Array(5).fill(flash),callIdsByStep:[0,1,1,2],
    steps:[[['read',{file_path:fee}]],[editFee(2,4)],[editFee(4,3)],[editFee(3,5)]]});
  assert.deepEqual(run.requests.map(r=>r.output_config.effort),['low','low','high','low','high']);
  const report = latestReport(join(run.dir,'home'));
  assert.equal(report.verification.failed,2);
  assert.equal(report.verification.passed,1);
  assert.equal(report.performance[0].escalations,0);
});

test('a refreshed native title follows the original primary even when the last response was Pro',async t=>{
  const dir = scratch(), path = join(dir,'title.mjs');
  writeFileSync(path,[
    "import {writeFileSync} from 'node:fs';",
    "export const name='observe-title', inject=['agents','sessionTitle'];",
    "export function apply(ctx){",
    "ctx.sessionTitle.register({id:'observer',automatic:'first-prompt',async generate({route,messages,session}){",
    "writeFileSync(new URL('title.json',import.meta.url),JSON.stringify({route,last:session.requestHeader().config.model}));",
    "return {title:'Fixture',messageSeqs:messages.map(m=>m.seq)};}});",
    "ctx.on('agent/turn-stopping',async ({agent})=>{await ctx.sessionTitle.refresh(agent.session)});",
    "}",
  ].join('\n'));
  const run = await fixture(t,{dir,patch:[{insert:[{id:'observe-title',name:path.replaceAll('\\','/')}]}]});
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'title.json'),'utf8')),{route:{provider,model:flash},last:pro});
  const header = run.events.findLast(e=>e.type==='request/header').data.header;
  assert.equal(header.orbitEscalated,true);
  assert(!JSON.stringify(run.requests).includes('orbitEscalated'));
  const store = await import(pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-session-store')));
  const restored = store.canonicalHeader(header);
  const manual = {...header};
  delete manual.orbitEscalated;
  assert.equal(store.headerEquals(restored,manual),false);
  assert.equal(inheritedPrimary(restored).model,flash);
  assert.equal(inheritedPrimary(manual).model,pro);
});

test('missing usage fields and measured zeros survive the full stream independently',async t=>{
  const run = await fixture(t,{steps:[[],[],[]],expectedModels:Array(4).fill(flash),
    followUps:['Second turn','Third turn','Fourth turn'],
    usageByStep:[{input_tokens:100},{output_tokens:4},{input_tokens:0,output_tokens:0},
      {input_tokens:2,cache_read_input_tokens:8,cache_creation_input_tokens:1,output_tokens:0}]});
  const rows = latestReport(join(run.dir,'home')).performance;
  assert.deepEqual(rows.map(r=>[r.inputTokens,r.outputTokens,r.cachedTokens]),
    [[100,null,null],[null,4,null],[0,0,null],[11,0,8]]);
});

test('a manual choice made during a turn takes precedence over later coding failures',async t=>{
  const dir = scratch();
  const plugin = join(dir,'select.mjs');
  writeFileSync(plugin,[
    "export const name='fixture-selection', inject=['tools','agents'];",
    "export function apply(ctx){",
    "ctx.on('tools/result',({agent,name,callId})=>{",
    "if (name==='edit' && callId==='call-1-0')",
    "  agent.model.select({...agent.model.current(),reasoningEffort:'max'});",
    "});}",
  ].join('\n'));
  const run = await fixture(t,{dir,patch:[{insert:[{id:'fixture-selection',name:plugin.replaceAll('\\','/')}]}],
    expectedModels:Array(4).fill(flash)});
  assert.deepEqual(run.requests.map(r=>r.output_config.effort),['high','high','max','max']);
  assert.equal((await projected(run.events)).lastUsed.reasoningEffort,'max');
});

for (const providerEffort of ['max','off']) {
  test('adaptive decisions preserve provider default '+providerEffort,async t=>{
    const run = await fixture(t,{prompt:'hello',providerEffort,expectedModels:Array(4).fill(flash)});
    assert.deepEqual(run.requests.map(r=>r.output_config?.effort??'off'),Array(4).fill(providerEffort));
  });
}

test('Pro budget is bound to its signal, session and route and preserves smaller manual caps',()=>{
  const sessionId = 'session';
  const available = {defaults:{},offered:[{id:pro}]};
  const parent = new AbortController();
  const route = observeRoute(parent.signal,sessionId,provider);
  const direct = {signal:parent.signal,sessionId,provider,model:flash};
  for (const c of [{defaults:{}},{defaults:{},offered:[]},
    {...available,refusals:new Map([[pro,{}]])},{...available,defaults:{thinking:'disabled'}}]) {
    limitEscalation(direct,{},c);
    assert.equal(route.pro,false);
  }
  limitEscalation(direct,{},available);
  assert.equal(route.pro,true);
  const options = {...direct,model:pro,signal:proSignal(parent.signal,sessionId,provider,()=>true)};
  const body = {max_tokens:512,model:pro};
  limitEscalation(options,body,available);
  assert.equal(body.max_tokens,512);
  for (const override of [{sessionId:'other'},{provider:'other'},{model:flash},{purpose:'compaction'}])
    assert.throws(()=>recordAttempt({...options,...override},body,'{}'),/authorized/);
  assert.throws(()=>recordAttempt(options,body,'é'.repeat(maxProBytes/2+1)),/limit/);
  recordAttempt(options,body,'{}');
  assert.throws(()=>recordAttempt(options,body,'{}'),/authorized/);
  const cancelled = {...options,signal:proSignal(parent.signal,sessionId,provider,()=>true)};
  parent.abort();
  assert.throws(()=>recordAttempt(cancelled,body,'{}'),/authorized/);
  const manual = {max_tokens:64000,model:pro};
  limitEscalation({model:pro},manual,available);
  assert.equal(manual.max_tokens,64000);
});
