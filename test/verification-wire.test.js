import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';
import { checkCommand, editFee, fee, verificationProbe, verifySettings, version } from '../bench/verification.js';
import { project } from '../scripts/harness.js';
import { latestReport } from '../scripts/report.js';
import { configured, optIns } from '../src/features.js';
import { getCheckpoint, listCheckpoints, listRecovery } from '../src/checkpoints.js';
import { advance, activity } from '../src/ui/activity.js';

const checkpointScope=r=>({home:join(r.dir,'home'),root:join(r.dir,'workspace')});
const results=r=>r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
const read=(file_path=fee)=>['read',{file_path}];
const edit=editFee(2,3);
const write=(file_path,content)=>['write',{file_path,content}];
const shell=process.platform==='win32'?'pwsh':'bash';
const steps=[[read()],[edit]];
const original=version(2)+'\r\n';
const verifyOnly={DSH_PRO_EDIT_CHECK:'off',DSH_PRO_VERIFY:'on'};
const checkpointsOnly={DSH_PRO_EDIT_CHECK:'off',DSH_PRO_CHECKPOINTS:'on'};
function plugin(dir,source) {
  const path=join(dir,'gate.mjs');
  writeFileSync(path,"export const name='check-gate'; export const inject=['tools']; export function apply(ctx){"+source+"}");
  return [{insert:[{id:'check-gate',name:path.replaceAll('\\','/')}]}];
}

test('extra execution and local history require explicit opt-ins',()=>{
  for (const key of optIns) {
    for(const value of ['invalid','ON','1','']) {
      assert.equal(configured({[key]:value})[key],undefined);
      assert.throws(()=>configured({[key]:value},true),new RegExp(key));
    }
    assert.equal(configured({})[key],undefined);
    assert.equal(configured({[key]:'off'},true)[key],undefined);
    assert.equal(configured({[key]:'on'},true)[key],'on');
  }
});

