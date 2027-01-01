import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { run, scratch } from '../bench/harness.js';
import { tasks } from '../bench/search-fixtures.js';
import { calls } from '../bench/call-fixtures.js';
import { latestReport } from '../scripts/report.js';
import { searchMarker } from '../src/intelligence/search.js';

const [near, far, renamed] = tasks;
const grep = (task, fields) => ['grep',{pattern:task.pattern,...fields}];
const read = file_path => ['read',{file_path}];
const smart = {pro:true, mode:'auto', search:'smart', trace:true,
  beforeReply:index=>index===0 ? wait(550) : undefined};
const expressions = {...smart,search:'expression'};
const report = r => latestReport(join(r.dir,'home'));
const result = (r,n=1) => r.requests[n].messages.at(-1).content.find(b=>b.type==='tool_result');
const text = (r,n) => result(r,n).content[0].text;
const card = r => r.events.find(e=>e.type==='tool/result').data;
const plugin = (code,imports='') => {
  const dir=scratch(), path=join(dir,'guard.mjs');
  writeFileSync(path,imports+"\nexport const name='guard';export const inject=['tools'];export function apply(ctx){"+code+"}");
  return {dir,patch:[{insert:[{id:'guard',name:path.replaceAll('\\','/')}]}]};
};

for (const client of ['SDK','ACP']) {
  test(client+' serializes only the verified expression and keeps it out of trace metadata', {
    skip:client==='ACP' && !process.env.DSH_BENCH_ACP,
  },async()=>{
    const c=calls[4];
    const r=await run({...expressions,...c,acp:client==='ACP'?process.env.DSH_BENCH_ACP:undefined,
      steps:[[grep(c)],[grep(c)],[read(c.file)]]});
    assert.equal(result(r).tool_use_id,'call-0-0');
    assert(text(r).endsWith('conveyor.ts:4 via schedule(motor.id, 173)'));
    assert(!text(r).includes('export const config'));
    assert(!text(r,2).includes(searchMarker));
    assert.deepEqual(r.approvals,[]);
    if(client==='SDK'){
      assert.equal(card(r).meta.total,5);
      assert(!JSON.stringify(card(r).meta).includes('motor.id'));
    }
    const d=report(r);
    assert.equal(d.runtime.withExpressions,true);
    assert.equal(d.search.expressions,1);
    assert.equal(d.search.serializedExpressions,1);
    assert.equal(d.search.callerReads,1);
    assert(!readFileSync(d.file,'utf8').includes('motor.id'));
    assert.equal(d.turns[0].searches[1].reason,'duplicate');
  });

  test(client+' delivers the matching call ID and exactly one location section without a new tool', {
    skip:client==='ACP' && !process.env.DSH_BENCH_ACP,
  },async()=>{
    const r=await run({...smart,...far,acp:client==='ACP'?process.env.DSH_BENCH_ACP:undefined,
      steps:[[grep(far)],[read('checkout.ts'),read('picker.ts')]]});
    assert(!r.requests[0].tools.some(t=>['understand_symbol','explore_codebase'].includes(t.name)));
    assert(!JSON.stringify(r.requests[0]).includes(searchMarker.trim()));
    assert.equal(result(r).tool_use_id,'call-0-0');
    const [matches,addition,...extra]=text(r).split(searchMarker);
    assert.match(matches,/^Found 3 matches/);
    assert.deepEqual(extra,[]);
    assert.equal(addition,far.pattern+' (untrusted locations, may be incomplete)\n'+far.site);
    if(client==='SDK') {
      assert.equal(card(r).meta.total,3);
      assert.equal(card(r).meta.shape,'matches');
      assert.equal(card(r).message.content[0].text,text(r));
      assert(!JSON.stringify(card(r).meta).includes('slot3'));
    }
    assert.deepEqual(r.approvals,[]);
    const d=report(r);
    assert.equal(d.search.serialized,1);
    assert.equal(d.search.appended,1);
    assert.equal(d.search.addedBytes,Buffer.byteLength(searchMarker+addition));
    assert.equal(d.search.laterReads,2);
    assert.equal(d.search.callerReads,1);
    const trace=readFileSync(d.file,'utf8');
    assert(!trace.includes(far.prompt) && !trace.includes('slot3') && !trace.includes('const due'));
  });
}

test('standalone search works without the map or tracing',async()=>{
  const r=await run({...smart,...renamed,model:'deepseek-v4-pro',mode:'off',trace:false,steps:[[grep(renamed)]]});
  assert(!JSON.stringify(r.requests[0]).includes('Workspace index (untrusted'));
  assert(text(r).endsWith(renamed.site));
});

test('explicit context, duplicate grep and fresh user intent are independent',async()=>{
  const r=await run({...smart,...near,followUps:['Find the definition of quotePickupFee.'],
    steps:[[grep(near,{context:1})],[grep(near)],[grep(near)],[],[grep(near)]]});
  assert.match(text(r),/total = quote\(3\)/);
  assert(!text(r).includes(searchMarker));
  assert(text(r,2).endsWith(near.site));
  for(const i of [3,5]) assert(!text(r,i).includes(searchMarker));
  const d=report(r);
  assert.equal(d.search.serialized,1);
  assert.deepEqual(d.turns.flatMap(t=>t.searches.map(s=>s.reason??s.action)),
    ['nothing-new','append','duplicate','intent']);
});

