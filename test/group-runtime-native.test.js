import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { harness, runtime } from '../scripts/harness.js';

// Runs the real agent loop, inbox, tool pipeline and session log in memory.
// The model is a local script. Nothing touches a network, profile or disk store.
const native = harness(process.env.DSH_GROUP_RUNTIME ?? runtime);
const load = name => import(pathToFileURL(native.resolve('@deepseek-ai/'+name)));
registerHooks({resolve(specifier,context,next) {
  if (specifier.startsWith('@deepseek-ai/') && context.parentURL?.includes('/src/group-runtime'))
    return {url:pathToFileURL(native.resolve(specifier)).href,shortCircuit:true};
  return next(specifier,context);
}});
const { abortGroupTurns, deliverGroupMessage, installGroupRuntime } =
  await import(pathToFileURL(join(import.meta.dirname,'../src/group-runtime.js')));
const { Context } = await load('cordis');
const { createUserMessage, LlmAdapter } = await load('dsh-llm');

async function host(t,respond) {
  const ctx = new Context();
  t.after(()=>ctx.fiber.dispose());
  for (const name of ['dsh-session-data-persisted','dsh-session-projection','dsh-session-store','dsh-llm','dsh-agent',
    'dsh-system-prompt','dsh-tools','dsh-tool-registry-native','dsh-agent-loop']) {
    const module = await load(name);
    await ctx.plugin(module.default ?? module,name === 'dsh-system-prompt' ? {includeRuntimeContext:false,includeHarnessIdentity:false} : {});
  }
  const requests = [];
  class Fake extends LlmAdapter {
    async *stream(options) {
      requests.push(options);
      const content = await respond(options,requests.length);
      let index = 0;
      for (const block of content) {
        yield {type:'block-start',index,blockType:block.type};
        yield {type:'block-end',index:index++,block};
      }
      yield {type:'finish',reason:{kind:content.some(block=>block.type === 'tool-call') ? 'tool-calls' : 'stop'}};
    }
  }
  const finished = [], posts = [], seen = [];
  const members = ['a','b'].map(id=>({sessionId:id,handle:id,name:id,role:'',model:'m',status:'idle',seen:0}));
  let api;
  await ctx.plugin({name:'group-test',inject:['agents','tools','llm','agentLoop'],apply(child) {
    child.llm.registerAdapter(['fake'],new Fake());
    child.provide('sessionController',{resolveAgent:async id=>({agent:child.agents.get(id)})});
    api = installGroupRuntime(child,{
      context:async()=>({workspaceId:'w',revision:1,self:members[0],members,messages:[]}),
      seen:async(...args)=>{ seen.push(args); },history:async()=>({messages:[]}),
      post:async(...args)=>{ posts.push(args); return {ok:true,delivered:['b']}; },
      finished:async(...args)=>{ finished.push(args); },
    });
  }});
  const create = async id => (await ctx.agents.create({sessionId:id,agentOptions:{provider:'fake',model:'m'}})).agent;
  return {ctx,api,requests,finished,posts,seen,create};
}
const say = text => [{type:'text',text}];
const settle = async agent => { await agent.whenIdle(); await new Promise(resolve=>setImmediate(resolve)); };

test('the native loop wakes an idle session, runs a named tool call and publishes only the final reply',async t=>{
  const f = await host(t,(_options,n)=>n === 1
    ? [{type:'text',text:'interim'},{type:'tool-call',id:'call-1',name:'ping_agent',arguments:{agent:'b',message:'help'}}]
    : say('final'));
  const a = await f.create('a');
  assert.equal(a.status,'idle');
  await deliverGroupMessage(f.ctx,'a','please look','r1',{workspaceId:'w'});
  await settle(a);
  assert.deepEqual(f.requests[0].tools.map(item=>item.name).sort(),
    ['create_group_agent','group_chat_history','group_chat_post','list_group_models','ping_agent']);
  assert.match(JSON.stringify(f.requests[0].messages),/please look.*project-group-context/s);
  assert.deepEqual(f.posts,[['a',{text:'help',to:['b'],root:'r1'}]]);
  assert.deepEqual(f.finished,[['a',{text:'final',status:'completed',root:'r1'}]]);
  // The second request extends the first byte for byte.
  assert.deepEqual(f.requests[1].messages.slice(0,f.requests[0].messages.length),f.requests[0].messages);
});

test('work and handoffs wait for an agent-authored owner reply to be committed',async t=>{
  const tool=(id,name,args)=>[{type:'tool-call',id,name,arguments:args}];
  const f=await host(t,(_options,n)=>{
    if (n===1) return tool('early','group_chat_history',{});
    if (n===2) return tool('ack','group_chat_post',{message:'I’ll ask @b about the tests.'});
    if (n===3) return tool('share','ping_agent',{agent:'b',message:'Please test.'});
    return say('Done.');
  });
  const a=await f.create('a');
  await deliverGroupMessage(f.ctx,'a','work with @b','request',{seq:9,workspaceId:'w',from:null});
  await settle(a);
  assert.equal(f.requests.length,4);
  assert.match(JSON.stringify(f.requests[1].messages.at(-1)),/Before doing work/);
  assert.deepEqual(f.posts,[
    ['a',{root:'request',replyTo:9,text:'I’ll ask @b about the tests.'}],
    ['a',{root:'request',to:['b'],text:'Please test.'}],
  ]);
  assert.equal(f.finished[0][1].text,'Done.');
});

test('the native loop keeps a busy private answer out of the group and answers the group next',async t=>{
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const f = await host(t,async(_options,n)=>{
    if (n > 1) return say('group answer');
    started.resolve();
    await gate.promise;
    return say('PRIVATE');
  });
  const a = await f.create('a');
  a.followup(createUserMessage({content:say('private question'),source:{kind:'user'}}));
  await started.promise;
  await deliverGroupMessage(f.ctx,'a','group question','r1');
  gate.resolve();
  await settle(a);
  assert.equal(f.requests.length,2);
  assert.deepEqual(f.finished,[['a',{text:'group answer',status:'completed',root:'r1'}]]);
});

test('the native loop stops group work, never replays it and still runs queued private input',async t=>{
  const started = Promise.withResolvers();
  const f = await host(t,async(options,n)=>{
    if (n > 1) return say('private done');
    started.resolve();
    await new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted'))));
  });
  const a = await f.create('a');
  await deliverGroupMessage(f.ctx,'a','long group work','r1');
  await started.promise;
  a.followup(createUserMessage({content:say('my own question'),source:{kind:'user'}}));
  assert.deepEqual(abortGroupTurns(f.ctx,{root:'r1'}),{cancelled:1});
  await settle(a);
  assert.equal(f.requests.length,2);
  assert.match(JSON.stringify(f.requests[1].messages),/my own question/);
  assert.deepEqual(f.finished,[['a',{text:'',status:'cancelled',root:'r1'}]]);
});
