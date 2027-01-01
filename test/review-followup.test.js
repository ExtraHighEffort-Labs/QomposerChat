import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { applyPatch } from 'diff';
import { harness } from '../scripts/harness.js';
import { countAgentRequest } from '../src/agent-budget.js';

// Exercise the pinned driver, including its real claim/return and wake
// semantics, without a build, host, network, account or persistence backend.
const stock = harness();
const loop = pathToFileURL(join(stock.root,'node_modules/@deepseek-ai/dsh-agent-loop/src/')).href;
const host = new URL('../src/review-followup.js',import.meta.url).href;
const native = name=>pathToFileURL(stock.resolve(name)).href;
const hooks = registerHooks({
  resolve(name,context,next) {
    if (context.parentURL === host && name.startsWith('@deepseek-ai/'))
      return {url:native(name),shortCircuit:true};
    return next(name,context);
  },
  load(url,context,next) {
    if (!url.startsWith(loop) || !url.endsWith('.ts')) return next(url,context);
    let source = readFileSync(new URL(url),'utf8').replaceAll('\r\n','\n');
    if (url === loop+'agent.ts') {
      source = applyPatch(source,readFileSync(new URL('../patches/recall.patch',import.meta.url),'utf8'));
      assert(source,'loop patch must apply to the pinned driver');
    }
    return {source:stripTypeScriptTypes(source,{mode:'transform'}),shortCircuit:true,format:'module'};
  },
});
const [{installReviewFollowup},{ReactLoopAgent},{ReactLoopInbox,inboxProjectionDefinition:projection},
  {default:Sandbox},{DeepSeekAdapter},{createUserMessage}] = await Promise.all([
  import(host),import(loop+'agent.ts'),import(loop+'inbox.ts'),import(native('@deepseek-ai/dsh-fs-sandbox')),
  import(native('@deepseek-ai/dsh-llm-deepseek')),import(native('@deepseek-ai/dsh-llm')),
]).finally(()=>hooks.deregister());

const id = 'a'.repeat(32);
const chat = (kind='user')=>createUserMessage({source:{kind},content:kind==='retry'?[]:[{type:'text',text:'normal'}]});
const marker = createUserMessage({source:{kind:'user',orbitReviewFix:id},content:[{type:'text',text:'old'}]});
function fixture(t,history=[]) {
  const root = realpathSync.native(process.cwd());
  const selection = {provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'high'};
  const policy = {mode:'workspace-write',workspaceRoot:root};
  const adapter = Object.create(DeepSeekAdapter.prototype);
  const handlers = {}, events = [...history], steps = [], errors = [], pages = [];
  const definitions = ['read','edit','grep','write','pwsh','bash','spawn_agent'].map(name=>({name}));
  let inbox = projection.init(), guard, dispose;
  const session = {
    id:'session-test',header:{cwd:root},inheritedEventCount:0,firstLiveSeq:events.length,
    get seq() { return events.length; },
    async readEvents(start,end) { pages.push(end-start); return events.slice(start,end); },
    append(type,data,intent={}) {
      const event = {type,data,seq:events.length,...intent};
      events.push(event);
      inbox = projection.apply(inbox,event);
      handlers['session/event'](session,event);
      return event;
    },
  };
  const agent = Object.create(ReactLoopAgent.prototype);
  const ctx = {
    agents:{get:()=>agent,turnBoundaryOf:()=>({openTurnStartSeq:null}),withInitiator:(_,run)=>run()},
    fs:Object.create(Sandbox.prototype),workingDirectory:{host:()=>undefined,get:()=>root},
    agentPresets:{presetForSession:()=> 'standard'},permissionPresets:{current:()=> 'workspace-write'},
    approval:{overrideOf:()=> 'ask'},sandboxPolicy:{resolve:()=>policy},
    workspaceRegistry:{archivedSessionIds:[],resolveBySession:()=>({id:'space'})},
    llm:{adapters:new Map([[selection.provider,{adapter}]])},
    tools:{get:name=>definitions.find(d=>d.name===name),getAll:()=>definitions,guard:fn=>{guard=fn;}},
    systemPrompt:{assemble:async()=>({contexts:[]})},
    get:name=>ctx[name],provide:(name,value)=>{ctx[name]=value;},
    on(name,fn) {
      const previous = handlers[name];
      handlers[name] = (...args)=>{previous?.(...args);return fn(...args);};
      return ()=>{handlers[name]=previous;};
    },
    effect:init=>{dispose=init();},
  };
  const dispatch = {
    emit(name,payload) { handlers[name]?.({agent,...payload}); },
    waterfall:(_,payload,next)=>next(),serial:async()=>{},
  };
  const api = installReviewFollowup(ctx);
  const f = {api,agent,ctx,session,handlers,selection,policy,pages,events,steps,
    start:options=>api.start({agent,id,task:'Fix this.',requestLimit:3,minutes:1,guard:()=>true,...options}),
    guard:(name,overrides)=>guard({agent,name,...overrides}),
    stream:options=>handlers['llm/stream']({sessionId:agent.id,...selection,...options},()=>true),
    dispose,execute:()=>{},
  };
  Object.assign(agent,{
    ctx,loopCtx:ctx,id:session.id,session,phase:{kind:'idle',lastTurn:4},activityDone:Promise.resolve(),
    lifetimeSignal:new AbortController().signal,model:{current:()=>selection},dispatch,
    inbox:new ReactLoopInbox(()=>inbox,session,dispatch),runtimeContext:{project:()=>undefined},
    async step(decision) {
      steps.push(decision);
      for (const message of decision.messages) session.append('user/message',message,{surfaceOp:'append'});
      try { await f.execute(decision); } catch (error) { errors.push(error); throw error; }
      return {kind:'completed'};
    },
  });
  t.after(async ()=>{
    await dispose();
    await agent.whenIdle();
    assert(!api.busy());
    if (errors.length) throw errors[0];
  });
  return f;
}

