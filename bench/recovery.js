import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { run } from './harness.js';
import { latestReport } from '../scripts/report.js';

const file_path='invoice.ts';
const files={[file_path]:'// original\nexport const baseFee = 37;\n'};
const mismatch = value => [['edit',{file_path,old_string:'export const baseFee = '+value+';',new_string:'export const baseFee = 19;'}]];

export async function recoveryProbe(acp) {
  const r=await run({pro:true,writable:true,acp,trace:true,files,
    steps:[[['read',{file_path}]],mismatch(38),mismatch(39),mismatch(38),mismatch(37)]});
  const report=latestReport(join(r.dir,'home'));
  const results=r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
  assert.deepEqual(results.map(b=>b.is_error),[false,true,true,true,false]);
  for (const b of results.slice(1,4)) {
    assert.match(b.content[0].text,/old_string was not found/);
    assert.match(b.content[0].text,/Closest match.*lines 2-2:\n2: export const baseFee = 37;/);
  }
  assert.match(results[3].content[0].text,/Repeated failure/);
  assert.equal(readFileSync(join(r.dir,'workspace',file_path),'utf8'),'// original\nexport const baseFee = 19;\n');
  assert.deepEqual(r.approvals,[]);
  assert.equal(report.recovery.suggested,3);
  assert.equal(report.recovery.reminders,1);
  assert(!readFileSync(report.file,'utf8').includes('baseFee'));
  return {client:acp?'ACP v2':'SDK',requests:r.requests.length,...report.recovery};
}
