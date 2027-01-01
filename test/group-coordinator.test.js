import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { groupCoordinator } from '../src/group-coordinator.js';
import { openGroupStore } from '../src/group-store.js';
import { parseGroupRequest } from '../src/group-route.js';

function setup(t) {
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'qc-channel-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const deliveries=[], stopped=[];
  const owners=new Map([['a','one'],['b','one'],['c','one'],['d','one'],['outside','two']]);
  const host={
    store:openGroupStore(join(dir,'home')), sessions:wid=>[...owners].filter(([,w])=>w===wid)
      .map(([sessionId])=>({sessionId,status:'idle'})),
    owner:id=>owners.get(id),valid:wid=>['one','two'].includes(wid),models:()=>[],
    deliver:(id,prompt,key,meta)=>deliveries.push({id,prompt,key,meta}),
    abort:({root})=>stopped.push(root),draining:()=>false,mayRelay:()=>true,inTurn:()=>false,
  };
  const service=groupCoordinator(host);
  const call=(action,fields={})=>service.handle({action,workspaceId:'one',...fields});
  return {...service,owners,host,deliveries,stopped,call,send:text=>call('post',{text})};
}

test('strict group inputs reject ambiguous, duplicated, oversized and forged sender fields',()=>{
  for (const raw of [
    '{"workspaceId":"one","action":"stop","act\\u0069on":"snapshot"}',
    '{"workspaceId":"one","action":"post","text":"ok","sessionId":"a"}',
    '{"workspaceId":"one","action":"post","text":{}}',
    '{"workspaceId":"one","action":"constructor"}',
    '{"workspaceId":"one","action":"lead","sessionId":"a","sessionId":"b"}',
    '{"workspaceId":"one","action":"lead","sessionId":"../../a"}',
    '{"workspaceId":"one","action":"post","text":"hello","recipients":["a"]}',
    '{"workspaceId":"one","action":"post","text":"hello","routing":"bad"}',
    JSON.stringify({action:'post',workspaceId:'one',text:'é'.repeat(8500)}),
  ]) assert.throws(()=>parseGroupRequest(raw),{code:'invalid'});
  const exact={action:'post',workspaceId:'one',text:'@Atlas "review": "\u00e9"'};
  assert.deepEqual(parseGroupRequest(JSON.stringify(exact)),exact);
});

test('project dispatch isolates identities, deduplicates mentions and serializes two roots at the same desk',async t=>{
  const {deliveries,call,bridge,send,busy}=setup(t);
  await assert.rejects(send('@missing help'),{code:'unknown_mention'});
  const first=await send('@Atlas, @Nova @NOVA work on tests');
  assert.deepEqual(deliveries.map(d=>d.id),['a','b']);
  assert.match(deliveries[0].prompt,/separate files/);
  const root=first.messages[0].root;
  assert.equal((await bridge.post('outside',{root,text:'spoof'})).ok,false);
  await send('@Atlas more');
  assert.equal(deliveries.length,2);
  await bridge.finished('a',{root,status:'completed',text:'First.'});
  assert.deepEqual(deliveries.map(d=>d.id),['a','b','a']);
  assert.notEqual(root,deliveries.at(-1).key);
  await bridge.finished('a',{root,status:'completed',text:'Late.'});
  assert(busy('one','a'));
  const transcript=(await call('snapshot')).messages;
  assert.equal(transcript.at(-1).text,'First.');
  assert.equal((await bridge.history('outside',{})).messages.length,0);
  assert.deepEqual((await bridge.history('a',{before:3,limit:1})).messages,[transcript[1]]);
});

