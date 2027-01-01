import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { allowsPeer, createGroupSession, groupAuthority, groupModels, projectSessions, updateGroupSession } from '../src/group-sessions.js';

const efforts = ['off','low','high','max'];
const flash = {provider:'deepseek-official',model:'deepseek-flash'};
const pro = {provider:'deepseek-official',model:'deepseek-v4-pro'};

function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(),'group-sessions-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root = join(dir,'project'), other = join(dir,'other');
  mkdirSync(root); mkdirSync(other);
  const live = new Map(), agents = new Map(), cache = new Map(), headers = [], calls = [], archived = [];
  const resources = [{kind:'dir',path:root}];
  const env = {id:'env',resources};
  const services = {
    llm:{adapters:new Map(),listModels(){ throw Error('network'); },resolveModelInfo(){ throw Error('network'); }},
    credentials:{describe:async ref=>({configured:ref === 'KEY'})},
    deepseekAccount:{getState:async()=>({status:'signed-out'})},
  };
  function adapter(connection) {
    return {adapter:{dependencies:{options:()=>connection},connection(){ throw Error('network'); },
      async resolveModel(provider,id) {
        await this.connection();
        return {provider,id,name:'Label '+id,secret:'private',reasoning:{efforts:efforts.map(id=>({id,name:id}))}};
      }}};
  }
  services.llm.adapters.set('deepseek-official',adapter({apiKeyEnv:'KEY',
    offered:[{id:'deepseek-flash'},{id:'deepseek-v4-pro'}]}));
  services.llm.adapters.set('deepseek-account',adapter({catalog:{offered:[{id:'deepseek-flash'}]}}));
  const workspace = {id:'w1',defaultEnvironmentId:'env',getSessionHeaders:()=>headers,
    get sessionIds() { return headers.map(h=>h.id); }};
  const header = (id,extra) => ({id,cwd:root,agentPreset:'standard',isSeeded:false,...extra});
  function open(id,extra={},state={}) {
    const head = header(id,extra);
    headers.unshift(head);
    const session = {id,header:head,turn:{lastTurn:0,openTurnStartSeq:null},preset:'standard',dir:head.cwd,...state};
    live.set(id,session);
    const agent = {id,session,status:'idle',phase:{kind:'idle'},lifetimeSignal:new AbortController().signal,
      inbox:{hasPending:false,nextTurn:[],nextStep:[]},
      model:{chosen:undefined,current(){ return this.chosen ?? {...flash,reasoningEffort:'high'}; },
        select(v){ calls.push(['select',id,v]); this.chosen = v; }}};
    agents.set(id,agent);
    return agent;
  }
  const ctx = {
    get:name=>services[name],
    workspaceRegistry:{archivedSessionIds:archived,get:id=>id === 'w1' ? workspace : undefined,
      environments:{get:()=>env,mainDirectory:()=>env.resources[0].path},
      archiveSession:async id=>{ calls.push(['archive',id]); archived.push(id); }},
    sessions:{get:id=>live.get(id),flush:async s=>{ calls.push(['flush',s.id]); }},
    agents:{get:id=>agents.get(id),turnBoundaryOf:s=>s.turn},
    agentPresets:{presetForSession:s=>s.preset},
    workingDirectory:{get:s=>s.dir,host:s=>s.host},
    sessionProjections:{getProjectionsFromCache:head=>cache.has(head.id) ? {values:cache.get(head.id)} : undefined},
    agentDefaultModel:{currentSelection:()=>({...flash}),saveSelection(){ throw Error('global default changed'); }},
    sessionTitle:{get:s=>s.title && {title:s.title},rename:(s,title)=>{ calls.push(['rename',s.id,title]); s.title = title; }},
    sessionController:{
      selectModel(){ throw Error('global default changed'); },
      prompt(){ throw Error('message sent'); },
      create:async request=>{ calls.push(['create',request]); open('session-new'); return {sessionId:'session-new'}; },
      resolveAgent:async id=>{ calls.push(['resolve',id]); return agents.has(id) ? {agent:agents.get(id)} : {error:Error('missing')}; },
    },
  };
  return {ctx,dir,root,other,env,headers,header,live,agents,cache,calls,archived,services,workspace,open,adapter};
}

const code = expected => error => error.code === expected;
const settings = {handle:'ada',name:'Ada',role:'Reviewer',provider:null,model:null,effort:null};

