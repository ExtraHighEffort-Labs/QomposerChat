// The model endpoint is loopback only. Compare actual tool responses and
// isolate the marginal input cost by changing just one suffix in a copy.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { run, scratch } from './harness.js';
import { countInput } from './count-input.js';
import { calls } from './call-fixtures.js';
import { latestReport } from '../scripts/report.js';
import { searchMarker } from '../src/intelligence/search.js';

const acp=process.env.DSH_BENCH_ACP;
const toolResult=req=>req.messages.at(-1).content.find(b=>b.type==='tool_result');
const rows=[];
const delayMs=550;
for(const c of calls){
  let baseline, tools;
  const site=c.file+':'+c.line+' via ';
  for(const search of ['smart','expression']){
    const withCode=search==='expression';
    const r=await run({pro:true, mode:'auto', search, trace:true, acp, files:c.files, prompt:c.prompt,
      steps:[[['grep',{pattern:c.pattern}]],[['read',{file_path:c.file}]]],
      beforeReply:i=>i===0?wait(delayMs):undefined});
    const [first,next,afterRead]=r.requests;
    const report=latestReport(join(r.dir,'home'));
    const result=toolResult(next);
    assert.deepEqual(first.tools,tools??=first.tools);
    assert.deepEqual(r.approvals,[]);
    assert.equal(report.failedTools,0);
    assert.equal(result.tool_use_id,'call-0-0');
    assert.equal(report.search.serialized,1);
    assert.equal(report.search.serializedExpressions,Number(withCode));
    assert.equal(report.search.callerReads,1);
    const [plain,section,...rest]=result.content[0].text.split(searchMarker);
    assert.deepEqual(rest,[]);
    assert.equal(section,c.pattern+' (untrusted locations, may be incomplete)\n'+site+(withCode?c.expression:c.alias));
    assert(!plain.includes(c.expression));
    assert(toolResult(afterRead).content[0].text.includes(c.expression));
    // File ordering can differ between ripgrep processes.
    const chunks=plain.split('\n\n').sort();
    assert.deepEqual(chunks,baseline??=chunks);
    const requests=[first,next,afterRead];
    if(withCode) {
      const locationOnly=structuredClone(next);
      const content=toolResult(locationOnly).content[0];
      content.text=content.text.slice(0,-c.expression.length)+c.alias;
      requests.push(locationOnly);
    }
    const inputs=countInput(requests);
    rows.push({id:c.id,kind:c.kind,search,build:report.runtime.buildId,map:report.mapsInRequests===1,
      bytes:report.search.addedBytes,waitMs:report.search.p95Ms,inputs:inputs?.slice(0,3)??null,
      marginalTokens:withCode&&inputs?inputs[1]-inputs[3]:null,trace:report.file});
  }
}
const path=join(scratch(),'expressions.json');
const result={client:acp?'ACP v2':'SDK',delayMs,rows};
writeFileSync(path,JSON.stringify(result,null,2));
console.log(JSON.stringify({path,...result},null,2));