test('the lead stays selected while busy, and stale previews cannot silently redirect a draft',async t=>{
  const {call,send,bridge,deliveries,owners,host}=setup(t);
  const first=await call('snapshot');
  assert.equal(first.leadSessionId,'a');
  const group=await send('work with @Nova to improve the project further!');
  assert.deepEqual(group.messages[0].recipients,['Atlas']);
  assert.deepEqual(deliveries.map(item=>item.id),['a']);
  assert.match(deliveries[0].prompt,/"assigned":\["Atlas"\]/);
  const root=group.messages[0].root;
  assert.equal((await bridge.post('a',{root,replyTo:group.messages[0].seq,text:'@Nova too early'})).ok,false);
  assert.deepEqual(await bridge.post('a',{root,replyTo:group.messages[0].seq,text:'I’ll coordinate with @Nova.'}),
    {ok:true,delivered:0});
  assert.equal(deliveries.length,1,'a reply naming a collaborator is not a handoff');
  await send('follow up');
  assert.equal(deliveries.length,1,'a busy lead queues the next message');
  await bridge.finished('a',{root,status:'completed',text:'Finished'});
  assert.deepEqual(deliveries.map(d=>d.id),['a','a']);
  assert.equal((await call('snapshot')).routing,first.routing);
  const changed=await call('lead',{sessionId:'b',routing:first.routing});
  assert.equal(changed.leadSessionId,'b');
  await assert.rejects(call('post',{text:'not sent',routing:first.routing}),{code:'routing_changed'});
  await assert.rejects(call('lead',{sessionId:'outside'}),{code:'routing_changed'});
  assert.deepEqual((await call('snapshot')).messages,changed.messages);
  const second=await send('work with @Atlas');
  assert.deepEqual(second.messages.at(-1).recipients,['Nova']);
  assert.equal(deliveries.at(-1).id,'b');
  const direct=await send('@Pulse ask @Nova');
  assert.deepEqual(direct.messages.at(-1).recipients,['Pulse']);
  assert.equal(deliveries.at(-1).id,'c');
  assert.equal(direct.leadSessionId,'b');
  await call('stop');
  owners.delete('b');
  assert.equal((await call('snapshot')).leadSessionId,'a');
  await assert.rejects(call('lead',{sessionId:'b'}),{code:'routing_changed'});
  owners.set('b','one');
  assert.equal((await call('snapshot')).leadSessionId,'b');
  assert.deepEqual((await host.store.read('two')).members,[]);
});

test('fanout, scoped cancellation and late replies never restart pending work',async t=>{
  const {deliveries,call,bridge,send,stopped,busy}=setup(t);
  const all=await send('@all report');
  assert.equal(deliveries.length,3);
  assert(busy('one','d'));
  await call('post',{workspaceId:'two',text:'hello'});
  assert.equal(deliveries.length,4);
  const root=all.messages[0].root;
  await call('stop');
  assert.deepEqual(stopped,[root]);
  assert.equal(busy('one'),false);
  assert.equal(busy('two'),true);
  assert.equal((await bridge.post('a',{root,text:'@Nova again'})).ok,false);
  await bridge.finished('a',{root,status:'completed',text:'after stop'});
  assert.doesNotMatch(JSON.stringify((await call('snapshot')).messages),/after stop|again/);
  assert.equal(deliveries.length,4);
});

test('a handoff chain has a single runtime root and a visible hard limit',async t=>{
  const {deliveries,call,bridge,send}=setup(t);
  const root=(await send('@Atlas start')).messages[0].root;
  for (let i=0;i<8;i++) {
    const [id,target]=i%2 ? ['b','Atlas'] : ['a','Nova'];
    assert.deepEqual(await bridge.post(id,{root,text:'@'+target+' take over'}),{ok:true,delivered:1});
    await bridge.finished(id,{root,status:'completed',text:''});
  }
  assert.deepEqual(deliveries.map(item=>item.id),['a','b','a','b','a','b','a','b','a']);
  assert.deepEqual(deliveries.map(item=>item.meta.from),[null,'a','b','a','b','a','b','a','b']);
  const denied=await bridge.post('a',{root,text:'@Nova again'});
  assert.equal(denied.ok,false);
  const messages=(await call('snapshot')).messages;
  assert(messages.every(m=>m.root===root));
  assert.equal(messages.at(-1).kind,'status');
  assert.match(messages.at(-1).text,/limit reached/);
});