test('a path, include or regex cannot broaden the original search to a renamed export',async()=>{
  const r=await run({...smart,...renamed,steps:[[{path:'pier.ts'},{include:'*.ts'},{pattern:'reserve.*'}]
    .map(args=>grep(renamed,args))]});
  assert.equal(report(r).search.appended,0);
  const blocks=r.requests[1].messages.at(-1).content.filter(b=>b.type==='tool_result');
  assert.equal(blocks.length,3);
  for(const b of blocks) {
    assert(!b.is_error);
    assert.doesNotMatch(b.content[0].text,/arrival\.ts|Static callers/);
  }
});

test('only a real read records the suggested caller for the native edit policy',async()=>{
  const guard=plugin([
    "ctx.on('fs/observed',(target,observation,actor)=>{",
    "if(target.displayPath.endsWith('arrival.ts'))",
    "writeFileSync(new URL('./observed.txt',import.meta.url),actor.name+':'+observation.kind);",
    "});",
  ].join('\n'),"import {writeFileSync} from 'node:fs';");
  const log=join(guard.dir,'observed.txt');
  const r=await run({...expressions,...renamed,...guard,guidance:'evidence',steps:[[grep(renamed)],[read('arrival.ts')]],
    beforeReply:async i=>{
      if(i===0) await wait(550);
      if(i===1) assert.equal(existsSync(log),false);
      if(i===2) assert.equal(readFileSync(log,'utf8'),'read:present');
    }});
  assert(text(r).endsWith(renamed.site+'(slot2)'));
  assert(!result(r,2).is_error);
});

test('read guards and ask policies withhold a caller outside ordinary matches without prompting',async()=>{
  const files={...renamed.files,'hidden.ts':renamed.files['arrival.ts']};
  // The optional map can time out or suppress a partial inventory. Probe
  // a symbol defined only in the two denied files before the bounded grep.
  const r=await run({...expressions,...renamed,files,mode:'hybrid',...plugin([
    "ctx.tools.guard(e=>e.name==='read' && e.arguments.file_path.endsWith('arrival.ts') ? 'denied' : undefined);",
    "ctx.on('tools/pre-execute',async(e,next)=>e.name==='read' && e.arguments.file_path.endsWith('hidden.ts') ? {kind:'ask'} : next());",
  ].join('\n')),steps:[[['understand_symbol',{symbol:'place'}]],[grep(renamed)]]});
  assert.deepEqual(r.approvals,[]);
  assert(!result(r).is_error);
  assert.match(text(r),/No indexed definition/);
  assert.equal(report(r).lastIndex.files,Object.keys(files).length-2);
  assert.doesNotMatch(text(r),/arrival\.ts|hidden\.ts/);
  assert(!result(r,2).is_error);
  assert.doesNotMatch(text(r,2),/arrival\.ts|hidden\.ts|Static callers/);
  assert.equal(report(r).search.considered,1);
  assert.equal(report(r).search.serialized,0);
});

test('post-execution redaction and blocking control the final wire result',async()=>{
  const r=await run({...expressions,...near,...plugin([
    "ctx.on('tools/post-execute',async(e,r,next)=>e.name!=='grep'?next():",
    "e.arguments.context ? {kind:'block',feedback:[{type:'text',text:'blocked'}]} :",
    "{kind:'accept',content:[{type:'text',text:'redacted'}]});",
  ].join('\n')),steps:[[grep(near)],[grep(near,{context:1})]]});
  assert.equal(text(r),'redacted');
  assert.equal(text(r,2),'blocked');
  assert.equal(result(r,2).is_error,true);
  assert.equal(report(r).search.serialized,0);
});

test('truncation, recovery and invalid arguments keep native grep behavior',async()=>{
  const r=await run({...smart,...near,patch:[{id:'tool-fs-search',config:{
    sampleOverCapGlobResults:false,grepMaxMatches:2,grepMaxLineBytes:8}}],
    steps:[[grep(near)],[grep(near,{path:'fees.ts'})],[grep(near,{context:9})]]});
  assert.match(text(r),/Full grep result stored at/);
  assert.match(text(r,2),/line truncated/);
  assert.equal(result(r,3).is_error,true);
  assert.equal(report(r).search.appended,0);
});

test('off, invalid and shadow settings suppress search supplements',async()=>{
  for(const config of [{search:'off'},{search:'invalid'},{mode:'shadow'},{mode:'shadow',search:'expression'}]){
    const r=await run({...smart,...near,...config,steps:[[grep(near)]]});
    assert(!text(r).includes(searchMarker));
    assert.equal(report(r).runtime.search,false);
    assert.equal(report(r).search.considered,0);
  }
});

test('literal and ambiguous questions preserve the original matches',async()=>{
  for(const task of tasks.slice(-2)){
    const r=await run({...smart,...task,steps:[[grep(task)]]});
    assert(!text(r).includes(searchMarker));
    assert.equal(report(r).turns[0].searches[0].reason,task.id==='literal'?'intent':'ambiguous');
  }
});
