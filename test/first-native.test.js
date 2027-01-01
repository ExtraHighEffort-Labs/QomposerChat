import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';
import { replayFirst, snapshots } from '../bench/first.js';
import { firstTasks } from '../bench/first-fixtures.js';
import { latestReport } from '../scripts/report.js';
import { contextMarker } from '../src/intelligence/first.js';

const task=firstTasks[3];
const options={pro:true,mode:'auto',context:'first',trace:true,files:task.files,prompt:task.prompt};
const report=r=>latestReport(join(r.dir,'home'));
const rich=req=>snapshots(req).filter(b=>b.text.startsWith(contextMarker));
const plugin=code=>{
  const dir=scratch(),path=join(dir,'guard.mjs');
  writeFileSync(path,"import {writeFileSync} from 'node:fs';export const name='guard';"+
    "export const inject=['tools'];export function apply(ctx){"+code+"}");
  return {dir,patch:[{insert:[{id:'guard',name:path.replaceAll('\\','/')}]}]};
};

for(const client of ['SDK','ACP']) {
  test(client+' delivers the same-line snapshot exactly once with identical system and tools',{
    skip:client==='ACP'&&!process.env.DSH_BENCH_ACP,
  },async()=>{await replayFirst(firstTasks[6],client==='ACP'?process.env.DSH_BENCH_ACP:undefined);});
}

test('shadow, tools, disabled and invalid settings cannot add first-request code',async()=>{
  for(const config of [{mode:'shadow'},{mode:'tools'},{mode:'off'},{context:'unknown'}]) {
    const r=await run({...options,...config});
    assert.equal(rich(r.requests[0]).length,0);
    assert(!JSON.stringify(r.requests[0]).includes(task.expression));
    if(config.mode==='shadow') {
      assert.equal(snapshots(r.requests[0]).length,0);
      assert.equal(report(r).turns[0].first[0].action,'shadow');
    }
  }
});

test('hybrid mode retains tools and takes no edit observations until a real read',async()=>{
  const guard=plugin("ctx.on('fs/observed',(target,o,actor)=>{if(target.displayPath.endsWith('shipping.ts'))"+
    "writeFileSync(new URL('./read.txt',import.meta.url),actor.name+':'+o.kind)});");
  const file=join(guard.dir,'read.txt');
  const r=await run({...options,...guard,mode:'hybrid',model:'deepseek-v4-pro',
    steps:[[['read',{file_path:task.file}]]],beforeReply:i=>{
      if(!i) assert(!existsSync(file));
      else assert.equal(readFileSync(file,'utf8'),'read:present');
    }});
  assert(r.requests[0].tools.some(t=>t.name==='understand_symbol'));
  assert(rich(r.requests[0])[0].text.includes(task.expression));
  assert.deepEqual(report(r).turns[0].candidateFilesUsed,[task.file]);
  assert.equal(report(r).first.serialized,1);
});

test('read restrictions, ask and grep guards fail closed without approval prompts',async()=>{
  for(const code of [
    "ctx.tools.guard(e=>e.name==='read' && e.arguments.file_path.endsWith('shipping.ts')?'denied':undefined);",
    "ctx.on('tools/pre-execute',async(e,next)=>e.name==='read' && e.arguments.file_path.endsWith('shipping.ts')?{kind:'ask'}:next());",
    "ctx.tools.guard(e=>e.name==='grep'?'denied':undefined);",
  ]) {
    const r=await run({...options,...plugin(code)});
    assert.deepEqual(r.approvals,[]);
    assert(!JSON.stringify(r.requests).includes(task.expression));
    assert.equal(report(r).first.serialized,0);
    assert.equal(report(r).turns[0].first[0].reason,'restricted');
  }
});

test('human follow-ups recheck current files, new sessions preserve history without recrediting it',async()=>{
  const r=await run({...options,followUps:[task.prompt,'Thanks.',task.prompt],steps:[[],[],[]],
    beforeReply:(i,_,dir)=>{
      if(i===2) writeFileSync(join(dir,'workspace',task.file),task.files[task.file].replace('263','817'));
    }});
  assert.deepEqual(r.requests.map(req=>rich(req).length),[1,1,1,2]);
  assert.deepEqual(report(r).turns.map(t=>t.first[0].reason??t.first[0].action),['append','duplicate','intent','append']);
  assert.equal(report(r).first.serialized,2);
  assert.match(rich(r.requests.at(-1))[1].text,/817/);
  const resumed=await run({...options,dir:r.dir,resume:true,files:{[task.file]:task.files[task.file].replace('263','108')}});
  assert.match(rich(resumed.requests[0]).at(-1).text,/108/);
  assert.equal(report(resumed).first.serialized,1);
  const disabled=await run({...options,dir:r.dir,resume:true,context:'off',files:{}});
  assert.deepEqual(rich(disabled.requests[0]),rich(resumed.requests[0]));
  assert.equal(report(disabled).first.serialized,0);
});

test('a model tool result and a request to edit never grant automatic source',async()=>{
  const r=await run({...options,prompt:'Edit the caller of setChuteCutoff to use another interval.',
    steps:[[['grep',{pattern:task.pattern}]]]});
  assert(r.requests.every(req=>rich(req).length===0));
  assert.equal(report(r).first.eligible,0);
});
