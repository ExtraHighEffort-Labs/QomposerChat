import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { run, scratch } from '../bench/harness.js';
import { continuityProbe, flags, blocks, seed, note, prompt, memoryMarker, taskMarker } from '../bench/continuity.js';
import { readMemory, updateMemory } from '../src/project-memory.js';
import { latestReport } from '../scripts/report.js';
import { project } from '../scripts/harness.js';

const scope=dir=>({home:join(dir,'home'),root:join(dir,'workspace')});
const read=['read',{file_path:'renewal.ts'}];
const files={'renewal.ts':'export const fee = 1987;\n'};
const memory={DSH_PRO_MEMORY:'on'};
const continuity={DSH_PRO_CONTINUITY:'on'};
const count=(r,marker)=>r.requests.map(q=>blocks(q,marker).length);
const hidden=(r,text)=>assert(!JSON.stringify(r.requests).includes(text));
const call=(dir,...args)=>{
  const {home,root}=scope(dir);
  return spawnSync(process.execPath,[join(project,'scripts/qomposerchat.js'),'memory',...args],
    {cwd:root,env:{...process.env,DSH_HOME:home},encoding:'utf8',windowsHide:true});
};
for(const client of ['SDK','ACP v2']){
  const acp=client==='SDK'?undefined:process.env.DSH_BENCH_ACP;
  const opts={skip:client!=='SDK'&&!acp,timeout:90000};
  test(client+' retains explicit project notes and the task across native compaction and process resume',opts,async()=>{
    const summary=await continuityProbe(acp);
    assert.equal(summary.requests,5);
  });
  test(client+' restores the same task on resume only, then respects new task and workspace boundaries',opts,async()=>{
    const dir=scratch();
    const first=await run({dir,acp,pro:true,features:flags,setupWorkspace:seed,files,prompt,
      followUps:['Actually, keep renewal notices separate.'],steps:[[],[read]]});
    assert.deepEqual(count(first,memoryMarker),[1,1,1]);
    assert.deepEqual(count(first,taskMarker),[0,0,0]);
    const resumed=await run({dir,acp,pro:true,resume:true,resumeId:first.sessionId,features:flags,
      prompt:'Continue. This is a quoting example:\n~~~text\nNew task: Not a reset\n~~~',
      followUps:['New task: Fix the checkout layout'],steps:[[read],[]]});
    assert.deepEqual(count(resumed,taskMarker),[1,1,0]);
    const [carry]=blocks(resumed.requests[0],taskMarker);
    assert.match(carry,/Preserve weekly invoices/);
    assert.match(carry,/keep renewal notices separate/);
    assert.deepEqual(count(resumed,memoryMarker),[1,1,1]);
    const fresh=await run({dir,acp,pro:true,features:flags,reuseWorkspace:true,sessionName:'separate',
      prompt:'Work on quotas.'});
    assert.deepEqual(count(fresh,memoryMarker),[1]);
    assert.deepEqual(count(fresh,taskMarker),[0]);
    hidden(fresh,'weekly invoices');
    const unrelated=await run({acp,pro:true,features:flags});
    hidden(unrelated,note);
    assert(!existsSync(join(unrelated.dir,'home','pro','memory')));
  });
  test(client+' omits forgotten notes from the next step without mutating saved history',opts,async()=>{
    const dir=scratch();
    const r=await run({dir,acp,pro:true,setupWorkspace:seed,features:memory,files,steps:[[read],[read]],
      beforeReply:async index=>{
        if(index===0){
          const [current]=await readMemory(scope(dir));
          await updateMemory(scope(dir),{action:'forget',id:current.id});
        }
      }});
    assert.deepEqual(count(r,memoryMarker),[1,0,0]);
    assert(!JSON.stringify(r.requests.slice(1)).includes(note));
    assert(!JSON.stringify(r.events).includes(note));
    assert.deepEqual(r.approvals,[]);
  });
}

test('SDK notices the first local note after repeated misses in a shared store, then a clear',async()=>{
  const dir=scratch(), other=join(dir,'other');
  mkdirSync(other);
  const r=await run({dir,pro:true,features:flags,files,steps:[[read],[read],[read]],
    setupWorkspace:({home})=>updateMemory({home,root:other},{action:'add',kind:'lesson',text:'Other project only.'}),
    beforeReply:async index=>{
      if(index===1) await seed(scope(dir));
      if(index===2) await updateMemory(scope(dir),{action:'clear'});
    }});
  assert.deepEqual(count(r,memoryMarker),[0,0,1,0]);
  assert(blocks(r.requests[2],memoryMarker)[0].includes(note));
  hidden(r,'Other project only.');
  assert.deepEqual(r.approvals,[]);
});

