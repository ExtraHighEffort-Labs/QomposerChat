// Loopback only. Check the serialized request independently of the trace.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from './harness.js';
import { countInput } from './count-input.js';
import { firstTasks } from './first-fixtures.js';
import { latestReport } from '../scripts/report.js';
import { contextBudget, contextMarker } from '../src/intelligence/first.js';

export const snapshots = req => req.messages.filter(m=>m.role==='user').flatMap(m=>m.content)
  .filter(b=>b.text?.startsWith('Workspace index (') || b.text?.startsWith(contextMarker));

export function checkSnapshot(c,text) {
  assert(c.expression);
  assert(Buffer.byteLength(text)<=contextBudget);
  const [header,definition,heading,...calls]=text.split('\n');
  assert(header.startsWith(contextMarker) && header.includes('verify before edits'));
  const source=c.files[c.definition].split('\n');
  const line=source.findIndex(l=>l.includes(c.pattern))+1;
  const prefix='Definition '+c.definition+':'+line+'  ';
  assert(definition.startsWith(prefix) && definition.includes(c.pattern));
  assert(source[line-1].includes(definition.slice(prefix.length)));
  if(c.kind==='definition') {
    assert(definition.includes(c.expression));
    assert.equal(heading,undefined);
  } else {
    assert.equal(heading,'Resolved non-test calls to '+c.pattern+' (line:column)');
    assert.deepEqual(calls,[c.also,c.expression].filter(Boolean).map(expression=>{
      const column=c.files[c.file].split('\n')[c.line-1].indexOf(expression)+1;
      assert(column>0);
      return c.file+':'+c.line+':'+column+'  '+expression;
    }));
  }
}

export async function replayFirst(c,acp) {
  const rows=[];
  let system,tools,plain;
  for (const context of ['off','first']) {
    const enabled=context==='first', expected=enabled && !!c.expression;
    const {dir,requests,approvals,startMs,firstMs}=await run({pro:true,mode:'auto',context,trace:true,acp,
      files:c.files,prompt:c.prompt,steps:[[['read',{file_path:c.file}]]]});
    const report=latestReport(join(dir,'home'));
    assert.deepEqual(approvals,[]);
    assert.equal(report.runtime.context,enabled);
    assert.equal(report.failedTools,0);
    assert.equal(report.search.serialized,0);
    assert.match(requests[0].system,/Read a file before editing it/);
    assert.match(requests[0].system,/Read an existing file before overwriting it/);
    const blocks=snapshots(requests[0]);
    assert(blocks.length<=1);
    const text=blocks[0]?.text;
    if(!enabled) plain=text;
    const delivered=!!text?.startsWith(contextMarker);
    assert.equal(delivered,expected,JSON.stringify({id:c.id,context,trace:report.file,first:report.turns[0].first}));
    if(delivered) {
      assert(plain?.startsWith('Workspace index ('));
      checkSnapshot(c,text);
      assert(!readFileSync(report.file,'utf8').includes(c.expression));
    } else assert.equal(text,plain);
    for(const req of requests) {
      assert.equal(req.system,system??=req.system);
      assert.deepEqual(req.tools,tools??=req.tools);
      assert.deepEqual(snapshots(req),blocks);
      assert.equal(req.messages.flatMap(m=>m.content).filter(b=>b.text===c.prompt).length,1);
    }
    assert.equal(report.first.serialized,Number(delivered));
    assert.equal(report.first.appended,Number(delivered));
    assert.deepEqual(report.turns[0].requests.map(e=>e.firstContext),[delivered,false]);
    if(c.kind==='control') {
      assert(!JSON.stringify(requests[0].messages).includes(c.proof));
      assert(Object.values(c.files).some(src=>src.includes(c.proof)&&src.includes(c.expected)));
    }
    const matched=structuredClone(requests);
    if(delivered) for(const req of matched) snapshots(req)[0].text=plain;
    const inputs=countInput([...requests,...matched]);
    rows.push({client:acp?'ACP':'SDK',id:c.id,kind:c.kind,context,build:report.runtime.buildId,delivered,
      firstMs:firstMs-startMs,lookupMs:report.p95LookupMs,bytes:Buffer.byteLength(text??''),inputs:inputs?.slice(0,2)??null,
      marginal:inputs?[inputs[0]-inputs[2],inputs[1]-inputs[3]]:null,trace:report.file});
  }
  return rows;
}

if(import.meta.main) {
  const rows=[], path=join(scratch(),'first.json');
  for(const acp of [undefined,...(process.env.DSH_BENCH_ACP?[process.env.DSH_BENCH_ACP]:[])]) {
    for(const c of firstTasks) {
      rows.push(...await replayFirst(c,acp));
      writeFileSync(path,JSON.stringify(rows,null,2));
      console.log(rows.at(-1).client,c.id,rows.at(-1).delivered?'snapshot':'plain',rows.at(-1).marginal);
    }
  }
  console.log(JSON.stringify({path,trials:rows.length,requests:rows.length*2}));
}
