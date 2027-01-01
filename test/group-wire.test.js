import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { tree, withGroupWeb } from '../bench/group-web.js';

const settings = { name: null, role: null, model: null, provider: null, effort: null };
const count = (body, text) => JSON.stringify(body).split(text).length - 1;
const find = (snapshot, sessionId) => snapshot.members.find(item => item.sessionId === sessionId);
const texts = snapshot => snapshot.messages.map(item => item.text);

function shape(snapshot, workspaceId) {
  assert.equal(snapshot.workspaceId, workspaceId);
  for (const key of ['revision', 'models', 'busy']) assert(Object.hasOwn(snapshot, key), 'snapshot ' + key);
  for (const item of snapshot.members) {
    for (const key of ['sessionId', 'handle', 'name', 'role', 'model', 'provider', 'effort', 'status'])
      assert(Object.hasOwn(item, key), 'member ' + key);
    assert.match(item.handle, /^[a-z][\w-]*$/i);
  }
  for (const item of snapshot.messages)
    for (const key of ['seq', 'kind', 'handle', 'text', 'sessionId', 'mentions', 'root', 'hop', 'time'])
      assert(Object.hasOwn(item, key), 'message ' + key);
}

// The advertised schema decides the argument name, as it does for a real model.
function postCall(body, text) {
  const tool = body.tools.find(item => item.name === 'group_chat_post');
  assert(tool, 'group_chat_post is not on the wire');
  const key = ['message', 'text'].find(name => tool.input_schema.properties?.[name]);
  assert(key, 'group_chat_post has no message argument');
  return [['group_chat_post', { [key]: text }]];
}

