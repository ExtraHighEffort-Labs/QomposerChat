// Compare the same scripted requests under explicit rollback and untouched defaults.
import assert from 'node:assert/strict';
import { run } from './harness.js';
import { countInput } from './count-input.js';
import { latestReport } from '../scripts/report.js';
import { join } from 'node:path';

import { allOff, switches } from '../src/features.js';
const read = ['read',{file_path:'main.ts',offset:2,limit:80}];
const files = {
  'main.ts': Array.from({length:100},(_,i)=>'export const fixture'+i+' = '+i+';').join('\n'),
  ...Object.fromEntries(Array.from({length:60},(_,i)=>['node_modules/pkg/f'+i+'.ts','export {};'])),
};
const steps = [[read], [['glob',{pattern:'**/*.ts'}]], [read], [['load_extra_tools',{}]]];
export async function measureHygiene(acp, enabled) {
  const features = enabled ? {} : allOff;
  const {requests, approvals, turnMs, dir} = await run({acp, pro:true, files, steps, features, trace:true});
  const first = requests[0], last = requests.at(-1);
  const results = last.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
  assert.equal(approvals.length,0);
  assert.equal(results.length,steps.length);
  assert(results.every(b=>!b.is_error));
  const [original,glob,repeat] = results.map(b=>b.content[0].text);
  assert(original.includes('fixture80') && glob.includes('main.ts'));
  assert.equal(glob.includes('node_modules'),!enabled);
  assert.equal(original===repeat,!enabled);
  const additions = last.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_addition').length;
  const stable = first.system===last.system &&
    JSON.stringify(first.tools)===JSON.stringify(last.tools.slice(0,first.tools.length)) &&
    requests.slice(1).every((r,i)=>JSON.stringify(r.messages.slice(0,requests[i].messages.length))===
      JSON.stringify(requests[i].messages));
  if (enabled) {
    assert(stable && additions>0);
    const report = latestReport(join(dir,'home'));
    assert.deepEqual(report.runtime.features,switches);
    assert.equal(report.toolHistory.at(-1).additions,additions);
    assert.equal(report.toolHistory.at(-1).removals,0);
  }
  const counts = countInput(requests);
  return {client:acp?'ACP v2':'SDK',enabled,requests:requests.length,tools:first.tools.length,stable,additions,
    initialSchemaBytes:Buffer.byteLength(JSON.stringify(first.tools)),
    globBytes:Buffer.byteLength(glob),repeatBytes:Buffer.byteLength(repeat),
    wireBytes:requests.reduce((n,r)=>n+Buffer.byteLength(JSON.stringify(r)),0),
    inputTokens:counts?.reduce((a,b)=>a+b,0)??null,turnMs:Math.round(turnMs)};
}
if(import.meta.main) {
  for(const acp of [undefined,...(process.env.DSH_BENCH_ACP?[process.env.DSH_BENCH_ACP]:[])]) {
    for(const enabled of [false,true]) console.log(JSON.stringify(await measureHygiene(acp,enabled)));
  }
}