test('only a confirmed idle native session on the pinned adapter admits one bounded turn',async t=>{
  const f = fixture(t);
  const {agent,ctx,start} = f;
  for (const options of [{id:'invalid'},{task:' '},{task:'x'.repeat(4001)},{requestLimit:2},{requestLimit:51},
    {minutes:0},{minutes:61},{minutes:1.5},{guard:()=>false},{guard:async()=>true},{guard:()=>{throw Error();}}])
    assert.throws(()=>start(options));
  await agent.runMaintenance(async()=>assert.throws(()=>start()));
  for (const target of ['next-turn','next-step']) {
    const pending = chat();
    agent.inbox.append(target,pending);
    assert.throws(()=>start());
    assert(agent.inbox.remove(pending.id));
  }
  const registration = ctx.llm.adapters.get(f.selection.provider);
  const adapter = registration.adapter;
  registration.adapter = {};
  assert.throws(()=>start());
  registration.adapter = adapter;
  assert.throws(()=>start({guard:()=>{f.selection.model='deepseek-v4-pro';return true;}}));
  assert.equal(f.events.filter(e=>e.type === 'turn/start').length,0);
  let checks = 0;
  assert.deepEqual(start({guard:()=>++checks === 1}),{id,workerId:agent.id});
  assert(f.api.busy());
  assert.throws(()=>start({id:'b'.repeat(32)}));
  await agent.whenIdle();
  assert.equal(checks,1);
  assert.equal(f.steps.length,1);
  assert.equal(f.steps[0].messages[0].source.orbitReviewFix,id);
  assert.throws(()=>start(),{code:'stale_id'});
});

test('catalog, files and messages share a hard cap, including rejected and detached requests',async t=>{
  const f = fixture(t);
  const late = Promise.withResolvers();
  let detached, admitted = 0;
  f.execute = ()=>{
    const count = session=>{ countAgentRequest(session); admitted++; };
    detached = late.promise.then(()=>count(f.agent.id));
    assert(f.stream());
    assert.throws(()=>f.stream({sessionId:'elsewhere'}));
    assert.throws(()=>f.stream({provider:'other'}));
    assert.throws(()=>f.stream({purpose:'session-title'}));
    count();
    count(f.agent.id);
    count();
    assert.throws(()=>count(f.agent.id),{code:'request_limit'});
    assert.throws(()=>count());
  };
  f.start();
  await f.agent.whenIdle();
  assert.equal(f.events.at(-1).data.reason.kind,'aborted');
  late.resolve();
  await assert.rejects(detached);
  assert.equal(admitted,3);
  assert.equal(f.agent.inbox.hasPending,false);
});

