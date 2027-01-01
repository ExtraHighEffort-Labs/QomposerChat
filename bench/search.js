// Compare the actual next Messages request for the same native grep.
// The local endpoint scripts the tool calls. It cannot measure model behavior.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { run, scratch } from './harness.js';
import { countInput as count } from './count-input.js';
import { files, scenarios } from './scenarios.js';
import { tasks } from './search-fixtures.js';
import { corpus } from './corpus.js';
import { latestReport } from '../scripts/report.js';
import { searchMarker } from '../src/intelligence/search.js';

const acp=process.env.DSH_BENCH_ACP;

const replay={id:'original',files,pattern:'settleDeliveryFee',prompt:scenarios.find(s=>s[0]==='alias')[1],
  site:'outbox.ts:2 via charge'};
const config={pro:true,mode:'auto',trace:true,acp};
const wire=r=>r.messages.at(-1).content.find(b=>b.type==='tool_result');
const report=r=>latestReport(join(r.dir,'home'));
const grep=(task,context)=>[['grep',{pattern:task.pattern,context}]];
const rows=[];
const delayMs=550;
for(const task of [replay,tasks[1],tasks[2]]) {
  let baseline,tools;
  for(const variant of ['plain','context','smart']){
    const r=await run({...config,...task,search:variant==='smart'?'smart':'off',
      steps:[grep(task,variant==='context'?1:undefined)],beforeReply:i=>i===0?wait(delayMs):undefined});
    const [first,next]=r.requests;
    assert.equal(r.approvals.length,0);
    assert.deepEqual(first.tools,tools??=first.tools);
    const map=first.messages.flatMap(m=>m.content).some(b=>b.text?.startsWith('Workspace index (untrusted'));
    const block=wire(next);
    assert(!block.is_error);
    const text=block.content[0].text;
    const parts=text.split(searchMarker);
    const d=report(r);
    // The map and the search have separate deadlines. Record an absent
    // map so it cannot be mistaken for savings from different grep content.
    assert.equal(d.mapsInRequests,Number(map));
    if(!map) assert.equal(d.turns[0].decisions[0].reason,'timeout');
    assert.equal(parts.length,variant==='smart'?2:1);
    assert.equal(d.search.serialized,parts.length-1);
    // ripgrep can enumerate whole files in different orders between invocations.
    const chunks=parts[0].split('\n\n').sort();
    if(variant==='plain') baseline=chunks;
    if(variant==='smart'){
      assert.deepEqual(chunks,baseline);
      assert(text.endsWith(task.site));
    }
    const hasCall=text.includes(task.site)||text.includes('charge(7, 53)')||/\b(net|dock)\(slot\d+\)/.test(text);
    assert.equal(hasCall,variant==='smart'||(task===replay&&variant==='context'));
    rows.push({task:task.id,variant,map,hasCall,bytes:Buffer.byteLength(text),input:count(r.requests),
      addedBytes:d.search.addedBytes,searchMs:d.search.p95Ms,report:d.file});
  }
}

let large;
if(!acp) {
  // First search without artificial think time. Wait once for background work,
  // then measure ten new turns without spacing or automatic retries.
  const task=tasks[1], turns=11, pauseMs=1800;
  const r=await run({...config,...task,files:{...corpus(true).files,...task.files},search:'smart',
    steps:Array.from({length:turns},()=>[grep(task),[]]).flat().slice(0,-1),
    followUps:Array(turns-1).fill(task.prompt),beforeReply:i=>i===2?wait(pauseMs):undefined});
  const d=report(r);
  assert.equal(d.turns.length,turns);
  assert.equal(r.approvals.length,0);
  const samples=d.turns.map((turn,i)=>{
    assert.equal(turn.searches.length,1);
    const event=turn.searches[0];
    const text=wire(r.requests[i*2+1]).content[0].text;
    assert.match(text,/^Found 3 matches/);
    assert.equal(text.includes(searchMarker),event.action==='append');
    if(event.action==='append') assert(text.endsWith(task.site));
    return {ms:event.ms,outcome:event.reason??event.action};
  });
  const warm=samples.slice(1), waits=warm.map(s=>s.ms).sort((a,b)=>a-b);
  large={build:d.runtime.buildId,files:d.lastIndex.files,symbols:d.lastIndex.symbols,pauseMs,
    cold:samples[0],warmP95Ms:waits[Math.ceil(waits.length*.95)-1],
    warmDelivered:warm.filter(s=>s.outcome==='append').length,warm,report:d.file};
}
const path=join(scratch(),'search.json');
const comparison={client:acp?'ACP v2':'SDK',delayMs,rows,large};
writeFileSync(path,JSON.stringify(comparison,null,2));
console.log(JSON.stringify({path,...comparison},null,2));
