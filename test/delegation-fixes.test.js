import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { harness } from '../scripts/harness.js';
import { countAgentRequest } from '../src/agent-budget.js';
import { createAgentQueue } from '../src/agent-queue.js';

// Drive the real admission, queue, Git inventory, guard and history schema.
// Stub only native session setup and turn events. No model or web server.
const native = 'data:text/javascript,' + encodeURIComponent(`
  export default class Sandbox {}
  export class DeepSeekAdapter {}
  export function installModelSelection() {}
  export const createUserMessage = message => ({...message,id:crypto.randomUUID()});
  export const setSandboxMode = (session,mode) => session.mode = mode;
  export const setApprovalPolicy = (session,approval) => session.approval = approval;
`);
const stock = harness();
const hooks = registerHooks({
  resolve(name,context,next) {
    if (context.parentURL === new URL('../src/delegation.js',import.meta.url).href && name.startsWith('@deepseek-ai/'))
      return {url:native,shortCircuit:true};
    if (context.parentURL === new URL('../src/agent-history.js',import.meta.url).href &&
        ['zod','@deepseek-ai/dsh-storage-domain'].includes(name))
      return {url:pathToFileURL(stock.resolve(name)).href,shortCircuit:true};
    return next(name,context);
  },
});
const {installDelegation} = await import('../src/delegation.js').finally(()=>hooks.deregister());
const {agentHistory} = await import('../src/agent-history.js');
const {default:Sandbox,DeepSeekAdapter} = await import(native);
const original = 'a'.repeat(32), next = 'b'.repeat(32);
const session = (id,role='worker') => 'session-orbit-'+id+'-'+role;
const feedback = 'Apply private comment 1234.';
const request = {id:next,sessionId:session(original),task:feedback,requestLimit:4,minutes:1};
const allow = () => true;