test('project polling keeps ordinary chats and never wakes an agent', t=>{
  const f = fixture(t);
  f.open('blank');
  f.open('busy',{},{turn:{lastTurn:2,openTurnStartSeq:9}}).status = 'running';
  f.open('fork',{isSeeded:true,parentSession:'busy'});
  f.open('rewind',{origin:'rewind',parentSession:'gone'});
  f.open('side',{origin:'side'});
  f.open('child',{origin:'subagent'});
  f.open('deep',{delegationDepth:1});
  f.open('session-orbit-'+'a'.repeat(32)+'-worker');
  f.open('elsewhere',{cwd:f.other});
  f.open('moved',{},{dir:f.other});
  f.open('remote',{},{host:{id:'ssh',cwd:'/'}});
  f.open('custom',{},{preset:'minimal'});
  f.open('hidden'); f.archived.push('hidden');
  for (const id of ['cold-blank','cold-used','cold-moved','cold-custom','cold-remote']) f.headers.push(f.header(id));
  f.cache.set('cold-blank',{sessionListMetadata:{blank:true}});
  f.cache.set('cold-moved',{workingDirectory:f.other});
  f.cache.set('cold-custom',{agentPreset:'minimal'});
  f.cache.set('cold-remote',{workingDirectoryHost:{id:'ssh',cwd:'/'}});
  assert.deepEqual(projectSessions(f.ctx,'w1'),[
    {sessionId:'rewind',status:'idle',blank:true},
    {sessionId:'fork',status:'idle',blank:true},
    {sessionId:'busy',status:'running',blank:false},
    {sessionId:'blank',status:'idle',blank:true},
    {sessionId:'cold-blank',status:'idle',blank:true},
    {sessionId:'cold-used',status:'idle',blank:false},
  ]);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(projectSessions(f.ctx,'missing'),[]);
});

test('Creator membership follows the selected preset and the same project boundaries as Standard', t=>{
  const f = fixture(t);
  const creator = {agentPreset:'cordis'}, live = {preset:'cordis'};
  f.open('creator',creator,{...live,turn:{lastTurn:1,openTurnStartSeq:null}});
  f.open('changed-to-creator',{},live);
  f.open('changed-away',creator,{preset:'minimal'});
  f.open('elsewhere',creator,{...live,dir:f.other});
  f.open('remote',creator,{...live,host:{id:'remote'}});
  f.open('child',{...creator,origin:'subagent'},live);
  f.open('archived',creator,live);
  f.archived.push('archived');
  f.headers.push(f.header('header',creator),f.header('cached'),f.header('switched',creator),
    f.header('foreign', {...creator,cwd:f.other}),f.header('remote-cached',creator),f.header('unknown',{agentPreset:'custom'}));
  f.cache.set('cached',{agentPreset:'cordis',sessionListMetadata:{blank:true},title:'Private name'});
  f.cache.set('switched',{agentPreset:'minimal'});
  f.cache.set('remote-cached',{workingDirectoryHost:{id:'remote'}});
  assert.deepEqual(projectSessions(f.ctx,'w1'),[
    {sessionId:'changed-to-creator',status:'idle',blank:true},
    {sessionId:'creator',status:'idle',blank:false},
    {sessionId:'header',status:'idle',blank:false},
    {sessionId:'cached',status:'idle',blank:true,named:true},
  ]);
  assert.deepEqual(f.calls,[]);
});

test('unsafe project directories list nothing and cannot create', async t=>{
  const f = fixture(t);
  f.open('chat');
  const path = f.root;
  for (const resources of [[],[{kind:'dir',path},{kind:'dir',path:f.other}],[{kind:'ssh',path}],
    [{kind:'dir',path:join(f.dir,'missing')}],[{kind:'dir',path:path+'/../project'}],[{kind:'dir',path:'project'}]]) {
    f.env.resources = resources;
    assert.deepEqual(projectSessions(f.ctx,'w1'),[]);
    await assert.rejects(createGroupSession(f.ctx,'w1',settings),code('source_unavailable'));
  }
  assert.deepEqual(f.calls,[]);
});

test('models come from local snapshots of configured providers and expose only public fields', async t=>{
  const f = fixture(t);
  assert.deepEqual(await groupModels(f.ctx),[flash,pro].map(m=>({...m,label:'Label '+m.model,efforts})));
  f.services.deepseekAccount.getState = async()=>({status:'credential-stored'});
  assert.equal((await groupModels(f.ctx))[0].provider,'deepseek-account');
  f.services.credentials.describe = async()=>{ throw Error('store unavailable'); };
  assert.deepEqual((await groupModels(f.ctx)).map(m=>m.provider),['deepseek-account']);
  f.services.llm = undefined;
  assert.deepEqual(await groupModels(f.ctx),[]);
});

