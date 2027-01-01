// Scripted requests prove delivery and measure the cost of one possible strategy.
// Voluntary tool choice and real model latency require a separate live comparison.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base, run, scratch } from './harness.js';
import { scenarios, files } from './scenarios.js';
import { corpus } from './corpus.js';
import { latestReport } from '../scripts/report.js';

const [,prompt,answer] = scenarios.find(([task])=>task==='alias');
const acp = process.env.DSH_BENCH_ACP;
const counter = join(base,'build','debug','count-dsh-input'+(process.platform==='win32'?'.exe':''));
const tokenCounts = requests => {
  if (!existsSync(counter)) return null;
  const input = requests.map(r=>JSON.stringify(r)).join('\n')+'\n';
  const result = spawnSync(counter,[base],{input,encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  const counts = result.stdout.trim().split(/\s+/).map(Number);
  assert.equal(counts.length,requests.length);
  assert(counts.every(n=>Number.isSafeInteger(n) && n>0));
  return counts;
};
const rows = [];
for (const mode of ['off','tools','auto','hybrid']) {
  const onDemand = ['tools','hybrid'].includes(mode);
  const steps = onDemand ? [[['understand_symbol',{symbol:'settleDeliveryFee',include:['callers']}]]]
    : [[['grep',{pattern:'settleDeliveryFee'}]],[['grep',{pattern:'from "./portal"',context:1}]]];
  const r = await run({pro:true,mode,acp,files,prompt,steps});
  const [first] = r.requests;
  const blocks = r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
  const map = first.messages.flatMap(m=>m.content).some(b=>b.text?.startsWith('Workspace index (untrusted'));
  assert.equal(map,['auto','hybrid'].includes(mode));
  assert.equal(blocks.length,steps.length);
  assert.equal(r.approvals.length,0);
  assert(blocks.every(b=>!b.is_error));
  const evidence = blocks.at(-1).content[0].text;
  assert(evidence.includes(answer));
  assert(evidence.includes(onDemand ? 'callers — outbox.ts:2' : 'charge(7, 53)'));
  const tokens = tokenCounts(r.requests);
  rows.push({mode,map,tools:first.tools.length,calls:blocks.length,requests:r.requests.length,
    firstInput:tokens?.[0]??null,totalInput:tokens?.reduce((a,b)=>a+b,0)??null});
}

let native;
if (!acp) {
  // The cold automatic request has a 150 ms deadline. A follow-up symbol call
  // lets the index finish before asking the same five questions twice.
  const fixture = corpus(true);
  const prompts = fixture.cases.map(c=>c.prompt);
  const followUps = [...prompts,...prompts,prompts.at(-1)];
  const r = await run({pro:true,mode:'hybrid',trace:true,files:fixture.files,prompt:prompts[0],followUps,
    steps:[[['understand_symbol',{symbol:fixture.cases[0].name}]],...followUps.map(()=>[])]});
  const d = latestReport(join(r.dir,'home'));
  const turns = d.turns.map(t=>({decision:t.decisions[0].reason??t.decisions[0].action,ms:t.lookups[0].ms}));
  const warm = turns.slice(1).map(t=>t.ms).sort((a,b)=>a-b);
  assert.equal(turns.length,followUps.length+1);
  assert.equal(d.lastIndex.files,Object.keys(fixture.files).length);
  assert.equal(d.tools.understand_symbol,1);
  assert.equal(d.failedTools,0);
  // Verify the actual new blocks. The queued tool continuation never injects evidence.
  const current = r.requests.map(req=>req.messages.at(-1).content.filter(b=>b.text?.startsWith('Workspace index (untrusted')));
  assert.equal(current[1].length,0);
  for (const [i,t] of turns.entries()) {
    const sent = current[i===0?0:i+1];
    assert.equal(sent.length,Number(t.decision==='append'));
    if (sent.length) {
      const c = fixture.cases[i===0?0:Math.min(i-1,9)%prompts.length];
      assert(sent[0].text.includes(c.file+':1 '+c.name));
    }
  }
  native = {build:d.runtime.buildId,files:d.lastIndex.files,symbols:d.lastIndex.symbols,
    cold:turns[0],warmP95Ms:warm[Math.ceil(.95*warm.length)-1],warmTimeouts:turns.slice(1).filter(t=>t.decision==='timeout').length,
    maps:d.mapsInRequests,turns,report:d.file};
}
const path = join(scratch(),'navigation.json');
const result = {client:acp?'ACP v2':'SDK',rows,native};
writeFileSync(path,JSON.stringify(result,null,2));
console.log(JSON.stringify({path,...result},null,2));
