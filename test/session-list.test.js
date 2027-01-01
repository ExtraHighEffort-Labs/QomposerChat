import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { rows, sessionClients, sessionId } from '../bench/session-client.js';

const [a,b,c,d] = [0,1,2,3].map(sessionId);
const frame = (sessionId, seq, values) => ({ type: 'projection', sessionId, seq,
  changes: Object.entries(values).map(([key,val]) => ({ key,val })) });
const reset = (id, asOfSeq, values) => ({ type: 'baseline', value: { projections: { [id]: { asOfSeq,values } } } });
const select = (service,id) => service.retain(id,{ source:'mainView', connection:false });
let clients;

// Compare every subscriber-visible snapshot, including intermediate states.
async function compare(run) {
  clients ??= await sessionClients();
  const traces = [];
  for (const mode of ['native','orbit']) {
    const trace = [];
    const fixture = clients.open(mode,rows(3));
    const { service } = fixture;
    service.list.subscribe(() => trace.push(structuredClone(service.list.getSnapshot())));
    try {
      await service.refresh();
      await tick();
      await run(fixture,mode);
    } finally {
      await fixture.close();
    }
    traces.push(trace);
  }
  assert.deepEqual(traces[1], traces[0]);
}

test('one projection changes one public row in the native microtask, even during a prompt or interrupt', async () => {
  await compare(async ({ service, pending, attachStatus }, mode) => {
    const status = attachStatus();
    const ref = select(service,a);
    const { session } = await ref.ready;
    const prompt = Promise.withResolvers();
    const calls = [];
    service.manager.remote.session.prompt = ({ mode }) => { calls.push(mode); return prompt.promise; };
    service.manager.remote.session.cancel = async () => { calls.push('interrupt'); return {ok:true,value:{accepted:true}}; };
    const sending = session.prompt([{type:'text',text:'fixture'}],'steer');
    const before = service.list.getSnapshot();
    const prior = service.manager.getListSnapshot();
    const watch = session.projections.faceOf('todos');
    const received = [];
    const stop = watch.subscribe(() => received.push(watch.getSnapshot()));
    const todos = [{content:'check',status:'in_progress'}];
    service.handleControlFrame(frame(a,8,{todos,inbox:{'next-turn':[],'next-step':[]}}));
    assert.equal(watch.getSnapshot(),todos);
    await Promise.resolve();
    const after = service.list.getSnapshot();
    assert.equal(after.byId[a].projectionValues.todos,todos);
    assert.equal(after.projectionsBySession[a].values.todos,todos);
    assert.equal(before.byId[a].projectionValues.todos,undefined);
    assert.deepEqual(received,[todos]);
    if (mode === 'orbit') {
      assert.equal(after.ids,before.ids);
      assert.equal(after.byId[b],before.byId[b]);
      assert.equal(after.projectionsBySession[b],before.projectionsBySession[b]);
      assert.equal(service.manager.getListSnapshot().items[1],prior.items[1]);
      assert.notEqual(after.byId[a],before.byId[a]);
    }
    const approval = { kind:'approval' };
    pending.set(new Map([[a,approval]]));
    assert.equal(status.getSnapshot().get(a).pendingInteraction,approval);
    await session.cancel();
    assert.deepEqual(calls,['steer','interrupt']);
    const questions = { active:[], settled:[] };
    service.handleControlFrame(frame(a,21,{userQuestions:questions}));
    await Promise.resolve();
    assert.equal(service.list.getSnapshot().byId[a].projectionValues.userQuestions,questions);
    assert.equal(status.getSnapshot().get(a).pendingInteraction,approval);
    pending.set(new Map());
    assert.equal(status.getSnapshot().get(a).pendingInteraction,undefined);
    prompt.resolve({ ok:true, value:{accepted:true} });
    await sending;
    await tick();
    stop();
    ref.release();
    const second = select(service,b);
    await second.ready;
    service.handleControlFrame(frame(a,22,{todos:null}));
    await tick();
    assert.equal(service.list.getSnapshot().byId[b].retainedBy.mainView,1);
    assert.equal(service.list.getSnapshot().byId[a].retainedBy.mainView,undefined);
    assert.deepEqual(received,[todos]);
    second.release();
  });
});

