import assert from 'node:assert/strict';
import test from 'node:test';
import { activity, advance } from '../src/ui/activity.js';

const call=(callId,name,args={})=>({type:'tool/call',data:{callId,name,arguments:JSON.stringify(args)}});
const result=(callId,text='',meta={},isError=false)=>({type:'tool/result',surfaceOp:'append',data:{
  meta,message:{source:{callId},content:[{type:'text',text}],isError},
}});
const project=(...events)=>events.reduce(advance,undefined);
const summary=(...events)=>activity(project(...events));
const guard=String.raw`python -I C:\Tools\agent-heavy.py`;
const node=String.raw`C:\Tools\node-win-x64\bin\node.exe`;
const npm=String.raw`"C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js"`;
const run=guard+' npm.cmd test';
const clean='ℹ pass 8\r\nℹ fail 0\r\n[stderr]\nAgent job peak 163 MiB, limit 5120 MiB, exit 0';
const clm='InvalidOperation: Property setting is supported only on core types in this language mode.';
const check=(command,text=clean,meta={},error=false)=>summary(call(1,'pwsh',{command}),result(1,text,meta,error));

test('guarded and fully qualified commands show running and measured totals',()=>{
  for(const command of [run,guard+' '+node+' --test test/unit.js',guard+' '+node+' '+npm+' test',
    '& "'+node+'" '+npm+' run test:unit',node+' '+npm+' test',guard+' --bash npm test',
    'node --test','npm test','pnpm run test','yarn test','bun test']){
    const state=project(call(1,'pwsh',{command}));
    assert.equal(activity(state).live,'Running tests',command);
    assert.equal(activity(advance(state,result(1,clean))).check,'8 tests passed',command);
  }
  assert.equal(check('npx vitest run',' Tests  3 passed (3)').check,'3 tests passed');
  assert.equal(check('python -m pytest','===== 2 passed in 0.1s =====').check,'2 tests passed');
  assert.equal(check('jest','Tests: 1 failed, 7 passed, 8 total').check,'1 test failed');
  assert.equal(summary(call(1,'bash',{command:'/usr/bin/node --test'}),result(1,'# pass 1\n# fail 0')).check,'1 test passed');
});

test('rejects chains, redirection, non-test scripts and unrelated wrappers even with passing output',()=>{
  for(const command of [run+'; echo ok',run+' && echo ok',run+' | tee out',run+' > file',run+' 2>&1',
    run+'\nwhoami',run+' < in',run+' &',run+' $(echo ok)','echo '+run,'python -I fake.py npm.cmd test',
    guard+' node other.js test',guard+' '+node+' '+npm+' run build','"npm test"','npm testable']){
    assert.equal(check(command).check,'',command);
  }
});

test('promoted jobs, missing output and stopped patches cannot certify a change',()=>{
  for(const text of [clean+'\n[still running after 5ms; moved to background job 7]',
    'Omitted 12 bytes.\n'+clean, 'not ok 1 - earlier\n'+'a'.repeat(33000)+'\n'+clean])
    assert.equal(check(run,text).tone,'unknown');
  const row=summary(call(1,'pwsh',{command:run}),result(1,clean),call(2,'apply_patch'),
    result(2,'',{stopped:true,orbit:{checkpoint:'foo',verification:{status:'passed',passed:7}}}));
  assert.equal(row.check,'Edited after testing');
  assert.equal(row.text,'Patch stopped');
  assert.deepEqual(row.checkpoints,['foo']);
  assert.equal(row.verification,undefined);
});

test('CLM without totals is blocked, incidental warnings preserve actual test results',()=>{
  assert.equal(check(run,clm).check,'Test command blocked');
  assert.equal(check(run,'ConstrainedLanguage\n[exit code: 1]',{},true).check,'Test command blocked');
  assert.equal(check(run,'The command did not run',{},true).check,'Test command blocked');
  assert.equal(check(run,clean+'\n'+clm).check,'8 tests passed');
  assert.equal(check(run,'# pass 3\n# fail 2\n'+clm+'\n[exit code: 1]').check,'2 tests failed');
});