async function fixture(t) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-fix-'));
  const root = join(dir,'source'), pool = join(dir,'pool'), tree = join(pool,'orbit-'+original);
  const flags = {DSH_PRO_AGENT_POOL:pool,DSH_PRO_AGENT_CONCURRENCY:'1',DSH_PRO_REVIEW:'on',DSH_PRO_REVIEW_FIX:'on'};
  const previous = Object.fromEntries(Object.keys(flags).map(key=>[key,process.env[key]]));
  Object.assign(process.env,flags);
  let startup,route,close,journal;
  t.after(async()=>{
    await close?.();
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  for (const path of [root,pool]) mkdirSync(path,{mode:0o700});
  const git = (...args) => execFileSync('git',['-c','user.name=Fixture','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+join(dir,'no-hooks'),...args],{
    cwd:root,windowsHide:true,timeout:10000,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,
      HOME:dir,USERPROFILE:dir,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(dir,'none'),
      GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_ATTR_NOSYSTEM:'1'},
  });
  git('init','-q','-b','main','--template=');
  for (const name of ['fee.js','other.js']) writeFileSync(join(root,name),'before\n');
  git('add','.');
  git('commit','-qm','fixture');

  const events = {}, services = {}, states = new Map(), agents = new Map(), membership = new Map();
  services.llm={adapters:new Map([['deepseek-official',{adapter:new DeepSeekAdapter()}]])};
  const guards = [], turns = [], options = {}, tools = ['read','edit','bash','grep'].map(name=>({name}));
  const ctx = {
    fs:new Sandbox(),
    get:key=>services[key], provide:(key,value)=>{services[key]=value;},
    on:(event,listener)=>{events[event]=listener;},
    inject(keys,start) { startup=start(ctx); },
    effect(start) { const stop=start(); if (stop) close=stop; },
    webServer:{register(handler){route=handler;},tapIndex(){}},
    storageDomain:{async open(spec) { return {global:{get:()=>journal??spec.global.initial,
      set:async value=>{journal=structuredClone(value);}},async close(){}}; }},
    sessions:{async flush(){}},sessionTitle:{rename(){}},
    workingDirectory:{get:s=>s.header.cwd,host:()=>undefined},
    sandboxPolicy:{resolve:({session:s})=>({workspaceRoot:s.header.cwd,mode:s.mode})},
    approval:{overrideOf:s=>s.approval},permissionPresets:{current:s=>s.mode},
    agentPresets:{presetForSession:()=>'standard',async mount(){}},
    workspaceRegistry:{
      archivedSessionIds:[],resolveBySession:id=>membership.get(id),environments:{mainDirectory:path=>path},
      async create(path) {
        return {id:path,defaultEnvironmentId:path,sessionIds:[],async attachSession(id) {
          membership.set(id,this);
          this.sessionIds.push(id);
          await options.attached?.(id);
        }};
      },
    },
    tools:{getAll:()=>tools,get:name=>tools.find(tool=>tool.name===name),
      guard:fn=>guards.push(fn),checkGuards(exec) {
        for (const guard of guards) { const result=guard(exec); if (result!==undefined) return result; }
      }},
    agents:{get:id=>agents.get(id),list:()=>[...agents.values()],turnBoundaryOf:()=>({openTurnStartSeq:null}),
      async create({sessionId:id,meta,setup}) {
        const agent = register(id,meta.cwd);
        await setup(ctx,agent);
        return {agent};
      }},
  };
  function register(id,cwd) {
    const model = {provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'high'};
    const agent = {id,ctx,status:'idle',phase:{kind:'idle'},lifetimeSignal:new AbortController().signal,
      inbox:{nextTurn:[],nextStep:[]},
      model:{current:()=>model,select:selection=>Object.assign(model,selection)},
      session:{id,header:{cwd},mode:'workspace-write',approval:'ask'},
      cancel(){},async whenIdle(){await options.hold?.(id);},
      followup(message) {
        const api=services.orbitAgents;
        assert(api.admits(agent,message));
        const names=api.registryFor(agent,[message],{turn:1,step:1}).getAll().map(tool=>tool.name);
        turns.push({id,names,text:message.content[0].text,model:{...model},mode:agent.session.mode});
        const emit=(type,data)=>events['session/event'](agent.session,{type,data,surfaceOp:'append'});
        emit('turn/start');
        emit('user/message',message);
        emit('request/header');
        options.beforeRequest?.(id);
        countAgentRequest(id);
        const review=id.endsWith('-review');
        if (review) {
          events['tools/result']({agent,name:'read',arguments:{file_path:'fee.js'}},{});
          countAgentRequest(id);
        } else {
          const file=options.edit??'fee.js';
          writeFileSync(join(cwd,file),options.contents??id);
          events['tools/result']({agent,name:'edit',arguments:{file_path:file}},{value:{path:file}});
          for (let i=0;i<(options.retries??0);i++) countAgentRequest(id);
        }
        emit('assistant/message',{message:{content:[{type:'text',text:'Done'}]}});
        emit('turn/end',{reason:{kind:'completed'}});
      }};
    agents.set(id,agent);
    states.set(agent,{log(){}});
    return agent;
  }
  const parent=register('owner',root);
  membership.set(parent.id,{id:'primary'});
  installDelegation(ctx,states);
  await startup;
  const api=services.orbitAgents;
  async function dashboard(body) {
    let response,status;
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      method:body?'POST':'GET',url:route.path,
      headers:{host:'local',origin:'http://local','content-type':'application/json','x-orbit-agents':'1'}});
    await route.handler(req,{writeHead(code){status=code;},end(data){response=JSON.parse(data);}},
      {principal:{kind:'owner'}});
    assert.equal(status,200);
    return response.runs;
  }
  async function finish() {
    const end=Date.now()+20000;
    while (api.busy() && Date.now()<end) await wait(15);
    assert(!api.busy());
    return (await dashboard())[0];
  }
  const start=id=>dashboard({action:'start',id,sourceId:parent.id,task:'Original brief',review:false});
  await start(original);
  assert.equal((await finish()).status,'completed');
  return {ctx,api,turns,options,parent,tree,pool,root,journal:()=>journal,finish,start,dashboard};
}

