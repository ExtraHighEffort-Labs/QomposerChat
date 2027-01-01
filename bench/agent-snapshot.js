import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

// Exercise the built host and workspace entities. Only the in-memory records,
// resident agents, services and request/response streams are synthetic.
export async function dashboard(runtime,roots,{total,resident,newest=false,runs=[]}) {
  assert.equal(process.env.DSH_PRO_OFFLINE,'1');
  const load=file=>import(pathToFileURL(join(runtime,'node_modules/@deepseek-ai',file)));
  const {installDelegation}=await load('dsh-base/delegation.js');
  const {WorkspaceRegistry}=await load('dsh-workspace/lib/index.js');
  const {default:Sandbox}=await load('dsh-fs-sandbox/lib/index.js');
  const names=Array.from({length:total},(_,i)=>'session-'+String(i).padStart(12,'0'));
  const table=new Map(roots.map((_,i)=>['project-'+i,{sessionIds:[]}]));
  const state={workspaceIds:[...table.keys()],archivedSessionIds:[]};
  const hidden=new Set();
  names.forEach((id,i)=>table.get(state.workspaceIds[i%roots.length]).sessionIds.push(id));
  table.update=async (key,change)=>{
    const next=change(table.get(key));
    table.set(key,next);
    return next;
  };
  const host={table:()=>table,sessionIndexed:id=>!hidden.has(id),readSessionHeader:async id=>hidden.delete(id)};
  const registry=Object.assign(Object.create(WorkspaceRegistry.prototype),{host,state,table,entities:new Map()});
  registry.rebuildEntities();
  const agents=new Map(),states=new Map();
  const first=newest ? 0 : total-resident;
  for (let i=first;i<first+resident;i++) {
    const id=names[i];
    const agent={id,status:'idle',session:{id,header:{cwd:roots[i%roots.length]},mode:'workspace-write',
      approval:'ask',permission:'workspace-write',preset:'standard'},
      selection:{provider:'deepseek-official',model:'deepseek-flash'},
      model:{current:()=>agent.selection},ctx:{get:key=>key==='planMode' ? {get:a=>a.plan} : undefined}};
    agents.set(id,agent);
    states.set(agent,{});
  }
  let startup,route;
  const cleanup=[];
  const ctx={
    agents,workspaceRegistry:registry,fs:Object.create(Sandbox.prototype),
    sandboxPolicy:{resolve:({session:s})=>({workspaceRoot:s.policyRoot??s.header.cwd,mode:s.mode,
      additionalWritableRoots:s.additionalRoots})},
    workingDirectory:{get:s=>s.directory??s.header.cwd,host:s=>s.host},
    approval:{overrideOf:s=>s.approval},permissionPresets:{current:s=>s.permission},
    agentPresets:{presetForSession:s=>s.preset},tools:{get:(name,a)=>a.denied!==name,guard(){}},
    inject(keys,start){startup=start(ctx);},on(){},provide(){},get(){},
    effect(start){const stop=start();if (stop) cleanup.push(stop);},
    webServer:{register(value){route=value;},tapIndex(){}},
    storageDomain:{async open(){return {global:{get:()=>({runs})},async close(){}};}},
  };
  installDelegation(ctx,states);
  await startup;
  assert.equal(route.path,'/orbit/agents');
  async function request({etag,kind='owner',start}={}) {
    // Invalid budget reaches eligibility checks but can never enqueue a job.
    const req=start ? Readable.from([Buffer.from(JSON.stringify({action:'start',sourceId:start,
      id:'a'.repeat(32),task:'offline',requestLimit:0}))]) : {};
    Object.assign(req,{method:start?'POST':'GET',url:route.path,headers:{host:'local',origin:'http://local',
      'x-orbit-agents':'1','content-type':'application/json','if-none-match':etag}});
    const reply={};
    await route.handler(req,{writeHead(status,headers){reply.status=status;reply.etag=headers.ETag;},
      end(body){reply.body=body;}},{principal:{kind}});
    return reply;
  }
  return {agents,states,ctx,registry,hidden,request,async close(){for (const stop of cleanup.reverse()) await stop();}};
}

// Count work in a separate request, outside every timing sample.
export async function countedRead(view,etag) {
  const counts={accounts:0,batches:0,realpaths:0,stats:0};
  const restore=[];
  function count(target,key,name) {
    const original=target[key];
    const descriptor=Object.getOwnPropertyDescriptor(target,key);
    target[key]=function(...args){counts[name]++;return original.apply(this,args);};
    restore.push(()=>{if (descriptor) Object.defineProperty(target,key,descriptor);else delete target[key];});
  }
  try {
    const registry=view.registry;
    count(Object.getPrototypeOf(registry.list()[0]),'accounts','accounts');
    if (registry.resolveBySessions) count(registry,'resolveBySessions','batches');
    count(fs,'lstatSync','stats');
    count(fs.realpathSync,'native','realpaths');
    syncBuiltinESMExports();
    const response=await view.request({etag});
    return {counts,response};
  } finally {
    for (const reset of restore.reverse()) reset();
    syncBuiltinESMExports();
  }
}