test('a successful exit alone is insufficient and failures cannot be erased by later totals',()=>{
  for(const output of ['', 'ok', '# pass 7', '# pass 0\n# fail 0', clean+'\n[output truncated]',
    clean+'\nℹ cancelled 1', '# tests 5\n# pass 3\n# fail 0', 'Tests: 4 passed, 8 total']){
    assert.equal(check(run,output).check,'Test result unavailable');
  }
  for(const output of [clean+'\n[exit code: 1]',clean+'\n[timed out]',clean.replace('exit 0','exit 1'),
    clean+'\n# pass 2\n# fail 1','# pass 2\n# fail 1\n'+clean,clean+'\nnpm ERR! code ELIFECYCLE',
    clean+'\nnpm error code 1', 'not ok 1 - failed\n'+clean]){
    assert.equal(check(run,output).tone,'failed',output);
  }
  assert.equal(check(run,clean+'\n[exit code: 0]',{exitCode:1}).tone,'failed');
  assert.equal(check(run,clean,{},true).tone,'failed');
});

test('successful edits invalidate completed and overlapping runs, failed edits do not',()=>{
  const start=call(1,'pwsh',{command:run}),end=result(1,clean),edit=call(2,'edit',{file_path:'x.js'});
  for(const events of [[start,end,edit,result(2)],[edit,start,result(2),end],[edit,start,end,result(2)]]){
    assert.equal(summary(...events).check,'Edited after testing');
  }
  assert.equal(summary(start,end,edit,result(2,'',{},true)).tone,'passed');
  assert.equal(summary(start,end,call(2,'pwsh',{command:run})).tone,'unknown');
  const retry=summary(start,result(1,'[exit code: 1]'),call(2,'pwsh',{command:run}),result(2,clean));
  assert.match(retry.text,/Earlier test failure/);
  assert.equal(retry.check,'Last run · 8 tests passed');
});

test('mutation metadata supplies bounded checkpoints and an independent automatic check',()=>{
  const edits=['edit','write','apply_patch'].flatMap((name,i)=>[
    call(i,name,{file_path:'x.js'}),result(i,'private prose',{orbit:{
      checkpoint:'save-'+i,verification:{status:'passed',passed:2,failed:0,output:'private result'},
    }}),
  ]);
  const state=project(...edits);
  assert.doesNotMatch(JSON.stringify(state),/private/);
  assert.deepEqual(activity(state).checkpoints,['save-0','save-1','save-2']);
  assert.equal(activity(state).check,'');
  const both=summary(...edits,call(4,'pwsh',{command:run}),result(4,clean));
  assert.deepEqual(both.verification,{text:'Auto-check · 2 tests passed',tone:'passed'});
  assert.equal(both.check,'8 tests passed');
  const later=summary(...edits,call(5,'edit',{file_path:'x.js'}),result(5));
  assert.equal(later.verification,undefined);
  assert.equal(later.check,'No tests observed');
  assert.deepEqual(later.checkpoints,both.checkpoints);
});

test('automatic status stays distinct from tool failure and does not fabricate counts',()=>{
  const auto=verification=>summary(call(1,'apply_patch'),result(1,'',{orbit:{verification}}));
  for(const [status,tone] of Object.entries({failed:'failed',blocked:'failed',
    unknown:'unknown',skipped:'unknown',timeout:'failed'})){
    const row=auto({status});
    assert.equal(row.text,'Patch applied');
    assert.equal(row.verification.tone,tone);
    assert.equal(row.verification.text,'Auto-check '+(status==='timeout'?'timed out':status));
  }
  assert.equal(auto({status:'failed',failed:1,passed:5}).verification.text,'Auto-check · 1 test failed');
  assert.equal(auto({status:'passed',failed:2}).verification.tone,'failed');
  for(const passed of [-1,0,undefined,NaN]){
    assert.equal(auto({status:'passed',passed,failed:0}).verification.text,'Auto-check unknown');
  }
  assert.equal(auto({status:'invented'}).verification,undefined);
});

test('ignore metadata outside successful mutation results, untrusted prose and malformed IDs',()=>{
  const orbit={checkpoint:'abc',verification:{status:'passed'}};
  for(const [name,meta,error] of [['read',{orbit}],['pwsh',{orbit}],['str_replace_editor',{orbit}],
    ['write',{orbit},true],['edit',{orbit,exitCode:1}],['edit',orbit]]){
    const row=summary(call(1,name,{orbit}),result(1,JSON.stringify(orbit),meta,error));
    assert.deepEqual(row.checkpoints,[]);
    assert.equal(row.verification,undefined);
  }
  for(const id of ['abc DEF','../bad','a'.repeat(65),42,'']){
    assert.deepEqual(summary(call(1,'edit'),result(1,'',{orbit:{checkpoint:id}})).checkpoints,[]);
  }
  const state=project(call(1,'edit'),result(1,'',{orbit}));
  assert.equal(advance(state,result(1,'',{orbit:{checkpoint:'overwritten'}})),state);
});
