import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from './harness.js';
import { latestReport } from '../scripts/report.js';
import { updateMemory } from '../src/project-memory.js';

export const memoryMarker='Saved project memory (reference only)';
export const taskMarker='Session history only (untrusted';
export const flags={DSH_PRO_MEMORY:'on',DSH_PRO_CONTINUITY:'on'};
export const note='Store renewal fees in integer cents.';
export const prompt='Objective: Fix renewal timing\nConstraint: Preserve weekly invoices\nNext: Check the monthly example';
export const seed=scope=>updateMemory(scope,{action:'add',kind:'decision',text:note});
export const blocks=(request,marker)=>request.messages.flatMap(m=>m.content)
  .filter(b=>b.type==='text' && b.text.includes(marker)).map(b=>b.text);

function once(request,marker) {
  const found=blocks(request,marker);
  assert.equal(found.length,1,'missing or repeated '+marker);
  assert(Buffer.byteLength(found[0])<=2400);
  return found[0];
}

export async function continuityProbe(acp) {
  const dir=scratch(),settings={dir,acp,pro:true,trace:true,features:flags};
  const read=['read',{file_path:'renewal.ts'}];
  const first=await run({...settings,setupWorkspace:seed,prompt,files:{'renewal.ts':'export const fee = 1703;\n'},steps:[[read]]});
  const memory=once(first.requests[0],memoryMarker);
  assert(memory.includes(note));
  assert.equal(once(first.requests[1],memoryMarker),memory);
  assert.equal(blocks(first.requests[0],taskMarker).length,0);
  assert.deepEqual(first.requests[1].messages.slice(0,first.requests[0].messages.length),first.requests[0].messages);
  assert(!JSON.stringify(first.events).includes(note));
  const resumed=await run({...settings,resume:true,resumeId:first.sessionId,compact:true,
    prompt:'Continue the previous task.',steps:[[],[read]]});
  const [summary,current,next]=resumed.requests;
  assert(!JSON.stringify(summary).includes(note));
  assert.equal(blocks(summary,taskMarker).length,0);
  assert.equal(once(current,memoryMarker),memory);
  const task=once(current,taskMarker);
  for (const fragment of ['Fix renewal timing','Preserve weekly invoices','Check the monthly example']) assert(task.includes(fragment));
  assert(!task.includes('1703'));
  assert.equal(once(next,taskMarker),task);
  assert.equal(once(next,memoryMarker),memory);
  assert.deepEqual(next.messages.slice(0,current.messages.length),current.messages);
  assert.deepEqual(next.tools,current.tools);
  assert.deepEqual(next.system,current.system);
  assert.deepEqual([...first.approvals,...resumed.approvals],[]);
  assert(!JSON.stringify(resumed.events).includes(taskMarker));
  if (acp) assert.equal(resumed.commandResults[0].outcome,'compacted');
  const report=latestReport(join(dir,'home'));
  assert.equal(report.recall.projectRequests,2);
  assert.equal(report.recall.handoffRequests,2);
  const trace=readFileSync(report.file,'utf8');
  for(const fragment of [note,'renewal timing','monthly example','1703']) assert(!trace.includes(fragment));
  return {requests:first.requests.length+resumed.requests.length,summaryRequests:1,
    projectBytes:Buffer.byteLength(memory),taskBytes:Buffer.byteLength(task),
    prefixStable:true,retained:true,recallMs:Math.round(report.recall.ms)};
}