test('configured Pi profiles expose only the local catalog and accept its exact model and effort',async t=>{
  const f=fixture(t), route={provider:'opencode-go',model:'deepseek-v4.1-flash-1214'};
  let lookups=0;
  f.services.llm.adapters.set(route.provider,{adapter:{
    config:{profiles:{private:'never return'}},
    listModels(){ lookups++;throw Error('network'); },
    current:()=>({profiles:new Set([route.provider]),models:{getModels:()=>[{id:route.model}]}}),
    modelInfo:()=>({name:'DeepSeek V4.1 Flash 1214',reasoning:{efforts:[{id:'high'}]},key:'never return'}),
  }});
  const catalog=await groupModels(f.ctx);
  assert.deepEqual(catalog.at(-1),{...route,label:'DeepSeek V4.1 Flash 1214',efforts:['high']});
  assert.deepEqual(catalog.map(m=>m.provider),['deepseek-official','deepseek-official','opencode-go']);
  await assert.rejects(createGroupSession(f.ctx,'w1',{...settings,...route,effort:'max'}),code('model_unavailable'));
  await createGroupSession(f.ctx,'w1',{...settings,...route,effort:'high'});
  assert.deepEqual(f.agents.get('session-new').model.current(),{...route,reasoningEffort:'high'});
  assert.deepEqual(f.ctx.agentDefaultModel.currentSelection(),flash);
  assert.equal(lookups,0);
});

test('planning and read-only peers can discuss without inheriting writes, extra roots or auto-approval',()=>{
  const write={root:'w',level:1,extra:[],ask:true}, read={...write,level:0}, plan={...write,planning:true};
  assert(allowsPeer(plan,plan) && allowsPeer(plan,read) && allowsPeer(read,read));
  for (const target of [write,{...read,ask:false},{...read,root:'other'},null]) {
    assert(!allowsPeer(plan,target));
    assert(!allowsPeer(read,target));
  }
  assert(!allowsPeer(write,{...write,extra:['another grant']}));
  assert(!allowsPeer(write,{...write,level:2}));
  assert(!allowsPeer(null,read));
});

test('a pending plan constrains a new desk even if the caller leaves plan mode during creation',async t=>{
  const f=fixture(t), parent=f.open('parent');
  const {ctx}=f;
  ctx.sandboxPolicy={resolve:({session})=>({workspaceRoot:f.root,mode:session.presetMode??'workspace-write'})};
  f.services.approval={overrideOf:()=>'ask'};
  ctx.permissionPresets={resolve:sandbox=>({sandbox,approval:'ask'}),set:(session,mode)=>{ session.presetMode=mode; }};
  let pending=true;
  ctx.sessionProjections.getProjections=session=>({values:{plan:{active:false,pending:session===parent.session && pending}}});
  const initial=groupAuthority(ctx,parent.id);
  assert(initial.planning);
  pending=false;
  const id=await createGroupSession(ctx,'w1',settings,{caller:parent.id,initial,admitted:()=>true});
  assert.equal(groupAuthority(ctx,id).level,0);
  assert.equal(groupAuthority(ctx,parent.id).level,1);
  ctx.sessionProjections.getProjections=()=>({values:{plan:{active:false,pending:false}},error:'stale'});
  assert.equal(groupAuthority(ctx,parent.id),null);
});

test('creation adds one named blank session and leaves the default model alone', async t=>{
  const f = fixture(t);
  assert.equal(await createGroupSession(f.ctx,'w1',settings),'session-new');
  assert.deepEqual(f.calls,[['create',{workspaceId:'w1',agentPreset:'standard'}],['resolve','session-new'],
    ['rename','session-new','Ada'],['flush','session-new']]);
  assert.deepEqual(projectSessions(f.ctx,'w1'),[{sessionId:'session-new',status:'idle',blank:true,named:true}]);
});

test('existing named desks are distinguishable from temporary blanks without exporting private titles', t=>{
  const f = fixture(t);
  f.open('live',{},{title:'Private live title'});
  f.headers.push(f.header('asleep'),f.header('unused'));
  f.cache.set('asleep',{sessionListMetadata:{blank:true},title:'Private cached title'});
  f.cache.set('unused',{sessionListMetadata:{blank:true},title:null});
  assert.deepEqual(projectSessions(f.ctx,'w1'),[
    {sessionId:'live',status:'idle',blank:true,named:true},
    {sessionId:'asleep',status:'idle',blank:true,named:true},
    {sessionId:'unused',status:'idle',blank:true},
  ]);
  assert.deepEqual(f.calls,[]);
});