test('closed worker permits only one synthetic read check under the other native guards',async t=>{
  const {ctx,api,parent,turns,tree}=await fixture(t);
  const id=session(original), target=api.reviewTarget(id);
  assert.equal(target.root,tree);
  assert.equal(target.parent,parent);
  assert.equal(target.worker,ctx.agents.get(id));
  assert.equal(api.reviewTarget(parent.id),undefined);
  assert.equal(api.reviewTarget(session(original,'review')),undefined);
  const exec={agent:target.worker,name:'read',definition:ctx.tools.get('read'),arguments:{file_path:'fee.js'},
    signal:new AbortController().signal};
  const denied=()=>assert.match(ctx.tools.checkGuards(exec),/Unavailable/);
  denied();
  assert.equal(api.admits(target.worker,{id:'other'}),false);
  assert.throws(()=>api.registryFor(target.worker,[],{turn:1,step:1}),{code:'blocked'});
  assert.equal(api.checkReviewGuard(exec),true);
  denied();
  for (const change of [{name:'edit'},{definition:{}},{toolStep:{}},{agent:parent},{signal:AbortSignal.abort()}])
    assert.equal(api.checkReviewGuard({...exec,...change}),false);
  let seen=0;
  ctx.tools.guard(probe=>{
    seen++;
    assert.equal(probe,exec);
    assert.match(ctx.tools.checkGuards({...exec}),/Unavailable/);
    if (seen===1) return 'denied by native policy';
    throw Error('unavailable');
  });
  assert.equal(api.checkReviewGuard(exec),false);
  denied();
  assert.equal(api.checkReviewGuard(exec),false);
  denied();
  assert.equal(seen,2);
  assert.equal(turns.length,1);
});

test('one reservation, fresh roles per pass, original branch, private history and independent review',async t=>{
  const {ctx,api,parent,turns,tree,pool,root,finish,journal,options,dashboard}=await fixture(t);
  const target=api.reviewTarget(request.sessionId);
  let checks=0;
  options.retries=1;
  const pending=api.requestFix(request,()=>{checks++;return target.current();},
    ()=>readFileSync(join(tree,'fee.js'),'utf8')===session(original));
  await assert.rejects(api.requestFix({...request,id:'c'.repeat(32)},allow));
  const result=await pending;
  assert.deepEqual(result,{id:next,workerId:session(next)});
  assert.equal(checks,2);
  assert.equal(target.current(),false);
  await assert.rejects(api.requestFix(request,allow));
  const run=await finish();
  assert.equal(run.status,'completed',run.code);
  assert.equal(run.requests,4);
  assert.equal(run.reviewerId,session(next,'review'));
  assert.equal(run.workerId,result.workerId);
  assert.equal(run.tree,tree);
  assert.equal(run.branch,'orbit/'+original);
  assert.equal(run.sourceId,parent.id);
  assert.equal(run.review,true);
  assert.deepEqual(turns.map(turn=>turn.id),[request.sessionId,run.workerId,run.reviewerId]);
  assert(turns[1].text.includes(feedback));
  assert(!turns[1].text.includes('Original brief'));
  assert.equal(turns[2].mode,'read-only');
  assert.deepEqual(turns[2].names,['read','grep']);
  for (const turn of turns) assert.deepEqual(turn.model,parent.model.current());
  assert.equal(api.reviewTarget(request.sessionId),undefined);
  assert.equal(api.reviewTarget(run.reviewerId),undefined);
  assert.equal(api.reviewTarget(run.workerId).canFix,true);
  await assert.rejects(api.requestFix({...request,sessionId:run.workerId},allow));
  await api.requestFix({...request,sessionId:run.workerId,id:'c'.repeat(32)},allow);
  assert.equal((await finish()).status,'completed');
  assert.deepEqual(readdirSync(pool),['orbit-'+original]);
  assert.equal(readFileSync(join(root,'fee.js'),'utf8'),'before\n');
  assert.equal(readFileSync(join(tree,'fee.js'),'utf8'),session('c'.repeat(32)));
  for (const value of [journal(),await dashboard()]) assert(!JSON.stringify(value).includes(feedback));
  assert.doesNotMatch(JSON.stringify(journal()),/fee\.js|fingerprint|selection|workspace/);
  const restored=await agentHistory(ctx.storageDomain);
  assert.equal(restored.list([])[0].branch,'orbit/'+original);
  assert.equal(restored.list([])[0].historical,true);
  await restored.close();
});

