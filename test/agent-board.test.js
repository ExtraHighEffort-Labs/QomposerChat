import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { agentBoard } from '../src/ui/agent-board.js';

const ready = {runs:[],sources:['source'],concurrency:2};
const input = {sourceId:'source',task:'Check dates',review:true,requestLimit:5,minutes:3};
function mount(t,request) {
  const previous=globalThis.window;
  globalThis.window=new EventTarget();
  const board=agentBoard(request);
  const close=board.connect();
  t.after(()=>{
    close();
    if (previous===undefined) delete globalThis.window;
    else globalThis.window=previous;
  });
  return board;
}

test('the normal agents view surfaces a team approval and clears it when the host settles', async t=>{
  const team={status:'waiting',approvals:1,deadline:12345,canRepair:true};
  let active=true;
  const board=mount(t,async()=>Response.json(active?{...ready,team}:ready));
  await tick();
  assert.deepEqual(board.getSnapshot().team,team);
  active=false;
  board.refresh();
  await tick();
  assert.equal(board.getSnapshot().team,undefined);
});

test('a failed submit only retries on explicit action with the original ID',async t=>{
  const calls=[];
  const board=mount(t,async (path,options)=>{
    assert.equal(path,'/orbit/agents');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.redirect,'error');
    if (!options.body) return Response.json(ready);
    assert.equal(options.headers['X-Orbit-Agents'],'1');
    calls.push(JSON.parse(options.body));
    if (calls.length===1) throw Error('private exception');
    return Response.json(ready);
  });
  await tick();
  await assert.rejects(board.start(input));
  assert(!board.getSnapshot().error.includes('private'));
  assert.equal(calls.length,1);
  await board.start(input);
  assert.deepEqual(calls[1],calls[0]);
  assert.match(calls[1].id,/^[a-f0-9]{32}$/);
  await board.start(input);
  assert.notEqual(calls[2].id,calls[1].id);
  await board.cancel(calls[1].id);
  assert.deepEqual(calls.at(-1),{action:'cancel',id:calls[1].id});
});

test('late reads cannot overwrite a newer admission and overlapping starts are refused',async t=>{
  const old=Promise.withResolvers(),submit=Promise.withResolvers();
  let n=0;
  const board=mount(t,async()=>[Response.json(ready),old.promise,submit.promise][n++]);
  await tick();
  board.refresh();
  const start=board.start(input);
  assert.equal(board.getSnapshot().busy,true);
  await assert.rejects(board.start(input));
  submit.resolve(Response.json({...ready,runs:[{status:'running'}]}));
  await start;
  old.resolve(Response.json(ready));
  await tick();
  assert.equal(board.getSnapshot().runs[0].status,'running');
  assert.equal(n,3);
});
