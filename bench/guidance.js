// Compare actual requests to a loopback endpoint. No live provider code.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { run, scratch } from './harness.js';
import { countInput } from './count-input.js';
import { trials, siteFor } from './guidance-fixtures.js';
import { latestReport } from '../scripts/report.js';
import { evidenceGuidance, searchMarker } from '../src/intelligence/search.js';

export async function replay(c, acp) {
  const options={ pro:true, mode:'auto', search:'expression', trace:true, acp, files:c.files, prompt:c.prompt,
    steps:[[['grep',{pattern:c.pattern}]]], beforeReply:i=>i===0?wait(550):undefined };
  const rows=[];
  let original, tools, matches;
  for(const guidance of ['off','evidence']) {
    const guided=guidance==='evidence';
    const r=await run({...options,guidance});
    assert.deepEqual(r.approvals,[]);
    const report=latestReport(join(r.dir,'home'));
    assert.equal(report.failedTools,0);
    assert.equal(report.runtime.guidance,guided);
    assert(!readFileSync(report.file,'utf8').includes(evidenceGuidance));
    const [first,next]=r.requests;
    original ??= first.system;
    for(const req of r.requests) {
      assert.equal(req.system.split(evidenceGuidance).length,1+Number(guided));
      assert.equal(req.system.replace(evidenceGuidance+'\n\n',''),original);
      assert.deepEqual(req.tools,tools??=req.tools);
      assert(!JSON.stringify(req.messages).includes(evidenceGuidance));
    }
    assert.match(original,/Read a file before editing it/);
    assert.match(original,/Read an existing file before overwriting it/);
    const result=next.messages.at(-1).content.find(b=>b.type==='tool_result');
    assert.equal(result.tool_use_id,'call-0-0');
    const [plain,section,...rest]=result.content[0].text.split(searchMarker);
    assert.deepEqual(rest,[]);
    // Ripgrep can emit per-file blocks in a different order across processes.
    const chunks=plain.split('\n\n').sort();
    assert.deepEqual(chunks,matches??=chunks);
    const site=siteFor(c);
    assert.equal(section,site && c.pattern+' (untrusted locations, may be incomplete)\n'+site,c.id);
    assert.equal(report.search.serialized,Number(!!site));
    assert.equal(report.search.serializedExpressions,Number(!!c.expression));
    if(c.kind==='control') {
      assert(!result.content[0].text.includes(c.expected));
      assert(!first.messages.flatMap(m=>m.content).some(b=>b.text?.includes(c.proof)));
      assert(Object.values(c.files).some(text=>text.includes(c.proof)&&text.includes(c.expected)));
    }
    // Isolate the exact tokenizer delta from random path and timestamp differences.
    const inputs=countInput(guided ? [...r.requests,...r.requests.map(req=>({...req,system:original}))] : r.requests);
    rows.push({id:c.id,kind:c.kind,guidance,build:report.runtime.buildId,site,inputs:inputs?.slice(0,2)??null,
      marginalTokens:guided&&inputs?[inputs[0]-inputs[2],inputs[1]-inputs[3]]:null,trace:report.file});
  }
  return rows;
}

if(import.meta.main) {
  const rows=[], acp=process.env.DSH_BENCH_ACP;
  for(const c of trials) rows.push(...await replay(c,acp));
  const path=join(scratch(),'guidance.json');
  const result={client:acp?'ACP v2':'SDK',rows};
  writeFileSync(path,JSON.stringify(result,null,2));
  console.log(JSON.stringify({path,...result},null,2));
}