test('flags, live selection, native workspace, owner guard and request bounds fail closed',async t=>{
  const {ctx,api,parent,turns,dashboard}=await fixture(t);
  const target=api.reviewTarget(request.sessionId);
  process.env.DSH_PRO_REVIEW_FIX='off';
  assert.equal(api.reviewTarget(request.sessionId).canFix,false);
  await assert.rejects(api.requestFix(request,allow));
  process.env.DSH_PRO_REVIEW_FIX='on';
  process.env.DSH_PRO_REVIEW='off';
  assert(!target.current());
  await assert.rejects(api.requestFix(request,allow));
  process.env.DSH_PRO_REVIEW='on';
  parent.model.current().reasoningEffort='low';
  assert(!target.current());
  await assert.rejects(api.requestFix(request,allow));
  parent.model.current().reasoningEffort='high';
  ctx.workspaceRegistry.archivedSessionIds.push(target.worker.id);
  assert(!target.current());
  ctx.workspaceRegistry.archivedSessionIds.pop();
  target.worker.status='running';
  assert(!target.current());
  target.worker.status='idle';
  target.worker.phase.kind='maintenance';
  assert(!target.current());
  target.worker.phase.kind='idle';
  const registration=ctx.get('llm').adapters.get('deepseek-official'), originalAdapter=registration.adapter;
  registration.adapter=new DeepSeekAdapter();
  assert(!target.current());
  await assert.rejects(api.requestFix(request,allow));
  registration.adapter=originalAdapter;
  assert(target.current());
  for (const change of [{id:'x'},{id:original},{task:'x'.repeat(4001)},{task:'\0bad'},
    {requestLimit:undefined},{requestLimit:2},{requestLimit:51},{minutes:undefined},{minutes:61},{minutes:0},
    {sessionId:parent.id}])
    await assert.rejects(api.requestFix({...request,...change},allow));
  for (const guard of [undefined,()=>false,async()=>true,()=>1]) await assert.rejects(api.requestFix(request,guard));
  let calls=0;
  await assert.rejects(api.requestFix(request,()=>++calls===1),{code:'permission_denied'});
  assert.equal(calls,2);
  assert.equal((await dashboard()).length,1);
  assert.equal(turns.length,1);
});

test('registration and unrelated file bytes are pinned at admission and after asynchronous session setup',async t=>{
  const {api,options,root,tree,finish,turns}=await fixture(t);
  const marker=join(root,'.git','worktrees','orbit-'+original,'orbit-owner');
  const saved=readFileSync(marker);
  writeFileSync(marker,'other');
  await assert.rejects(api.requestFix(request,allow),{code:'worktree_failed'});
  writeFileSync(marker,saved);
  const unrelated=join(tree,'other.js');
  writeFileSync(unrelated,'stale!\n');
  await assert.rejects(api.requestFix(request,allow),{code:'worktree_failed'});
  writeFileSync(unrelated,'before\n');
  options.attached=()=>writeFileSync(unrelated,'racing\n');
  await api.requestFix(request,allow);
  const run=await finish();
  assert.equal(run.code,'worktree_failed');
  assert.equal(run.requests,0);
  assert.equal(turns.length,1);
  assert.equal(readFileSync(join(tree,'fee.js'),'utf8'),session(original));
  assert(api.reviewTarget(request.sessionId).canFix);
  const retry={...request,id:'c'.repeat(32)};
  await assert.rejects(api.requestFix(retry,allow),{code:'worktree_failed'});
  writeFileSync(unrelated,'before\n');
  options.attached=undefined;
  await api.requestFix(retry,allow);
  assert.equal((await finish()).status,'completed');
});

test('queued cancellation releases the reservation, then a stale waiting fix cannot spend',async t=>{
  const {ctx,api,options,tree,finish,turns,start,dashboard}=await fixture(t);
  const sibling='d'.repeat(32), replacement='e'.repeat(32);
  const gate=Promise.withResolvers();
  options.hold=id=>id===session(sibling) ? gate.promise : undefined;
  try {
    await start(sibling);
    await api.requestFix(request,allow);
    assert.equal(api.reviewTarget(request.sessionId),undefined);
    assert.equal((await dashboard())[0].status,'queued');
    await assert.rejects(api.requestFix({...request,id:replacement},allow));
    assert.equal((await dashboard({action:'cancel',id:next}))[0].status,'cancelled');
    assert(api.reviewTarget(request.sessionId).canFix);
    await assert.rejects(api.requestFix(request,allow),{code:'stale_id'});
    await api.requestFix({...request,id:replacement},allow);
    writeFileSync(join(tree,'other.js'),'owner change\n');
  } finally { gate.resolve(); }
  const run=await finish();
  assert.equal(run.id,replacement);
  assert.equal(run.code,'worktree_failed');
  assert.equal(run.requests,0);
  assert.equal(ctx.agents.get(session(replacement)),undefined);
  assert.deepEqual(turns.map(turn=>turn.id),[session(original),session(sibling)]);
  assert.equal(readFileSync(join(tree,'other.js'),'utf8'),'owner change\n');
});

