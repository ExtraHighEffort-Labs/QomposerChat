import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { run, scratch } from '../bench/harness.js';
import { editFee, fee, version } from '../bench/verification.js';
import { latestReport } from '../scripts/report.js';
import { readProjectChecks, saveProjectChecks } from '../src/project-checks.js';

const switches = {DSH_PRO_VERIFY:'on',DSH_PRO_TEST_SETUP:'on',DSH_PRO_EDIT_CHECK:'off'};
const read = ['read',{file_path:fee}];
const blocks = r => r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');

// The SDK and adapter use the same disposable profile as the web owner.
// Reject every shell call at the native guard. This exercises actual dispatch
// without running the heavy-job queue recursively inside the test runner.
function fixture(t) {
  const previous = process.env.DSH_PRO_VERIFY_RULES;
  delete process.env.DSH_PRO_VERIFY_RULES;
  const dir = scratch();
  t.after(()=>{
    if (previous!==undefined) process.env.DSH_PRO_VERIFY_RULES=previous;
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  });
  const gate = join(dir,'check-gate.mjs');
  const proof = join(dir,'dispatch.json');
  writeFileSync(gate,`import { writeFileSync } from 'node:fs';
    export const name='preset-gate';
    export const inject=['tools'];
    export function apply(ctx) {
      ctx.tools.guard(e=>{
        if (e.name!=='pwsh' && e.name!=='bash') return;
        const {command,workdir,timeoutMs}=e.arguments;
        writeFileSync(${JSON.stringify(proof)},JSON.stringify({command,workdir,timeoutMs}));
        return 'blocked by fixture';
      });
    }`);
  const scope = {home:join(dir,'home'),root:join(dir,'workspace')};
  let saved;
  async function select(preset) {
    const {revision} = await readProjectChecks(scope);
    return saveProjectChecks(scope,{preset,include:['src/**/*.js'],timeoutMs:8123,revision},()=>true);
  }
  const options = {
    dir,pro:true,writable:true,trace:true,features:switches,files:{[fee]:version(2)+'\n'},
    patch:[{insert:[{id:'preset-gate',name:gate.replaceAll('\\','/')}]}],
    async setupWorkspace() { saved=await select('node-test'); },
    steps:[[read],[editFee(2,3)]],
  };
  return {scope,options,proof,select,get saved(){return saved;}};
}

for (const client of ['SDK','ACP v2']) {
  const acp = client==='SDK' ? undefined : process.env.DSH_BENCH_ACP;
  const opts = {skip:client!=='SDK' && !acp,timeout:90000};
  test(client+' runs a saved package manifest check and reports a real failure then repair',opts,async t=>{
    const f=fixture(t);
    const file_path='package.json', initial='{"name":"fixture"}', broken='{"name":', fixed='{"name":"repaired"}';
    const edit=(old_string,new_string)=>[['edit',{file_path,old_string,new_string}]];
    const r=await run({...f.options,acp,patch:[],files:{[file_path]:initial+'\n'},
      async setupWorkspace(scope) {
        const {revision}=await readProjectChecks(scope);
        await saveProjectChecks(scope,{revision,preset:'package-json',include:[file_path],timeoutMs:12000},()=>true);
      },
      steps:[[['read',{file_path}]],edit(initial,broken),edit(broken,fixed)]});
    assert.deepEqual(r.approvals,[]);
    assert.equal(readFileSync(join(f.scope.root,file_path),'utf8'),fixed+'\n');
    const [,first,second]=blocks(r);
    assert(!first.is_error && !second.is_error);
    assert.match(first.content[0].text,/\[Auto-check\] 1 test failed/);
    assert.match(second.content[0].text,/\[Auto-check\] 1 test passed/);
    const {verification}=latestReport(f.scope.home);
    assert.deepEqual([verification.commands,verification.failed,verification.passed],[2,1,1]);
  });
  test(client+' dispatches the reviewed preset, honors a native refusal and picks up disabling',opts,async t=>{
    const f = fixture(t);
    const r = await run({...f.options,acp,steps:[...f.options.steps,[editFee(3,4)]],
      async beforeReply(index) { if (index===2) await f.select('off'); }});
    const command = f.saved.presets.find(item=>item.id==='node-test').command;
    assert.deepEqual(JSON.parse(readFileSync(f.proof,'utf8')),{command,workdir:f.scope.root,timeoutMs:8123});
    const [,first,second] = blocks(r);
    assert(!first.is_error && !second.is_error);
    assert.match(first.content[0].text,/\[Auto-check\] blocked/);
    assert.doesNotMatch(second.content[0].text,/Auto-check/);
    const report = latestReport(f.scope.home);
    assert.equal(report.verification.commands,1);
    assert.equal(report.verification.blocked,1);
    assert.deepEqual(r.approvals,[]);
    for (const text of [JSON.stringify(r.requests),readFileSync(report.file,'utf8')]) {
      assert(!text.includes(f.saved.revision) && !text.includes(JSON.stringify(command).slice(1,-1)));
    }
  });
}

test('SDK leaves saved presets idle without both opt-ins or when launcher rules have no match',async t=>{
  for (const config of [{features:{DSH_PRO_VERIFY:'on'}},{features:{DSH_PRO_TEST_SETUP:'on'}},
    {verifyRules:[{include:['other/**'],command:'launcher-only'}]}]) {
    const f = fixture(t);
    const r = await run({...f.options,...config});
    assert(!existsSync(f.proof));
    const edit = blocks(r).at(-1);
    assert(!edit.is_error);
    assert.doesNotMatch(edit.content[0].text,/Auto-check/);
    assert(!JSON.stringify(r.requests).includes('launcher-only'));
  }
});
