// Exercise actual native permission dispatch on repeated, explicit lookups.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { run } from './harness.js';
import { latestReport } from '../scripts/report.js';

const files = Object.fromEntries(Array.from({length:512},(_,i)=>[
  'fixture'+i+'.ts','export const tariffItem'+i+' = '+i+';'
]));
const steps = Array.from({length:9},(_,i)=>[['explore_codebase',{query:'tariffItem'+i}]]);
for(const acp of [undefined,...(process.env.DSH_BENCH_ACP?[process.env.DSH_BENCH_ACP]:[])]) {
  for(const cache of ['off','on']) {
    const r=await run({pro:true,mode:'tools',acp,files,steps,trace:true,
      features:{DSH_PRO_POLICY_CACHE:cache}});
    const results=r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
    assert.equal(results.length,steps.length);
    results.forEach((b,i)=>assert(!b.is_error && b.content[0].text.includes('fixture'+i+'.ts:1')));
    const report=latestReport(join(r.dir,'home'));
    const lookups=readFileSync(report.file,'utf8').trim().split('\n').map(line=>JSON.parse(line))
      .filter(e=>e.event==='lookup');
    const warm=lookups.slice(1).map(e=>e.ms).sort((a,b)=>a-b);
    const hits=lookups.reduce((n,e)=>n+e.stats.permissionHits,0);
    assert.equal(lookups.length,steps.length);
    if(cache==='on') assert(hits>0);
    console.log(JSON.stringify({client:acp?'ACP v2':'SDK',cache,files:512,hits,
      coldMs:lookups[0].ms,warmMedianMs:(warm[3]+warm[4])/2,warmMaxMs:warm.at(-1)}));
  }
}