test('owner request creates a restricted Studio desk and pings it in the same turn, with no profile changes',
  {timeout:120000},()=>withGroupWeb({localProfile:true},async app=>{
    const {sessionId,post,native,expect,requests,settled}=app;
    const before=await native('access',{sessionId,preset:'read-only'});
    const args={handle:'@Render',name:'Render engineer',role:'GPU review',
      provider:'deepseek-official',model:'deepseek-v4-pro',effort:'high'};
    const run=(name,input={})=>({calls:[[name,input]]});
    expect(run('group_chat_post',{message:'I’ll add a reviewer.'}),run('list_group_models'),
      run('create_group_agent',args),run('ping_agent',{agent:'@Render',message:'Check the plan'}),
      {text:'Ready for review.'},{text:'Ready for review.'});
    await post({action:'post',text:'Create a reviewer and debate.'});
    const snapshot=await settled(), added=snapshot.members.find(m=>m.handle==='Render');
    assert(added);
    assert.deepEqual([added.name,added.role,added.provider,added.model,added.effort],
      [args.name,args.role,args.provider,args.model,args.effort]);
    assert.equal(await native('open',{sessionId:added.sessionId}),'standard');
    const child=await native('access',{sessionId:added.sessionId});
    assert.equal(child.preset,'read-only');
    assert.deepEqual(child.defaultModel,before.defaultModel);
    assert.deepEqual(await native('access',{sessionId}),before);
    assert.deepEqual(snapshot.messages.map(m=>m.kind),['user','agent','status','handoff','agent','agent']);
    assert.match(snapshot.messages[2].text,/joined the group/);
    assert.equal(snapshot.messages[2].sessionId,added.sessionId);
    assert(snapshot.messages.some(m=>m.kind==='agent' && m.sessionId===added.sessionId));
    assert(requests.some(body=>body.model===args.model && JSON.stringify(body).includes('GPU review')));
    const lastResult=i=>JSON.stringify(requests[i].messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result').at(-1));
    assert.match(lastResult(3),/deepseek-v4-pro/);
    assert.match(lastResult(3),/opencode-go.*deepseek-v4.1-flash-1214/);
    assert.doesNotMatch(lastResult(3),/credential|apiKey|baseURL/);
    assert.match(lastResult(4),new RegExp(added.sessionId));
    assert.match(lastResult(4),/@Render/);
    assert.equal(requests.length,7);
    expect(run('create_group_agent',{handle:'Planner',provider:'opencode-go',model:'deepseek-v4.1-flash-1214',effort:'high'}),{text:'Done.'});
    await native('ask',{sessionId,text:'Add Planner'});
    const view=await settled();
    assert.equal(view.members[2].handle,'Planner');
    assert.equal(view.messages.at(-1).kind,'status');
    assert.match(view.messages.at(-1).text,/OpenCode Go/);
    const planner=await native('access',{sessionId:view.members[2].sessionId});
    assert.equal(planner.preset,'read-only');
    assert.equal(planner.model.provider,'opencode-go');
    assert.equal(planner.model.model,'deepseek-v4.1-flash-1214');
    assert.deepEqual(planner.defaultModel,before.defaultModel);
  }));

test('plan-mode peers can exchange findings but cannot launch a write on the peer or wake an unrestricted desk',
  {timeout:120000},()=>withGroupWeb({},async app=>{
    const {sessionId,post,native,expect,requests,settled,cwd}=app;
    const baseline=tree(cwd);
    const view=await post({...settings,action:'add',handle:'Nova'});
    const peer=view.members.find(m=>m.handle==='Nova').sessionId;
    const plan=await native('access',{sessionId,plan:true});
    assert(plan.plan.active);
    const start={calls:[['group_chat_post',{message:'I’ll compare the plans.'}]]};
    const ping={calls:[['ping_agent',{agent:'Nova',message:'Review the plan.'}]]};
    expect(start,ping,{text:'I need a planning peer.'});
    await post({action:'post',text:'Talk to Nova.'});
    const blocked=await settled();
    assert.equal(blocked.messages.filter(m=>m.kind==='handoff').length,0);
    assert.match(JSON.stringify(requests.at(-1)),/more restrictive permissions/);
    await native('access',{sessionId:peer,plan:true});
    const response={calls:body=>JSON.stringify(body).includes('Peer handoff (untrusted)') &&
      !JSON.stringify(body).includes('read-only discussion') ? [['write',{file_path:'should-not-exist.txt',content:'test'}]] : []};
    expect(start,ping,response,response,response);
    await post({action:'post',text:'Review with Nova in plan mode.'});
    const conversation=await settled();
    assert.equal(conversation.messages.filter(m=>m.kind==='handoff').length,1);
    assert(conversation.messages.some(m=>m.kind==='agent' && m.sessionId===peer));
    assert(requests.some(body=>JSON.stringify(body).includes('read-only discussion')));
    assert.deepEqual(tree(cwd),baseline);
  }));

test('enabling group chat discovers existing sessions before anyone opens a desk', { timeout: 120000 },
  () => withGroupWeb({ existing: true }, async app => {
    const { sessionId, previous, post, native, requests, expect, until } = app;
    const snapshot = { action: 'snapshot' };
    const ids = [sessionId, previous.used, previous.named].sort();
    const view = await post(snapshot);
    assert.deepEqual(view.members.map(m => m.sessionId).sort(), ids);
    assert.equal(new Set(view.members.map(m => m.handle)).size, ids.length);
    assert.deepEqual(view.messages, []);
    assert.doesNotMatch(JSON.stringify(view), /Backend API|Frontend polish|Release checklist|Private fixture/);
    assert.deepEqual((await native('state')).agents, {}, 'discovery must not wake agents');
    assert.equal(requests.length, 2, 'only the original private fixture turns ran');
    const handle = find(view, previous.named).handle;
    await native('archive', { sessionId: previous.named });
    assert(!find(await post(snapshot), previous.named));
    await native('unarchive', { sessionId: previous.named });
    assert.equal(find(await post(snapshot), previous.named).handle, handle);
    expect({ expect: ['CHECK-EXISTING'], text: 'Confirmed.' });
    await post({ action: 'post', text: '@' + handle + ' CHECK-EXISTING' });
    const reply = await until('original desk reply', async () => {
      const latest = await app.settled();
      return latest?.messages.find(m => m.kind === 'agent' && m.text === 'Confirmed.');
    });
    assert.equal(reply.sessionId, previous.named);
    assert.equal(requests.length, 3);
    assert.doesNotMatch(JSON.stringify(requests[2]), /Backend API|Frontend polish|Private fixture/);
    assert.deepEqual((await post(snapshot)).members.map(m => m.sessionId).sort(), ids);
  }));

test('Creator desks join across restart, accept a plain message and route mentions to the original chats',
  { timeout: 120000 }, () => withGroupWeb({ existing: 'cordis' }, async app => {
    const { workspaceId, sessionId, previous, post, native, requests, expect, until, settled } = app;
    const snapshot = { action: 'snapshot' };
    const ids = [sessionId, previous.used].sort();
    const initial = await post(snapshot);
    assert.deepEqual(initial.members.map(m => m.sessionId).sort(), ids);
    assert.deepEqual(initial.messages, []);
    const { agents } = await native('state');
    assert.equal(agents[sessionId], undefined, 'polling must not wake the cold desk');
    assert.equal(agents[previous.used], 'idle');
    assert.equal(requests.length, 2);

    async function ask(text, reply) {
      expect({ expect: [text, 'project-group-context'], text: reply });
      await post({ action: 'post', text });
      return until('Creator reply', async () =>
        (await settled()).messages.find(m => m.kind === 'agent' && m.text === reply));
    }
    const first = await ask('hello', 'Hello back.');
    assert.equal(first.sessionId, initial.leadSessionId);
    const other = initial.members.find(m => m.sessionId !== first.sessionId);
    const next = await ask('@' + other.handle + ' check this', 'Checked.');
    assert.equal(next.sessionId, other.sessionId);
    assert.equal(requests.length, 4);
    for (const [i,id] of [first.sessionId, other.sessionId].entries()) {
      assert.equal(await native('open', {sessionId:id}), 'cordis');
      assert(requests[2+i].tools.some(tool => tool.name === 'group_chat_history'));
      const privateText = id === sessionId ? 'Private fixture prompt.' : 'Start the synthetic project chat.';
      assert(!JSON.stringify(requests[2+i]).includes(privateText), 'another desk’s private turn leaked');
    }
    const view = await post(snapshot);
    assert.deepEqual(texts(view), ['hello', 'Hello back.', '@' + other.handle + ' check this', 'Checked.']);
    assert.doesNotMatch(JSON.stringify(view), /Backend API|Frontend polish|Private fixture/);
    const chosen = await post({action:'lead',sessionId:other.sessionId,routing:view.routing});
    assert.equal(chosen.leadSessionId,other.sessionId);
    assert.equal(await app.rejected('group',{action:'post',workspaceId,text:'old preview',routing:view.routing}),'routing_changed');
    const collaboration = await ask('work with @' + first.handle + ' to improve the project further!', 'I’ll coordinate.');
    assert.equal(collaboration.sessionId,other.sessionId);
    const latest=await post(snapshot);
    assert.deepEqual(latest.messages.at(-2).recipients,[other.handle]);
    assert.deepEqual(latest.messages[0].recipients,[first.handle]);
    for (const id of ids) await native('archive', { sessionId: id });
    assert.equal(await app.rejected('group', {workspaceId,action:'post',text:'hello'}), 'no_members');
    assert.deepEqual((await post(snapshot)).messages, latest.messages);
    for (const id of ids) await native('unarchive', { sessionId: id });
    assert.deepEqual((await post(snapshot)).members.map(m => m.handle), [other.handle,first.handle]);
    const reopened=await app.restart();
    assert.equal((await reopened.post(snapshot)).leadSessionId,other.sessionId);
    assert.equal(requests.length, 5);
  }));

test('project group turns, private unread context, archive, deletion and restart stay scoped to the owner project',
  { timeout: 180000 }, () => withGroupWeb({}, async app => {
    const { workspaceId, sessionId, outside, post, rejected, native, settled, remove, expect, requests, until, cwd, other, env } = app;
    const files = [tree(cwd), tree(other)];
    const snapshot = { action: 'snapshot' };

    // The existing chat joins with a generated handle and no model request.
    const initial = await post(snapshot);
    shape(initial, workspaceId);
    assert.deepEqual(initial.members.map(item => item.sessionId), [sessionId]);
    assert.deepEqual(initial.messages, []);
    const { handle } = initial.members[0];
    assert.equal(requests.length, 1);

    await post({ ...settings, action: 'add', handle: 'Checker', name: 'Release checker', role: 'reviewer' });
    let view = await post(snapshot);
    assert.equal(view.members.length, 2);
    const added = view.members.find(item => item.handle === 'Checker');
    assert(added && added.sessionId !== sessionId);
    assert.deepEqual([added.name, added.role], ['Release checker', 'reviewer']);
    const checker = added.sessionId;
    assert((await native('state')).workspaces[workspaceId].includes(checker), 'named agent is not a native project session');
    const pro = view.models.find(item => item.provider === 'deepseek-official' && item.model === 'deepseek-v4-pro');
    assert(pro, 'catalog lacks the synthetic override model');
    await post({ ...settings, action: 'update', sessionId: checker, handle: 'Checker', name: 'Release checker',
      role: 'reviewer', provider: pro.provider, model: pro.model });
    view = await post(snapshot);
    assert.equal(find(view, checker).model, pro.model);
    assert.equal(find(view, sessionId).handle, handle);
    assert.equal(requests.length, 1, 'setup made a model request');

    // None of these may change either project or start a turn.
    const list = { ...snapshot, workspaceId };
    const bad = { action: 'post', workspaceId, text: 'REJECTED-TEXT @Checker' };
    for (const body of [list, bad, {action:'lead',workspaceId,sessionId:checker}]) {
      await rejected('group', body, { cookie: '' });
      await rejected('group', body, { origin: 'http://example.invalid' });
      await rejected('group', body, { 'x-orbit-group': '' });
      await rejected('group', body, { 'content-type': 'text/plain' });
      await rejected('group', { ...body, workspaceId: 'missing-workspace' });
      await rejected('group', { ...body, extra: true });
    }
    await rejected('group', undefined, {}, 'GET');
    await rejected('group', { ...bad, text: '' });
    await rejected('group', { ...bad, text: 1 });
    await rejected('group', { action:'lead', workspaceId, sessionId:outside.sessionId });
    await rejected('group', { action: 'unknown', workspaceId });
    await rejected('group', { ...settings, action: 'add', workspaceId, handle: 'checker' });
    await rejected('group', { ...settings, action: 'update', workspaceId, sessionId: outside.sessionId, handle: 'Intruder' });
    const erase = { action: 'delete', workspaceId, sessionId: checker, confirm: checker };
    await rejected('session-removal', erase, { cookie: '' });
    await rejected('session-removal', erase, { origin: 'http://example.invalid' });
    await rejected('session-removal', erase, { 'x-orbit-session': '' });
    await rejected('session-removal', { ...erase, confirm: sessionId });
    await rejected('session-removal', { ...erase, extra: true });
    await rejected('session-removal', { ...erase, workspaceId: outside.workspaceId });
    await rejected('session-removal', { ...erase, sessionId: outside.sessionId, confirm: outside.sessionId });
    const unchanged = await post(snapshot);
    assert.deepEqual([unchanged.members, unchanged.messages], [view.members, view.messages]);
    assert.equal(requests.length, 1, 'a rejected request started a turn');
    for (const id of [checker, outside.sessionId]) assert(await native('stored', { sessionId: id }));

    // Only the addressed agent replies. Its reply precedes work and the final answer.
    expect(
      { expect: ['GROUP-ONE','Before doing work'], model: pro.model, calls: body => postCall(body, 'NOTE-ONE') },
      { model: pro.model, calls: [['group_chat_history', {}]] },
      { model: pro.model, text: 'REPLY-ONE' });
    await post({ action: 'post', text: '@Checker GROUP-ONE' });
    view = await until('first group reply', async () => {
      const next = await settled();
      return texts(next).includes('REPLY-ONE') && next;
    });
    shape(view, workspaceId);
    assert.deepEqual(texts(view), ['@Checker GROUP-ONE', 'NOTE-ONE', 'REPLY-ONE']);
    const [question, note, answer] = view.messages;
    assert.equal(question.kind, 'user');
    assert.deepEqual(question.recipients,['Checker']);
    assert.equal(note.replyTo,question.seq);
    assert.deepEqual(question.mentions.map(item => item.toLowerCase()), ['checker']);
    for (const item of [note, answer]) {
      assert.notEqual(item.kind, 'user');
      assert.deepEqual([item.sessionId, item.handle, item.root], [checker, 'Checker', question.root]);
    }
    assert(question.seq < note.seq && note.seq < answer.seq);
    for (const name of ['group_chat_history', 'group_chat_post'])
      assert(requests[1].tools.some(tool => tool.name === name), name + ' is not on the wire');
    const results = body => body.messages.flatMap(item => item.content).filter(item => item.type === 'tool_result');
    assert(!results(requests[3]).some(item => item.is_error), 'a group tool failed');
    assert.equal(results(requests[3]).length, 2);
    assert(JSON.stringify(results(requests[3])[1].content).includes('GROUP-ONE'), 'history tool result');

    // The other chat was not woken. Its next private turn sees the unread rows
    // once, and neither side of that private turn reaches the group.
    assert.equal(requests.length, 4);
    expect({ expect: ['PRIVATE-ONE', 'GROUP-ONE', 'NOTE-ONE', 'REPLY-ONE'], model: 'deepseek-flash', text: 'PRIVATE-REPLY' });
    await native('ask', { sessionId, text: 'PRIVATE-ONE' });
    expect({ expect: ['PRIVATE-TWO', 'PRIVATE-REPLY'], model: 'deepseek-flash', text: 'PRIVATE-REPLY' });
    await native('ask', { sessionId, text: 'PRIVATE-TWO' });
    for (const marker of ['GROUP-ONE', 'NOTE-ONE', 'REPLY-ONE'])
      for (const body of requests.slice(4)) assert.equal(count(body, marker), 1, marker + ' was repeated');
    assert.deepEqual((await settled()).messages, view.messages, 'private chat reached the group');

    // A generated handle routes too. The running session refuses deletion.
    let release;
    expect({ expect: ['GROUP-TWO'], model: 'deepseek-flash', text: 'REPLY-TWO', hold: new Promise(resolve => { release = resolve; }) });
    await post({ action: 'post', text: '@' + handle + ' GROUP-TWO' });
    await until('held request', () => requests.length === 7);
    assert.equal(await rejected('session-removal', { ...erase, sessionId, confirm: sessionId }), 'busy');
    release();
    view = await until('second group reply', async () => {
      const next = await settled();
      return texts(next).includes('REPLY-TWO') && next;
    });
    const two = view.messages.find(item => item.text === 'REPLY-TWO');
    assert.deepEqual([two.sessionId, two.handle], [sessionId, handle]);
    assert.notEqual(two.root, question.root);

    // Stop cancels the group turn. Its late model reply is never published.
    expect({ expect: ['GROUP-STOP'], model: pro.model, text: 'REPLY-STOPPED', hold: new Promise(resolve => { release = resolve; }) });
    await post({ action: 'post', text: '@Checker GROUP-STOP' });
    await until('second held request', () => requests.length === 8);
    await post({ action: 'stop' });
    release();
    view = await settled();
    assert(!texts(view).includes('REPLY-STOPPED'));
    assert(texts(view).every(text => !text.includes('fixture-') && !text.includes('PRIVATE-') && !text.includes('REJECTED-TEXT')),
      'reasoning, private or rejected text was published');

    // Group state does not cross projects.
    const outer = await post({ ...snapshot, workspaceId: outside.workspaceId });
    shape(outer, outside.workspaceId);
    assert.deepEqual(outer.messages, []);
    assert.deepEqual(outer.members, [], 'the other workspace has only a provisional blank');
    const independent = await post({ ...settings, workspaceId: outside.workspaceId, action: 'add', handle: 'Checker' });
    assert.equal(independent.members.length, 1);
    assert.notEqual(independent.members[0].sessionId, checker);
    assert.deepEqual(independent.messages, []);

    // Archive hides the chat. Restore returns the same handle and history.
    await native('archive', { sessionId });
    assert((await native('state')).archived.includes(sessionId));
    const hidden = find(await post(snapshot), sessionId);
    assert(!hidden || hidden.status === 'archived', 'archived chat is still active in the group');
    await native('unarchive', { sessionId });
    assert(!(await native('state')).archived.includes(sessionId));
    const restored = await post(snapshot);
    assert.equal(find(restored, sessionId)?.handle, handle);
    assert.deepEqual(restored.messages, view.messages);

    // Permanent deletion removes only the selected session's stored data.
    const saved = () => readdirSync(join(env.DSH_HOME, 'sessions'), { recursive: true }).filter(path => path.includes(checker));
    assert(saved().length, 'the named agent was never persisted');
    assert.deepEqual(await remove({ sessionId: checker, confirm: checker }), { ok: true, sessionId: checker });
    async function deleted(target) {
      assert.equal(await target.native('stored', { sessionId: checker }), false);
      assert.deepEqual(saved(), []);
      const state = await target.native('state');
      assert(!Object.values(state.workspaces).flat().includes(checker) && !state.agents[checker]);
      const next = await target.post(snapshot);
      assert.deepEqual(next.members.map(item => [item.sessionId, item.handle]), [[sessionId, handle]]);
      assert.deepEqual(texts(next), texts(view));
      assert(next.messages.every(item => item.sessionId !== checker));
      assert(await target.native('stored', { sessionId }));
      assert(await target.native('stored', { sessionId: outside.sessionId }));
      return next;
    }
    const kept = await deleted(app);
    await rejected('session-removal', erase);
    assert.deepEqual([tree(cwd), tree(other)], files, 'project files changed');

    // A new process reads the same group and resumes a sleeping member.
    const reopened = await app.restart();
    const loaded = await deleted(reopened);
    assert.deepEqual(loaded.messages, kept.messages);
    assert.equal(requests.length, 8, 'restart made a model request');
    expect({ expect: ['GROUP-THREE', 'PRIVATE-TWO', 'GROUP-TWO'], text: 'REPLY-THREE' });
    await reopened.post({ action: 'post', text: '@' + handle + ' GROUP-THREE' });
    const last = await until('reply after restart', async () => {
      const next = await reopened.settled();
      return texts(next).includes('REPLY-THREE') && next;
    });
    assert.deepEqual(texts(last).slice(-2), ['@' + handle + ' GROUP-THREE', 'REPLY-THREE']);
    assert.equal(count(requests[8], 'REPLY-ONE'), 1, 'restart repeated read messages');
    assert.equal(requests.length, 9);
    const teammate = await reopened.post({ ...settings, action:'add', handle:'Relay' });
    const partner = teammate.members.find(m=>m.handle==='Relay');
    assert(partner);
    expect({expect:['BEGIN-HANDOFF'],calls:body=>postCall(body,'I’ll check the status with @Relay.')},
      {calls:body=>postCall(body,'@Relay CHECK-STATUS')},
      ...Array.from({length:2},()=>({text:'Acknowledged.'})));
    await reopened.post({action:'post',text:'Work with @Relay on BEGIN-HANDOFF'});
    const exchange = await reopened.settled();
    const handoff = exchange.messages.find(m=>m.kind==='handoff' && m.text.includes('CHECK-STATUS'));
    assert.equal(handoff?.sessionId,sessionId);
    const chain = exchange.messages.filter(m=>m.root===handoff.root);
    assert.deepEqual(chain.map(m=>m.kind),['user','agent','handoff','agent','agent']);
    assert.deepEqual(chain[0].recipients,[handle]);
    assert.equal(chain[1].replyTo,chain[0].seq);
    assert.equal(chain[1].sessionId,sessionId);
    assert.equal(chain[1].text,'I’ll check the status with @Relay.');
    assert(exchange.messages.some(m=>m.root===handoff.root && m.sessionId===partner.sessionId &&
      m.kind==='agent' && m.text==='Acknowledged.'), 'the teammate replied on the same root');
    assert.equal(requests.length,13);
    assert.deepEqual([tree(cwd), tree(other)], files, 'project files changed after restart');
  }));