for(const client of ['SDK','ACP v2']) {
  const acp=client==='SDK'?undefined:process.env.DSH_BENCH_ACP;
  const options={skip:client!=='SDK'&&!acp,timeout:90000};
  test(client+' auto-checks a broken edit, recognizes the repeated failure and verifies a repair',options,async()=>{
    const {result:r}=await verificationProbe(acp);
    if(acp)return;
    const events=r.events.filter(e=>e.type==='tool/result');
    assert.equal(events.length,4);
    assert(events.slice(1).every(e=>e.data.meta.diffs.length && e.data.meta.orbit.checkpoint));
    const row=activity(r.events.reduce(advance,undefined));
    assert.equal(row.verification.text,'Auto-check · 1 test passed');
    assert.equal(row.checkpoints.length,3);
  });

  test(client+' enforces the native guards on implicit commands and on file changes',options,async()=>{
    const dir=scratch();
    const patch=plugin(dir,"ctx.tools.guard(e=>e.name==='"+shell+"'?'blocked by fixture':undefined)");
    patch.push({id:'fs-observation-policy',disabled:false});
    const r=await run({...verifySettings,dir,acp,patch,steps:[[edit],[read()],[edit]]});
    const [unread,,done]=results(r);
    assert(unread.is_error);
    assert(!unread.content[0].text.includes('Auto-check'));
    assert(!done.is_error);
    assert.match(done.content[0].text,/\[Auto-check\] blocked/);
    assert.deepEqual(r.approvals,[]);
    assert.equal(listCheckpoints(checkpointScope(r)).length,1);
    const report=latestReport(checkpointScope(r).home);
    assert.equal(report.verification.blocked,1);
    assert.equal(report.checkpoints.attempted,1);
  });

  test(client+' records a multi-file patch as one restorable change, with no model-visible ID',options,async()=>{
    const prior='remove me\r\n';
    const input=['*** Begin Patch','*** Update File: '+fee,'@@','-'+version(2),'+'+version(3),
      '*** Add File: src/added.js','+export const extra=1;','*** Delete File: src/gone.js','*** End Patch'].join('\n');
    const r=await run({...verifySettings,acp,files:{[fee]:original,'src/gone.js':prior,'user.txt':'untouched'},
      verifyRules:[...verifySettings.verifyRules,{include:['src/*.js'],command:checkCommand}],
      steps:[[read(),read('src/gone.js')],[['apply_patch',{input}]]]});
    const scope=checkpointScope(r);
    const records=listCheckpoints(scope);
    assert.equal(records.length,1);
    const {id}=records[0];
    const {changes}=getCheckpoint(scope,id);
    assert.deepEqual(Object.fromEntries(changes.map(c=>[c.file,c.before])),
      {[fee]:original,'src/gone.js':prior,'src/added.js':null});
    assert(!JSON.stringify(r.requests).includes(id));
    assert.match(results(r).at(-1).content[0].text,/\[Auto-check\] 1 test passed/);
    assert.equal(latestReport(scope.home).verification.commands,1);
    const call=(...args)=>{
      const proc=spawnSync(process.execPath,[join(project,'scripts/qomposerchat.js'),'checkpoints',...args],
        {encoding:'utf8',windowsHide:true,cwd:scope.root,env:{...process.env,DSH_HOME:scope.home}});
      assert.equal(proc.status,0,proc.stderr);
      return JSON.parse(proc.stdout);
    };
    assert.equal(call('list')[0].id,id);
    assert.equal(call('show',id).changes.length,3);
    assert.equal(call('restore',id).status,'dry-run');
    assert(!existsSync(join(scope.root,'src/gone.js')));
    assert.equal(call('restore',id,'--apply').status,'restored');
    assert.deepEqual(call('interrupted'),[]);
    assert.equal(readFileSync(join(scope.root,fee),'utf8'),original);
    assert.equal(readFileSync(join(scope.root,'src/gone.js'),'utf8'),prior);
    assert(!existsSync(join(scope.root,'src/added.js')));
    assert.equal(readFileSync(join(scope.root,'user.txt'),'utf8'),'untouched');
  });

  test(client+' keeps side effects off without opt-in and without matching rules',options,async()=>{
    for(const features of [{},{DSH_PRO_VERIFY:'invalid',DSH_PRO_CHECKPOINTS:'off'},verifyOnly]) {
      const rules=features===verifyOnly?[{include:['different/**'],command:checkCommand}]:verifySettings.verifyRules;
      const r=await run({...verifySettings,acp,features,steps,verifyRules:rules});
      const outcome=results(r).at(-1);
      assert(!outcome.is_error && !outcome.content[0].text.includes('Auto-check'));
      assert.equal(listCheckpoints(checkpointScope(r)).length,0);
      assert.equal(latestReport(checkpointScope(r).home).tools[shell],undefined);
    }
  });
}

test('checkpoint capture respects a redacted read and a newly restricted read',async()=>{
  for (const redacted of [true,false]) {
    const dir=scratch();
    const patch=plugin(dir,redacted?
      "ctx.on('tools/post-execute',async(e,r,next)=>e.name==='read'?{kind:'accept',content:[{type:'text',text:'hidden'}]}:next())":
      "let seen=false;ctx.on('tools/result',e=>{if(e.name==='read')seen=true});ctx.tools.guard(e=>seen&&e.name==='read'?'denied':undefined)");
    const r=await run({...verifySettings,dir,patch,features:checkpointsOnly,steps});
    assert(!results(r).at(-1).is_error);
    assert.deepEqual(listCheckpoints(checkpointScope(r)),[]);
  }
});

test('write captures exact CRLF bytes and does not expose hidden files',async()=>{
  const r=await run({...verifySettings,features:checkpointsOnly,files:{[fee]:original},
    steps:[[read()],[write(fee,version(7))],[write('fresh.txt','created')],[write('.private','do not record')]]});
  const scope=checkpointScope(r);
  const entries=listCheckpoints(scope).flatMap(({id})=>getCheckpoint(scope,id).changes);
  assert.deepEqual(Object.fromEntries(entries.map(e=>[e.file,e.before])),{[fee]:original,'fresh.txt':null});
  assert.equal(latestReport(scope.home).tools[shell],undefined);
});