test('queued ordinary turn gets normal tools and no review debit, including under the same driver',async t=>{
  const f = fixture(t);
  let normal = 0;
  f.execute = ({toolStep})=>{
    if (f.steps.length === 1) {
      assert(!toolStep.declares(f.ctx.tools.get('spawn_agent')));
      assert.equal(f.guard('edit'),undefined);
      for (const name of ['pwsh','bash','spawn_agent']) assert(f.guard(name));
      assert(f.guard('edit',{arguments:{sandbox_permissions:'require_escalated'}}));
      assert(f.guard('read',{host:'other'}));
      for (let i=0;i<3;i++) countAgentRequest(f.agent.id);
    } else {
      assert(!f.api.busy());
      assert(toolStep.declares(f.ctx.tools.get('spawn_agent')));
      assert.equal(f.guard('spawn_agent'),undefined);
      for (let i=0;i<6;i++) { countAgentRequest(f.agent.id); normal++; }
    }
  };
  f.start();
  f.agent.followup(chat());
  await f.agent.whenIdle();
  assert.equal(normal,6);
  assert.equal(f.steps.length,2);
});

test('a changed model, permission, cwd or adapter stops the owned turn before another attempt',async t=>{
  for (const change of [
    f=>{f.selection.reasoningEffort='low';}, f=>{f.policy.mode='read-only';},
    f=>{f.ctx.workingDirectory.get=()=>undefined;}, f=>{f.ctx.llm.adapters.clear();},
  ]) {
    const f = fixture(t);
    f.execute = ()=>{
      countAgentRequest(f.agent.id);
      change(f);
      assert.throws(()=>countAgentRequest());
      assert(f.guard('edit'));
    };
    f.start();
    await f.agent.whenIdle();
    assert.equal(f.events.at(-1).data.reason.kind,'aborted');
  }
});

test('steering interrupts only the bounded work and wakes a new native turn with its own tools',async t=>{
  const f = fixture(t);
  const steering = chat();
  f.start();
  f.agent.steer(steering);
  await f.agent.whenIdle();
  assert.deepEqual(f.events.filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind),['aborted','completed']);
  assert.equal(f.steps.length,1);
  assert.deepEqual(f.steps[0].messages,[steering]);
  assert(f.steps[0].toolStep.declares(f.ctx.tools.get('spawn_agent')));
  assert.equal(f.agent.inbox.hasPending,false);
});

test('an idle timeout from a completed pass cannot cancel a longer ordinary turn',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const f = fixture(t);
  const wait = Promise.withResolvers(), ready = Promise.withResolvers();
  f.execute = ()=>{
    if (f.steps.length === 2) { ready.resolve(); return wait.promise; }
  };
  f.start();
  f.agent.followup(chat());
  await ready.promise;
  try {
    t.mock.timers.tick(60000);
    await f.dispose();
    assert(!f.agent.phase.abort.signal.aborted);
  } finally { wait.resolve(); }
  await f.agent.whenIdle();
  assert.equal(f.events.at(-1).data.reason.kind,'completed');
});

test('timeout or disposal before step admission removes only the returned review claim',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  for (const timeout of [true,false]) {
    const f = fixture(t);
    const hold = Promise.withResolvers();
    f.ctx.systemPrompt.assemble = ()=>hold.promise;
    f.start();
    const next = chat();
    f.agent.followup(next);
    if (timeout) t.mock.timers.tick(60000);
    else void f.dispose();
    assert(f.agent.phase.abort.signal.aborted);
    assert(f.api.busy());
    hold.resolve({contexts:[]});
    await f.agent.whenIdle();
    assert.deepEqual(f.agent.inbox.nextTurn,[next]);
    assert.equal(f.steps.length,0);
    assert.equal(f.api.busy(),false);
  }
});

test('restart drops orphan claims and refuses retry or auto-resume until a fresh human message',async t=>{
  for (const event of [
    {type:'agent/inbox/spliced',data:{inserted:[marker]}},
    {type:'user/message',data:marker,surfaceOp:'append'},
  ]) {
    const f = fixture(t,[event,...Array(70).fill({type:'ignored'})]);
    f.handlers['agent/created']({agent:f.agent,source:'resume'});
    assert.equal(f.pages.length,0);
    for (const kind of ['session-auto-resume','retry']) {
      f.agent.followup(chat(kind));
      await f.agent.whenIdle();
      assert.equal(f.agent.inbox.hasPending,false);
    }
    assert(f.pages.length>1 && f.pages.every(size=>size<=64));
    assert.equal(f.steps.length,0);
    f.agent.followup(chat());
    await f.agent.whenIdle();
    f.agent.followup(chat('retry'));
    await f.agent.whenIdle();
    assert.equal(f.steps.length,2);
  }
  const f = fixture(t);
  const pending = chat();
  f.agent.inbox.append('next-turn',marker);
  f.agent.inbox.append('next-turn',pending);
  f.handlers['agent/created']({agent:f.agent,source:'resume'});
  assert.deepEqual(f.agent.inbox.nextTurn,[pending]);
});