test('cancelling an active setup holds the pin until the zero-request executor settles',async t=>{
  const {api,options,finish,dashboard}=await fixture(t);
  const attached=Promise.withResolvers(), gate=Promise.withResolvers();
  const retry={...request,id:'c'.repeat(32)};
  options.attached=()=>{attached.resolve();return gate.promise;};
  try {
    await api.requestFix(request,allow);
    await attached.promise;
    const [run]=await dashboard({action:'cancel',id:next});
    assert.equal(run.status,'cancelled');
    assert.equal(run.requests,0);
    assert(api.busy());
    assert.equal(api.reviewTarget(request.sessionId),undefined);
    await assert.rejects(api.requestFix(retry,allow));
  } finally { gate.resolve(); }
  assert.equal((await finish()).status,'cancelled');
  assert(api.reviewTarget(request.sessionId).canFix);
  await api.requestFix(retry,allow);
  assert.equal((await finish()).status,'completed');
});

test('the checkpoint revision must survive queuing, setup and the first transport debit',async t=>{
  const {ctx,api,options,finish,start}=await fixture(t);
  const sibling='d'.repeat(32), gate=Promise.withResolvers();
  options.hold=id=>id===session(sibling) ? gate.promise : undefined;
  let current=true;
  const revision=()=>current;
  try {
    await start(sibling);
    await api.requestFix(request,allow,revision);
    current=false; // Identical worktree bytes, different checkpoint version.
  } finally { gate.resolve(); }
  const queued=await finish();
  assert.equal(queued.code,'source_unavailable');
  assert.equal(queued.requests,0);
  assert.equal(ctx.agents.get(session(next)),undefined);
  for (const [hook,letter] of [['attached','c'],['beforeRequest','e']]) {
    current=true;
    options[hook]=()=>{current=false;};
    const id=letter.repeat(32);
    await api.requestFix({...request,id},allow,revision);
    const run=await finish();
    assert.equal(run.id,id);
    assert.equal(run.code,'source_unavailable');
    assert.equal(run.requests,0);
    assert(api.reviewTarget(request.sessionId).canFix);
    delete options[hook];
  }
});

test('a third worker attempt including retries stops before using the reviewer reserve',async t=>{
  const {api,options,finish}=await fixture(t);
  options.retries=2;
  await api.requestFix(request,allow);
  const run=await finish();
  assert.equal(run.status,'blocked');
  assert.equal(run.code,'request_limit');
  assert.equal(run.requests,2);
  assert.equal(run.reviewerId,undefined);
  assert.equal(api.reviewTarget(run.workerId),undefined);
  assert.equal(api.reviewTarget(request.sessionId),undefined);
});

test('reporting a mutation without changing inherited bytes cannot trigger a successful review',async t=>{
  const {api,options,finish}=await fixture(t);
  options.contents=session(original);
  await api.requestFix(request,allow);
  const run=await finish();
  assert.equal(run.code,'review_incomplete');
  assert.equal(run.total,undefined);
  assert.equal(run.reviewerId,undefined);
  assert.equal(api.reviewTarget(request.sessionId),undefined);
});

test('reading only an inherited edit cannot satisfy the independent review of a new fix',async t=>{
  const {api,options,finish}=await fixture(t);
  options.edit='other.js';
  await api.requestFix(request,allow);
  const run=await finish();
  assert.equal(run.code,'review_failed');
  assert.equal(api.reviewTarget(run.workerId),undefined);
});

test('retries cannot consume the reserved pair of reviewer attempts or exceed the total cap',async()=>{
  for (const worker of [1,2]) {
    const queue=createAgentQueue({execute(job,control) {
      for (let i=0;i<worker;i++) control.consume(false);
      for (let i=0;i<3;i++) control.consume(true);
    }});
    const job={...request,requestLimit:3,sourceId:'owner',worktreeId:original};
    assert.throws(()=>queue.enqueue({...job,review:false}),{code:'invalid_review'});
    queue.enqueue(job);
    await wait(0);
    const [run]=queue.list();
    assert.equal(run.status,'blocked');
    assert.equal(run.code,'request_limit');
    assert.equal(run.requests,worker===1 ? 3 : 1);
    assert.equal(queue.completed(next),undefined);
    queue.dispose();
  }
});