test('creation applies explicit model and effort to that session only', async t=>{
  const f = fixture(t);
  await createGroupSession(f.ctx,'w1',{...settings,name:'',...pro,effort:'max'});
  assert.deepEqual(f.calls.slice(2,4),[['select','session-new',{...pro,reasoningEffort:'max'}],['rename','session-new','ada']]);
  const g = fixture(t);
  await createGroupSession(g.ctx,'w1',{...settings,effort:'low'});
  assert.deepEqual(g.calls[2],['select','session-new',{...flash,reasoningEffort:'low'}]);
});

test('invalid choices fail before a session exists', async t=>{
  const f = fixture(t);
  for (const [patch,expected] of [[{model:'deepseek-flash'},'invalid_request'],[{provider:'deepseek-official'},'invalid_request'],
    [{...pro,effort:'extreme'},'model_unavailable'],[{provider:'other',model:'x'},'model_unavailable'],
    [{effort:{}},'invalid_request'],[{name:' ',handle:''},'invalid_request']])
    await assert.rejects(createGroupSession(f.ctx,'w1',{...settings,...patch}),code(expected));
  f.services.orbitRemote = {draining:()=>true};
  await assert.rejects(createGroupSession(f.ctx,'w1',settings),code('source_unavailable'));
  assert.deepEqual(f.calls,[]);
});

test('a session that cannot be configured is archived, not left in the project', async t=>{
  const f = fixture(t);
  f.ctx.sessionTitle.rename = ()=>{ throw Error('title failed'); };
  await assert.rejects(createGroupSession(f.ctx,'w1',settings),e=>e.code === 'create_failed' && e.sessionId === 'session-new');
  assert.deepEqual(projectSessions(f.ctx,'w1'),[]);
});

test('updates write only what changed and keep existing chat titles', async t=>{
  const f = fixture(t), agent = f.open('chat',{},{turn:{lastTurn:1,openTurnStartSeq:null},title:'Ada'});
  const update = (next,prev=settings) => updateGroupSession(f.ctx,'w1','chat',{...settings,...next},prev);
  assert.deepEqual(await update({name:'Grace',role:'Tester'}),{model:false,name:false});
  assert.deepEqual(await update(pro,{...settings,...pro}),{model:false,name:false});
  assert.deepEqual(f.calls,[],'unchanged settings do not wake the agent');
  assert.deepEqual(await update(pro),{model:true,name:false});
  assert.deepEqual(agent.model.current(),{...pro,reasoningEffort:'high'});
  await update({...pro,effort:'max'},{...settings,...pro});
  assert.deepEqual(agent.model.current(),{...pro,reasoningEffort:'max'});
  assert.deepEqual(await update({},{...settings,...pro,effort:'max'}),{model:true,name:false});
  assert.deepEqual(agent.model.current(),flash,'clearing an override restores the default for this desk only');
  assert.equal(agent.session.title,'Ada');
});

test('a blank chat follows its group name until someone titles it', async t=>{
  const f = fixture(t), agent = f.open('chat',{},{title:'Ada'});
  const rename = (name,previous) => updateGroupSession(f.ctx,'w1','chat',{...settings,name},{...settings,name:previous});
  assert.deepEqual(await rename('Grace','Ada'),{model:false,name:true});
  agent.session.title = 'My own title';
  assert.deepEqual(await rename('Lin','Grace'),{model:false,name:false});
  assert.equal(agent.session.title,'My own title');
});

test('updates refuse busy, foreign and concurrently started agents', async t=>{
  const f = fixture(t), agent = f.open('chat');
  f.open('foreign',{cwd:f.other});
  const update = id => updateGroupSession(f.ctx,'w1',id,{...settings,...pro},settings);
  await assert.rejects(update('foreign'),code('source_unavailable'));
  agent.status = 'running';
  await assert.rejects(update('chat'),code('busy'));
  agent.status = 'idle'; agent.inbox.nextTurn.push({});
  await assert.rejects(update('chat'),code('busy'));
  agent.inbox.nextTurn.pop();
  f.services.credentials.describe = async()=>{ f.archived.push('chat'); return {configured:true}; };
  await assert.rejects(update('chat'),code('source_unavailable'));
  assert(!f.calls.some(([name])=>name === 'select'));
});