test('three reviewers can each return four rounds on one root, then only the owner can renew',async t=>{
  const {deliveries,call,bridge,send}=setup(t);
  const root=(await send('debate')).messages[0].root;
  for (let i=0;i<4;i++) {
    assert.equal((await bridge.post('a',{root,text:'@all discuss'})).delivered,3);
    await bridge.finished('a',{root,status:'completed'});
    for (const id of ['b','c','d']) {
      assert.equal((await bridge.post(id,{root,text:'@Atlas finding'})).delivered,1);
      await bridge.finished(id,{root,status:'completed'});
    }
    // Drain two incoming reports, then have Atlas start the next round
    // from the third report's turn, carrying the original root and depth.
    for (let j=0;j<2;j++) await bridge.finished('a',{root,status:'completed'});
  }
  assert.match((await bridge.post('a',{root,text:'@Nova more'})).error,/continue/);
  assert.equal((await call('snapshot')).messages.filter(m=>m.kind==='handoff').length,16);
  assert.equal(deliveries.filter(m=>m.meta.from==='a').length,12);
  assert.equal(deliveries.filter(m=>m.id==='a' && m.meta.from).length,12);
  assert.equal(deliveries.length,25);
  await bridge.finished('a',{root,status:'completed',text:'Combined plan.'});
  assert.equal((await call('snapshot')).messages.at(-1).text,'Combined plan.');
  await call('stop');
  const next=(await send('continue')).messages.at(-1).root;
  assert.notEqual(next,root);
  assert.equal((await bridge.post('a',{root:next,text:'@Nova continue'})).delivered,1);
});

test('all recipients share six creations, with no authority from a peer or cancelled request',async t=>{
  const {host,owners,call,bridge,send}=setup(t);
  const key=(await send('@Atlas @Nova build a team')).messages[0].root;
  host.inTurn=()=>true;
  host.authority=()=>({level:1});
  host.create=async(wid,fields)=>{owners.set(fields.handle,wid);return fields.handle;};
  host.selection=()=>({provider:'opencode-go',model:'flash'});
  host.sync=async()=>{};
  const add=(id,handle)=>bridge.createAgent(id,{handle},{key,live:()=>true});
  assert.match((await add('a','TooSoon')).error,/owner/);
  for (const id of ['a','b']) await bridge.post(id,{root:key,replyTo:1,text:'I’ll create teammates.'});
  assert.match((await add('a','@NOva')).error,/taken/);
  assert.match((await add('a','System')).error,/taken/);
  assert.match((await add('a','bad.')).error,/unique/);
  assert.match((await add('a','sk-1234567890123456')).error,/unique/);
  const results=await Promise.all(Array.from({length:7},(_,i)=>add(i%2?'a':'b','@Bee'+i)));
  assert.equal(results[0].handle,'@Bee0');
  assert.match(results.at(-1).error,/Six agents/);
  assert.equal((await call('snapshot')).messages.filter(m=>m.text.includes('joined the group')).length,6);
  assert.equal((await bridge.post('a',{root:key,text:'@Bee0 check'})).delivered,1);
  assert.match((await add('Bee0','Peer')).error,/owner/);
  await call('stop');
  assert.match((await add('a','Late')).error,/owner/);
});

test('private shares require an attributed direct turn and peer wakes respect native restrictions',async t=>{
  const {deliveries,host,bridge,call,owners}=setup(t);
  await call('snapshot');
  const turn={};
  const input={root:null,text:'please check',to:['Nova']};
  assert.equal((await bridge.post('a',input)).ok,false);
  host.mayRelay=()=>false;
  assert.equal((await bridge.postDirect('a',input,turn)).ok,false);
  assert.equal(deliveries.length,0);
  host.mayRelay=()=>true;
  assert.equal((await bridge.postDirect('a',input,turn)).ok,true);
  assert.equal(deliveries[0].id,'b');
  owners.delete('a');
  assert.equal(await bridge.context('a'),null);
  assert.equal((await bridge.postDirect('a',input,turn)).ok,false);
});

test('two racing Add commands cannot create two agents with the same handle',async t=>{
  const {call,host,owners}=setup(t);
  let count=0;
  host.create=async wid=>{ const id='new-'+ ++count; owners.set(id,wid); return id; };
  host.sync=async()=>{};
  const fields={name:'Tester',role:'QA',model:null,provider:null,effort:null};
  const result=await Promise.allSettled(['Tester','tester'].map(handle=>call('add',{...fields,handle})));
  assert.equal(count,1);
  assert.equal(result[1].reason.code,'duplicate_handle');
  assert.equal(result[0].value.members.at(-1).handle,'Tester');
});
