import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { scratch } from '../bench/harness.js';
import { harness, runtime } from '../scripts/harness.js';
import { allOff } from '../src/features.js';

// Use the built plugin and real clients. Only the host, policy and idle clock
// are controlled here. Observe the detached warmup without blocking pre-step.
async function fixture(t, mode = 'off') {
  const home = scratch(), root = join(home,'workspace');
  mkdirSync(root);
  for (const file of ['first','second']) writeFileSync(join(root,file+'.ts'),'export const '+file+' = 1;');
  const env = {...allOff, DSH_HOME:home, DSH_PRO_MODE:mode, DSH_PRO_TRACE:'0', DSH_PRO_SEARCH:'off',
    DSH_PRO_EDIT_CHECK:'on', DSH_PRO_POLICY_CACHE:'on'};
  const saved = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  const effects=[], stops=[], warm=[], hooks={}, services={};
  t.after(async()=>{
    for (const dispose of effects.reverse()) await dispose();
    await Promise.all(stops);
    for (const [key,value] of Object.entries(saved)) {
      if (value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  });
  Object.assign(process.env,env);
  const dir=join(runtime,'node_modules/@deepseek-ai/dsh-base/intelligence');
  const {installIntelligence}=await import(pathToFileURL(join(dir,'plugin.js')));
  const {IndexClient}=await import(pathToFileURL(join(dir,'client.js')));
  const {default:Sandbox}=await import(pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-fs-sandbox')));
  const {ask,stop}=IndexClient.prototype;
  t.mock.method(IndexClient.prototype,'ask',function(q,options){
    const pending=ask.call(this,q,options);
    if (q.kind==='warm') warm.push({client:this,pending});
    return pending;
  });
  t.mock.method(IndexClient.prototype,'stop',function(reason){
    const exit=stop.call(this,reason);
    if (exit) stops.push(exit);
    return exit;
  });
  t.mock.timers.enable({apis:['setTimeout']});
  const definitions={read:{},grep:{}};
  services.sandboxPolicy={resolve:()=>({mode:'workspace-write',workspaceRoot:root})};
  installIntelligence({
    on(key,fn){(hooks[key]??=[]).push(fn)}, effect(fn){effects.push(fn())},
    provide(key,value){services[key]=value}, get:key=>services[key],
    systemPrompt:{section(){},getSectionOrder:()=>1},
    fs:Object.create(Sandbox.prototype), workingDirectory:{get:()=>root,host:()=>undefined},
    tools:{get:key=>definitions[key],guard(){},checkGuards(){}},
    async waterfall(_,key,exec,next) {
      assert.equal(key,'tools/pre-execute');
      await exec.agent.wait?.();
      exec.agent.reads.push(exec.arguments.file_path);
      return exec.arguments.file_path===exec.agent.deny ? {kind:'ask'} : next();
    },
  });
  async function emit(key,...args) { for (const fn of hooks[key]) await fn(...args); }
  async function create(id) {
    const tools=new Map();
    const register=tool=>{tools.set(tool.name,tool);return ()=>tools.delete(tool.name)};
    const agent={id,session:{id,header:{cwd:root}},model:{current:()=>({provider:'deepseek-account'})},
      tools,ctx:{tools:{register}},
      status:'idle',turn:0,reads:[]};
    await emit('agent/created',{agent,source:'startup'});
    return agent;
  }
  function status(agent,status) {
    agent.status=status;
    return emit('agent/status',{agent,status});
  }
  async function start(agent) {
    await status(agent,'running');
    const n=warm.length;
    const messages=[{source:{kind:'user'},content:[{type:'text',text:'Inspect these definitions'}]}];
    await emit('agent/pre-step',{agent,turn:++agent.turn,step:1,signal:new AbortController().signal},
      async()=>({kind:'enter',messages}));
    if (warm[n]) return {index:warm[n].client,result:await warm[n].pending};
  }
  return {create,start,status,stops,drop:agent=>emit('agent/disposed',{agent})};
}

test('idle pressure respects queued jobs, wake, active peers, cancellation and fresh authorization',async t=>{
  const {create,start,status,drop}=await fixture(t);
  const agents=[],clients=[];
  for (const id of ['a','b','c','d']) {
    const agent=await create(id);
    const {index,result}=await start(agent);
    assert.equal(result.stats.files,2);
    agents.push(agent);
    clients.push(index);
  }
  assert.equal(new Set(clients).size,4);
  const [a,b,c,d]=agents, [first,second,third,fourth]=clients;
  const reached=Promise.withResolvers(), gate=Promise.withResolvers(), control=new AbortController();
  a.wait=()=>{reached.resolve();return gate.promise};
  const blocked=first.ask({kind:'stats'},{signal:control.signal});
  await reached.promise;
  const queued=first.ask({kind:'stats'});
  for (const agent of [a,b,c]) await status(agent,'idle');
  control.abort();
  assert.equal((await blocked).error,'cancelled');
  t.mock.timers.tick(100);
  assert(!first.closed);
  delete a.wait;
  gate.resolve();
  assert.equal((await queued).stats.files,2);
  t.mock.timers.tick(100);
  assert(first.closed);
  t.mock.timers.tick(59_799);
  assert(!second.closed && !third.closed);
  assert.equal(await start(b),undefined);
  t.mock.timers.tick(1);
  assert(third.closed && !second.closed && !fourth.closed);
  a.deny='second.ts';
  a.reads.length=0;
  const fresh=await start(a);
  assert.notEqual(fresh.index,first);
  assert.equal(fresh.result.stats.files,1);
  assert.equal(fresh.result.stats.permissionHits,0);
  assert(a.reads.includes('second.ts'));
  assert.equal((await fourth.ask({kind:'stats'})).stats.files,2);
  await status(d,'idle');
  await drop(d);
  assert(fourth.closed);
});

test('automatic navigation releases an activated agent even without a first turn',async t=>{
  const {create,stops,drop}=await fixture(t,'auto');
  const agent=await create('promoted');
  t.mock.timers.tick(59_999);
  assert.equal(stops.length,0);
  t.mock.timers.tick(1);
  assert.equal(stops.length,1);
  await drop(agent);
  assert.equal(stops.length,1);
});

test('a different root during client construction stops the worker before its first request',async t=>{
  const {create,start,status,stops}=await fixture(t);
  const agent=await create('construction');
  const native=realpathSync.native, root=native(agent.session.header.cwd);
  const other=join(root,'other');
  mkdirSync(other);
  let resolutions=0;
  t.mock.method(realpathSync,'native',(path,...args)=>{
    const resolved=native(path,...args);
    return resolved===root && ++resolutions===2 ? other : resolved;
  });
  assert(!await start(agent),'mismatched client received a warmup');
  assert.equal(resolutions,2);
  assert.equal(stops.length,1);
  assert.deepEqual(agent.reads,[]);
  await status(agent,'idle');
  const {index,result}=await start(agent);
  assert.equal(index.root,root);
  assert.equal(result.stats.files,2);
  assert.equal(result.stats.permissionHits,0);
  assert(agent.reads.includes(join(root,'first.ts')));
});

test('lookup rechecks the actual client root before publishing a result',async t=>{
  const {create,start}=await fixture(t,'tools');
  const agent=await create('lookup');
  const {index}=await start(agent);
  const lookup=()=>agent.tools.get('explore_codebase').execute({query:'first'},
    {agent,signal:new AbortController().signal});
  // Simulate a mismatched client while the host and saved scope still agree.
  const other=join(index.root,'other');
  agent.wait=()=>{index.root=other};
  await assert.rejects(lookup(),/Index unavailable/,'mismatched lookup returned a result');
  assert(index.closed);
  delete agent.wait;
  assert.match(await lookup(),/first\.ts:1/);
});
