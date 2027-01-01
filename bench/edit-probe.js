import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from './harness.js';
import { latestReport } from '../scripts/report.js';
import { countInput } from './count-input.js';

const find = ['understand_symbol',{symbol:'computeInvoice',include:['callers']}];
const features = {DSH_PRO_EDIT_CHECK:'on',DSH_PRO_POLICY_CACHE:'on',DSH_PRO_TS_PATHS:'on'};
export async function editProbe(acp) {
  const r = await run({acp,pro:true,writable:true,features,mode:'tools',trace:true,
    files:{
      'tsconfig.json':JSON.stringify({compilerOptions:{baseUrl:'.',paths:{'@/*':['src/*']}}}),
      'src/cost.ts':'export function computeInvoice(x:number){return x;}',
      'use.ts':"import {computeInvoice as charge} from '@/cost';\nexport const due = charge(2);",
    },
    beforeReply:i=>i===0?delay(450):undefined,
    steps:[[find],[find],[['edit',{file_path:'src/cost.ts',old_string:'x:number',new_string:'x:number,y:number'}]],
      [['edit',{file_path:'use.ts',old_string:'charge(2)',new_string:'charge(2,3)'}]]],
  });
  const report = latestReport(join(r.dir,'home'));
  const results = r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
  assert(results.every(b=>!b.is_error));
  const texts = results.map(b=>b.content[0].text);
  assert(texts.slice(0,2).every(t=>t.includes('callers — use.ts:2')));
  assert.match(texts[2],/use\.ts:2:\d+ TS2554/);
  assert(!texts[3].includes('Post-edit diagnostics'));
  assert.equal(report.editCheck.serialized,1);
  assert(report.lastIndex.permissionHits>0,'known listener policy should reuse approvals');
  return {client:acp?'ACP v2':'SDK',...report.editCheck,permissionHits:report.lastIndex.permissionHits,
    requests:r.requests.length,wireBytes:r.requests.reduce((n,q)=>n+Buffer.byteLength(JSON.stringify(q)),0),
    tokens:countInput(r.requests)?.reduce((a,b)=>a+b,0)??null};
}
if(import.meta.main) console.log(await editProbe(process.env.DSH_BENCH_ACP));