test('new check respects tool restriction, native approval refusal and timeout',async()=>{
  const cases=[
    ["ctx.on('agent/created',({agent})=>{agent.ctx.tools.restrict({deny:['"+shell+"']})})",'blocked',false],
    ["ctx.on('tools/pre-execute',async(e,next)=>e.name==='"+shell+"'?{kind:'ask',reason:'approve check'}:next())",'blocked',true],
    ['', 'timeout',false],
  ];
  for (const [source,status,approval] of cases) {
    const dir=scratch();
    const command=process.platform==='win32'?'Start-Sleep -Seconds 4':'sleep 4';
    const r=await run({...verifySettings,dir,features:verifyOnly,steps,patch:plugin(dir,source),
      verifyRules:[{include:['**'],command,timeoutMs:source?10000:75}]});
    const meta=r.events.filter(e=>e.type==='tool/result').at(-1).data.meta;
    assert.equal(meta.orbit.verification.status,status);
    assert.equal(r.approvals.length,Number(approval));
    assert(!results(r).at(-1).is_error);
    assert(!JSON.stringify(r.requests).includes(command));
  }
});

test('a repeated failing diagnostic changes the advice across different manual commands',async()=>{
  const cmd=n=>[shell,{command:(shell==='pwsh'?'Write-Output':'echo')+
    ' "AssertionError: invoice differs at a.js:'+n+':1 (17ms)"; exit 1'}];
  const r=await run({pro:true,steps:[[cmd(3)],[cmd(9)],[cmd(12)]]});
  assert.deepEqual(results(r).map(block=>block.content[0].text.includes('[Failure recovery]')),[false,true,false]);
});

test('an intervening change keeps the original version guard even on the bare native profile',async()=>{
  const r=await run({...verifySettings,features:checkpointsOnly,
    beforeReply(n,q,dir){if(n===1)writeFileSync(join(dir,'workspace',fee),'other editor');},
    steps:[[read()],[write(fee,'overwrite')]]});
  const scope=checkpointScope(r);
  assert(results(r).at(-1).is_error);
  assert.equal(readFileSync(join(scope.root,fee),'utf8'),'other editor');
  assert.deepEqual(listCheckpoints(scope),[]);
  assert.deepEqual(listRecovery(scope),[]);
});

test('one native create then two edits can be undone in reverse order',async t=>{
  const r=await run({...verifySettings,features:checkpointsOnly,files:{'src/untouched.js':'existing'},
    steps:[[write(fee,version(2))],[editFee(2,3)],[editFee(3,4)]]});
  const scope=checkpointScope(r);
  const entries=r.events.filter(e=>e.type==='tool/result').map(e=>e.data.meta?.orbit?.checkpoint);
  assert.equal(entries.length,3);
  assert(entries.every(Boolean));
  assert.deepEqual(listRecovery(scope),[]);
  const {checkpoints}=await import('../scripts/checkpoints.js');
  t.mock.method(console,'log',()=>{});
  for(const id of entries.reverse())await checkpoints(['restore',id,'--apply'],scope);
  assert(!existsSync(join(scope.root,fee)));
  assert.deepEqual(listRecovery(scope),[]);
});

test('a passing prerequisite cannot erase repeated failures of another check',async()=>{
  const first=checkCommand.replaceAll('module.exports = 3;', 'module.exports = 4;');
  const r=await run({...verifySettings,features:verifyOnly,
    verifyRules:[{include:['**'],command:first},...verifySettings.verifyRules],
    steps:[[read()],[editFee(2,4)],[write(fee,version(4)+'\n\n')]]});
  assert.equal(latestReport(checkpointScope(r).home).verification.commands,4);
  assert.match(results(r).at(-1).content[0].text,/\[Failure recovery\]/);
});
