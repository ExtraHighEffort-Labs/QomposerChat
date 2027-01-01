import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtime } from '../scripts/harness.js';
import { advance, activity, batches } from '../src/ui/activity.js';
import { sessionIndex, matches } from '../src/ui/sessions.js';

const call=(callId,name,args)=>({type:'tool/call',data:{callId,name,arguments:JSON.stringify(args)}});
const result=(callId,text='',isError=false)=>({type:'tool/result',surfaceOp:'append',data:{
  message:{source:{callId},content:[{type:'text',text}],isError},
}});
const project=(...events)=>events.reduce(advance,undefined);

test('turn activity joins parallel results by call ID without retaining command output or source',()=>{
  const first=call(1,'edit',{file_path:'x.js',new_string:'private source'});
  const initial=project(first,call(2,'read',{file_path:'y.js'}));
  assert.equal(activity(initial).live,'Reading files');
  const state=[result(2,'private result'),result(1),call(3,'write',{file_path:'x.js'}),result(3)].reduce(advance,initial);
  assert.equal(activity(state).text,'1 file edited');
  assert.equal(activity(state).check,'No tests observed');
  assert.equal(initial.calls[0].done,undefined);
  assert.doesNotMatch(JSON.stringify(state),/private/);
  assert.equal(advance(state,first),state);
  assert.equal(advance(state,result(2)),state);
  assert.equal(advance(state,result(4)),state);
  assert.equal(activity(project(first,result(1,'denied',true))).text,'1 tool error');
});

test('test summaries require runner evidence and distinguish failed, interrupted and denied checks',()=>{
  const run=(command,text,error=false)=>activity(project(call(1,'pwsh',{command}),result(1,text,error)));
  assert.equal(run('node --test','ℹ pass 8\nℹ fail 0\n').check,'8 tests passed');
  assert.equal(run('npm test','Tests: 1 failed, 7 passed, 8 total\n[exit code: 1]').check,'1 test failed');
  assert.equal(run('npx vitest run',' Tests  3 passed (3)').check,'3 tests passed');
  assert.equal(run('pytest','====== 2 passed in 0.1s ======').check,'2 tests passed');
  assert.equal(run('npm test','The command did not run',true).check,'Test command blocked');
  assert.equal(run('npm test','ok').check,'Test result unavailable');
  assert.notEqual(run('node --test','ℹ pass 8\nℹ fail 0\n[exit code: 1]').tone,'passed');
  assert.notEqual(run('node --test','ℹ pass 8\nℹ fail 0\n[timed out]').tone,'passed');
  assert.equal(run('echo hello','Tests: 8 passed, 8 total').check,'');
  assert.equal(run('npm test; echo hello','Tests: 8 passed, 8 total').check,'');
  const retry=activity(project(call(1,'bash',{command:'npm test'}),result(1,'[exit code: 1]'),
    call(2,'bash',{command:'npm test'}),result(2,'Tests: 2 passed, 2 total')));
  assert.match(retry.text,/Earlier test failure/);
  assert.match(retry.check,/Last run/);
  const changedAgain=project(call(1,'pwsh',{command:'node --test'}),result(1,'# pass 5\n# fail 0'),
    call(2,'edit',{file_path:'index.ts'}),result(2));
  assert.equal(activity(changedAgain).check,'Edited after testing');
  assert.equal(activity(project(call(1,'ask_user_question',{}))).live,'Waiting for input');
});

test('inspection batches stop at failures, other nodes and turn boundaries',()=>{
  const read={name:'read',turn:1}, search={name:'grep',turn:1};
  assert.deepEqual(batches([read,search,{...read,failed:true},read,null,search,
    {name:'glob',turn:2},{...read,turn:2}]),[{start:0,end:2,turn:1},{start:6,end:8,turn:2}]);
  let state;
  for(let i=0;i<300;i++)state=advance(state,call(i,'read',{}));
  assert.equal(state.calls.length,256);
  assert.match(activity(state).text,/Long run/);
});

test('agents keep parent addresses, archived boundaries and independent completion and approval state',()=>{
  const spaces={items:[{workspaceId:'p',title:'Orchid',sessionIds:['a','b']}],archivedSessionIds:['z'],pinnedSessionIds:['b']};
  const list={phase:'ready',ids:['a','b','z','blank','c'],byId:{
    a:{id:'a',title:'Review',updatedAt:5},b:{id:'b',title:'Review',updatedAt:4},
    z:{id:'z'},blank:{id:'blank',blank:true},c:{id:'c',origin:'subagent',parentId:'a'}},
    projectionsBySession:{a:{values:{subagentCatalog:[{id:'c',label:'Analysis',mode:'one-shot'}]}},
      c:{values:{subagentCatalog:[{id:'a',mode:'continuable'}]}}}};
  const statuses=new Map([['a',{running:true}],['b',{orbitLast:'complete',completionUnread:false}],
    ['c',{running:true,pendingInteraction:{kind:'approval'}}]]);
  const rows=sessionIndex(list,spaces,statuses);
  assert.deepEqual(rows.map(r=>[r.id,r.state]),[['a','running'],['c','approval'],['b','complete']]);
  assert.deepEqual(rows[1].address,{parentSessionId:'a',childSessionId:'c',mode:'one-shot'});
  assert.equal(rows[2].pinned,true);
  assert.equal(rows[1].project,spaces.items[0]);
  statuses.set('b',{orbitLast:'failed',completionUnread:false});
  assert.equal(sessionIndex(list,spaces,statuses).at(-1).state,'failed');
  assert(matches('Analysis Orchid','orch AN'));
  assert(sessionIndex({...list,phase:'pending'},spaces,statuses).every(r=>!r.canOpen&&r.state==='unknown'));
});

test('built UI uses native session, file, diff, context and model controls',()=>{
  const read=name=>readFileSync(join(runtime,'node_modules','@deepseek-ai','dsh-client-ui-'+name,'lib','client.js'),'utf8');
  const shell=read('workspace');
  for(const name of ['orbit-agents','orbit.palette','Quick switch','openTabFromTarget','orbit.views','pinSession'])
    assert(shell.includes(name),name);
  const chat=read('conversation');
  assert(chat.includes('orbitViews:tabs.filter'));
  assert(!chat.includes('data-conversation-tabs'));
  assert(chat.includes('ContextMeter'));
  assert(read('model-selection').includes('title:triggerDescription'));
  assert(read('deliverables').includes('openReview(index)'));
  assert(read('attachment').includes('onRemoveAttachment'));
});