test('per-key gaps, overlapping reads, lineage, catalog removal and a new host generation preserve native order', async () => {
  await compare(async ({ service }) => {
    const list = () => service.list.getSnapshot();
    const send = async f => { service.handleControlFrame(f); await tick(); };
    await send(frame(a,18,{todos:[1]}));
    await send(frame(a,9,{todos:[2],title:'earlier title'}));
    await send(frame(a,18,{todos:[]}));
    assert.deepEqual(list().byId[a].projectionValues.todos,[1]);
    assert.equal(list().byId[a].title,'earlier title');
    await send(reset(a,12,{ sessionListMetadata:{blank:false,lastPromptAt:1800000000000} }));
    assert.equal(list().byId[a].title,undefined);
    assert.deepEqual(list().byId[a].projectionValues.todos,[1]);
    assert.equal(list().byId[a].updatedAt,1800000000000);
    // Read two different dirty cuts before the service gets a notification.
    service.handleControlFrame(frame(b,1,{todos:[3]}));
    assert.deepEqual(service.manager.getListSnapshot().items[1].projectionValues.todos,[3]);
    service.handleControlFrame(frame(c,2,{todos:[4]}));
    await tick();
    assert.deepEqual(list().byId[b].projectionValues.todos,[3]);
    assert.deepEqual(list().byId[c].projectionValues.todos,[4]);
    await send(frame(a,25,{subagentCatalog:[{id:d,label:'child',mode:'local'}]}));
    const ref = select(service,d);
    await ref.ready;
    await send(frame(d,4,{title:'worker'}));
    await send(frame(a,26,{subagentCatalog:[]}));
    await send(frame(b,33,{sessionStats:{steps:1}}));
    assert.equal(list().byId[d].retainedBy.mainView,1);
    ref.release();
    assert.equal(list().byId[d],undefined);
    service.handleSessionAdded({...rows(4)[3],origin:'subagent',parentSessionId:a});
    await tick();
    assert.deepEqual(list().ids,[a,d,b,c]);
    const stale = Promise.withResolvers();
    service.manager.remote.session.list = () => stale.promise;
    const oldPull = service.refresh();
    service.manager.remote.session.list = async () => ({ ok:true,value:{items:rows(3)} });
    service.handleConnected();
    service.handleSessionRemoved(b);
    service.handleSessionActivity(c,1800000000001);
    service.handleSessionStatus(c,true);
    await service.refresh();
    stale.resolve({ok:true,value:{items:rows(4)}});
    await oldPull;
    await send(frame(a,1,{todos:[5]}));
    assert.deepEqual(list().ids,[a,c]);
    assert.deepEqual(list().byId[a].projectionValues.todos,[5]);
    assert.equal(list().byId[c].running,true);
    assert.equal(list().byId[c].updatedAt,1800000000001);
  });
});

test('reentrant listeners see ordered snapshots, release and shutdown fence pending updates', async () => {
  await compare(async ({ service, close }) => {
    const received = [];
    const detach = service.list.subscribe(() => {
      const state = service.list.getSnapshot();
      received.push(state);
      if (received.length === 1) service.handleControlFrame(frame(b,10,{todos:[2]}));
    });
    service.handleControlFrame(frame(a,11,{todos:[1]}));
    await tick();
    assert.equal(received.length,2);
    assert.equal(received[0].byId[b].projectionValues.todos,undefined);
    assert.deepEqual(received[1].byId[b].projectionValues.todos,[2]);
    detach();
    const deferred = Promise.withResolvers();
    service.manager.remote.session.projections = () => deferred.promise;
    const read = service.refreshProjections(b);
    await tick();
    assert.equal(service.list.getSnapshot().projectionsBySession[b].state,'loading');
    service.handleSessionRemoved(b);
    deferred.resolve({ok:true,value:{kind:'sequenced',asOfSeq:50,values:{title:'obsolete'}}});
    await read;
    await tick();
    const before = service.list.getSnapshot();
    assert.equal(before.byId[b],undefined);
    service.handleControlFrame(frame(a,12,{todos:null}));
    await close();
    await tick();
    assert.equal(service.list.getSnapshot(),before);
    assert.equal(received.length,2);
  });
});