test('CLI-only management works independently of recall and refuses secret-like input',async()=>{
  const dir=scratch();
  await run({dir,pro:true,setupWorkspace:seed});
  const created=call(dir,'add','lesson','Check refunds on weekends.');
  assert.equal(created.status,0,created.stderr);
  assert(!created.stdout.includes('weekends'));
  const id=/\[([a-f0-9]{12})\]/.exec(created.stdout)[1];
  const listed=call(dir,'list');
  assert(listed.stdout.includes(note)&&listed.stdout.includes('weekends'));
  const denied=call(dir,'add','lesson','password=never-print-this');
  assert.equal(denied.status,1);
  assert(!JSON.stringify([denied.stdout,denied.stderr]).includes('never-print-this'));
  assert.equal(call(dir,'forget',id).status,0);
  assert(!call(dir,'list').stdout.includes('weekends'));
  assert.equal(call(dir,'clear').status,1);
  assert.equal(call(dir,'clear','--confirm').status,0);
  assert.deepEqual(await readMemory(scope(dir)),[]);
});

test('off and invalid switches remove recall from existing sessions, command notes never become tool calls',async()=>{
  const dir=scratch();
  const first=await run({dir,pro:true,prompt,features:flags,setupWorkspace:s=>updateMemory(s,{action:'add',kind:'command',text:'npm.cmd test --silent'})});
  assert.deepEqual(count(first,memoryMarker),[1]);
  for(const value of [undefined,'off','unknown']){
    const features=value===undefined?{}:{DSH_PRO_MEMORY:value,DSH_PRO_CONTINUITY:value};
    const r=await run({dir,pro:true,resume:true,features,prompt:'Continue.'});
    for(const marker of [memoryMarker,taskMarker,'npm.cmd test --silent'])hidden(r,marker);
    assert.equal(r.events.filter(e=>e.type==='tool/call').length,0);
    assert.deepEqual(r.requests[0].tools,first.requests[0].tools);
    assert.deepEqual(r.requests[0].system,first.requests[0].system);
  }
  const taskOnly=await run({dir,pro:true,resume:true,features:continuity,prompt:'Keep going.'});
  assert.deepEqual(count(taskOnly,taskMarker),[1]);
  hidden(taskOnly,memoryMarker);
});

test('restricted read tools never enable project recall and corrupt memory falls back to ordinary requests',async()=>{
  const dir=scratch();
  const path=join(dir,'restrict.mjs');
  writeFileSync(path,"export const name='scope'; export const inject=['tools']; export function apply(ctx){ctx.on('agent/created',({agent})=>{agent.ctx.tools.restrict({deny:['read']})})}");
  const patch=[{insert:[{id:'restrict-memory',name:path.replaceAll('\\','/')}]}];
  const r=await run({dir,pro:true,features:flags,patch,setupWorkspace:seed});
  hidden(r,note);
  assert.deepEqual(r.approvals,[]);
  const {readdirSync}=await import('node:fs');
  const privateDir=join(dir,'home','pro','memory');
  const file=readdirSync(privateDir).find(f=>f.endsWith('.json'));
  writeFileSync(join(privateDir,file),'{"text":"untrusted body"}');
  const corrupt=await run({dir,pro:true,features:memory,resume:true,trace:true});
  hidden(corrupt,'untrusted body');
  hidden(corrupt,note);
  const report=latestReport(scope(dir).home);
  assert.equal(report.recall.misses,1);
  assert(!readFileSync(report.file,'utf8').includes('untrusted body'));
});

test('native overflow retry recovers the task in the same turn, keeping the summary request clean',async()=>{
  const r=await run({pro:true,features:flags,trace:true,prompt,setupWorkspace:seed,
    files:{'renewal.ts':'export const data = '+'x'.repeat(1200)},
    patch:[{id:'compaction-basic',config:{auto:true,quoteTokens:0}}],
    steps:[[read],[],[],[read]],overflowAt:1});
  assert.deepEqual(count(r,memoryMarker),[1,1,0,1,1]);
  assert.deepEqual(count(r,taskMarker),[0,0,0,1,1]);
  assert.equal(r.events.filter(e=>e.type==='compaction/end' && !e.data.error && e.data.turn===1).length,1);
  assert(!JSON.stringify(r.requests[2]).includes(note));
  assert.deepEqual(blocks(r.requests[3],taskMarker),blocks(r.requests[4],taskMarker));
  assert.match(blocks(r.requests[3],taskMarker)[0],/Preserve weekly invoices/);
  assert.deepEqual(r.approvals,[]);
});

test('a late read guard or an approval requirement withdraws project notes without asking',async()=>{
  const dir=scratch(),path=join(dir,'policy.mjs');
  writeFileSync(path,[
    "export const name='memory-policy'; export const inject=['tools'];",
    "export function apply(ctx){let stage=0;",
    "const privateRead=e=>e.name==='read' && e.arguments.file_path.endsWith('.json');",
    "ctx.tools.guard(e=>stage===1 && privateRead(e)?'denied':undefined);",
    "ctx.on('tools/pre-execute',async(e,next)=>stage===2 && privateRead(e)?{kind:'ask'}:next());",
    "ctx.on('tools/result',e=>{if(e.name==='read')stage++});}",
  ].join('\n'));
  const patch=[{insert:[{id:'memory-policy',name:path.replaceAll('\\','/')}]}];
  const r=await run({dir,pro:true,features:memory,files,steps:[[read],[read],[read]],setupWorkspace:seed,patch});
  assert.deepEqual(count(r,memoryMarker),[1,0,0,1]);
  assert.deepEqual(r.approvals,[]);
  assert.equal(r.events.filter(e=>e.type==='tool/call').length,3);
});
