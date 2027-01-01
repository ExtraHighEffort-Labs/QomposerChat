import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './harness.js';
import { getCheckpoint, getReviewTurn, listCheckpoints } from '../src/checkpoints.js';
import { reviewDiff } from '../src/review-diff.js';
import { latestReport } from '../scripts/report.js';

// One real file assertion in the host shell. No installed test runner or
// writable package manager cache is needed inside the read-only sandbox.
export const checkCommand=process.platform==='win32'
  ? [
    "$actual=Get-Content -LiteralPath 'src/fee.js' -Raw -ErrorAction Stop;",
    "if ($actual.Trim() -eq 'module.exports = 3;') { Write-Output 'ok 1 - fee'; Write-Output '# tests 1'; Write-Output '# pass 1'; Write-Output '# fail 0' }",
    "else { Write-Output 'not ok 1 - fee'; Write-Output '# tests 1'; Write-Output '# pass 0'; Write-Output '# fail 1'; exit 1 }",
  ].join(' ')
  : "if grep -qx 'module.exports = 3;' src/fee.js; then printf 'ok 1 - fee\\n# tests 1\\n# pass 1\\n# fail 0\\n'; else printf 'not ok 1 - fee\\n# tests 1\\n# pass 0\\n# fail 1\\n'; exit 1; fi";

export const fee='src/fee.js';
export const version=n=>'module.exports = '+n+';';
export const editFee=(from,to)=>['edit',{file_path:fee,old_string:version(from),new_string:version(to)}];
export const verifySettings={
  pro:true,trace:true,writable:true,
  features:{DSH_PRO_VERIFY:'on',DSH_PRO_CHECKPOINTS:'on'},
  verifyRules:[{include:['src/**/*.js'],command:checkCommand}],
  files:{[fee]:version(2)+'\n'},
};

export async function verificationProbe(acp) {
  const result=await run({...verifySettings,acp,features:{...verifySettings.features,DSH_PRO_REVIEW:'on'},
    steps:[[['read',{file_path:fee}]],[editFee(2,4)],[editFee(4,5)],[editFee(5,3)]]});
  assert.deepEqual(result.approvals,[]);
  const root=join(result.dir,'workspace'), home=join(result.dir,'home');
  const records=listCheckpoints({home,root});
  assert.equal(records.length,3);
  const snapshot=getReviewTurn({home,root,sessionId:result.sessionId},1);
  assert.deepEqual(snapshot.changes.map(c=>[c.file,c.before,c.after]),[[fee,version(2)+'\n',version(3)+'\n']]);
  const diff=reviewDiff(snapshot.changes);
  assert.deepEqual([diff.added,diff.removed],[1,1]);
  const previous=records.map(({id})=>getCheckpoint({home,root},id).changes[0].before);
  assert.deepEqual(previous.sort(),[2,4,5].map(n=>version(n)+'\n'));
  assert.equal(readFileSync(join(root,fee),'utf8'),version(3)+'\n');
  const wire=result.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
  assert.equal(wire.length,4);
  assert(wire.every(b=>!b.is_error));
  const text=wire.slice(1).map(b=>b.content[0].text);
  assert.match(text[0],/\[Auto-check\] 1 test failed\./);
  assert.match(text[1],/\[Auto-check\] 1 test failed\./);
  assert.deepEqual(text.map(s=>s.includes('[Failure recovery]')),[false,true,false]);
  assert.match(text[2],/\[Auto-check\] 1 test passed\./);
  assert(!text.some(s=>s.includes('ok 1 - fee') || s.includes(checkCommand)));
  const report=latestReport(home);
  assert.equal(report.checkpoints.saved,3);
  assert.equal(report.verification.commands,3);
  assert.equal(report.verification.failed,2);
  assert.equal(report.verification.passed,1);
  assert.equal(report.verification.advised,1);
  const payload=JSON.stringify(result.requests),trace=readFileSync(report.file,'utf8');
  assert(!trace.includes('module.exports') && !trace.includes(checkCommand) && !trace.includes('src/fee.js'));
  assert(records.every(({id})=>!payload.includes(id) && !trace.includes(id)));
  assert(!payload.includes(snapshot.revision) && !trace.includes(snapshot.revision));
  return {result,summary:{requests:result.requests.length,checkpoints:records.length,
    reviewFiles:diff.files.length,reviewHunks:diff.files[0].hunks.length,
    testsPassed:report.verification.passed,expectedFailures:report.verification.failed,
    recoveryHints:report.verification.advised,ms:Math.round(report.verification.ms)}};
}
