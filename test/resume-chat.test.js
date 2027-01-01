import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { harness } from '../scripts/harness.js';
import { mountResumeChat } from '../scripts/resume-chat.js';
import { createResume } from '../src/ui/resume-chat.js';

const key = 'orbit.resume.v1';
function storage() {
  const data = new Map();
  return {
    getItem:k => data.get(k) ?? null,
    setItem:(k,v) => data.set(k,v),
    removeItem:k => data.delete(k),
  };
}
function source(value) {
  const listeners = new Set();
  return {
    getSnapshot:() => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { value = next; for (const fn of [...listeners]) fn(); },
  };
}
function tab(store = storage(), {login = 'a'.repeat(32), enabled = true, phase = 'ready'} = {}) {
  const page = Object.assign(new EventTarget(), {
    sessionStorage:store,
    document:{querySelector:selector => ({
      'meta[name="orbit-remote"][content="on"]':enabled,
      'meta[name="orbit-scope"]':{content:login},
    })[selector]},
    location:{pathname:'/', hash:'', search:''},
  });
  const ids = ['A','B'];
  const sessions = source({phase, ids, byId:{A:{id:'A'}, B:{id:'B',blank:true}}});
  const spaces = source({phase:'ready', archivedSessionIds:[], items:[
    {workspaceId:'one',sessionIds:['A']}, {workspaceId:'two',sessionIds:['B']},
  ]});
  const access = new Map(), disposers = [];
  const ctx = {
    sessions:{list:sessions}, workspaces:{list:spaces},
    effect:setup => disposers.push(setup()),
    remoteAccess:{source(kind,id,action) {
      assert.equal(kind,'session');
      const k = id + action;
      if (!access.has(k)) access.set(k, source(true));
      return access.get(k);
    }},
  };
  const resume = createResume(ctx, page);
  function open(sessionId, initial = '') {
    const state = source({phase:'plain', draft:initial, draftRev:0, attachmentIds:[]});
    const shell = {
      state,
      get snapshot() { return state.getSnapshot(); },
      setDraft(text, extra = {}) {
        this.draftSnapshot = {text, references:[], ...extra};
        state.set({...this.snapshot, draft:text, draftRev:this.snapshot.draftRev + 1});
      },
      phase(phase) { state.set({...this.snapshot, phase}); },
      submit() { assert.fail('restoration must never send'); },
    };
    resume.bind({sessionId,ctx}, shell);
    return shell;
  }
  return {ctx, page, store, sessions, spaces, resume, open, close:() => disposers.reverse().forEach(fn => fn()),
    deny:(id,action) => ctx.remoteAccess.source('session',id,action).set(false)};
}

test('only opt in with both remote mode and a valid device scope', () => {
  for (const options of [{enabled:false},{login:''},{login:'untrusted'}])
    assert.equal(tab(undefined, options).resume, undefined);
});

test('reload preserves the last blank or existing chat and isolates unsent text by workspace', () => {
  const a = tab();
  a.resume.select('A');
  a.open('A').setDraft('  first\nline two  ');
  a.resume.select('B');
  a.open('B').setDraft('still typing');
  a.close();
  const b = tab(a.store, {phase:'pending'});
  assert.deepEqual(b.resume.restore(), {});
  b.sessions.set({...b.sessions.getSnapshot(), phase:'ready'});
  assert.deepEqual(b.resume.restore(), {sessionId:'B'});
  assert.equal(b.open('B').snapshot.draft, 'still typing');
  assert.equal(b.open('A').snapshot.draft, '  first\nline two  ');
  assert.equal(b.open('A','explicit content').snapshot.draft, 'explicit content');
  for (const location of [{search:'?session=A'}, {hash:'#A'}, {pathname:'/projects/one'}]) {
    b.page.location = {pathname:'/', ...location};
    assert.deepEqual(b.resume.restore(), {});
  }
  b.page.location = {pathname:'/'};
  b.resume.select('A');
  b.close();
  assert.deepEqual(tab(a.store).resume.restore(), {sessionId:'A'});
  assert.deepEqual(tab().resume.restore(), {});
});

test('wait for host membership and forget a removed, migrated, moved or archived session', () => {
  for (const invalidate of [
    t => t.sessions.set({...t.sessions.getSnapshot(), ids:[]}),
    t => t.sessions.set({...t.sessions.getSnapshot(), byId:{A:{id:'A',formatStatus:'migration-required'}}}),
    t => t.spaces.set({...t.spaces.getSnapshot(), items:[{workspaceId:'two',sessionIds:['A']}]}),
    t => t.spaces.set({...t.spaces.getSnapshot(), archivedSessionIds:['A']}),
    t => t.deny('A','session/observeState'),
  ]) {
    const t = tab(), initial = t.spaces.getSnapshot();
    t.spaces.set({...initial, items:[]});
    t.resume.select('A');
    assert.deepEqual(t.resume.restore(), {});
    t.spaces.set(initial);
    assert.deepEqual(t.resume.restore(), {sessionId:'A'});
    t.open('A').setDraft('unfinished');
    invalidate(t);
    assert.equal(t.store.getItem(key), null);
    assert.deepEqual(t.resume.restore(), {});
  }
});

test('sign-out, a new login and revoked prompt permission cannot expose an earlier draft', () => {
  const t = tab();
  t.resume.select('A');
  const shell = t.open('A');
  shell.setDraft('before revocation');
  t.deny('A','session/prompt');
  shell.setDraft('after revocation');
  assert.doesNotMatch(t.store.getItem(key), /revocation/);
  t.resume.select('B');
  const other = t.open('B');
  other.setDraft('new text');
  t.page.dispatchEvent(new Event('orbit:signout'));
  other.setDraft('later edit');
  t.resume.select('B');
  assert.equal(t.store.getItem(key), null);
  const next = tab();
  next.resume.select('A');
  next.open('A').setDraft('earlier login');
  next.close();
  const changed = tab(next.store, {login:'b'.repeat(32)});
  assert.deepEqual(changed.resume.restore(), {});
  assert.equal(changed.open('A').snapshot.draft, '');
  assert.equal(next.store.getItem(key), null);
});

test('clear on submission before acknowledgment, on deletion, and after storage failure', () => {
  const t = tab();
  t.resume.select('A');
  const shell = t.open('A');
  shell.setDraft('to send');
  assert.match(t.store.getItem(key), /to send/);
  shell.phase('sending');
  assert.doesNotMatch(t.store.getItem(key), /to send/);
  shell.phase('plain');
  assert.match(t.store.getItem(key), /to send/,'a refused submit retains the editable text');
  shell.phase('sending');
  shell.setDraft('');
  shell.phase('plain');
  assert.doesNotMatch(t.store.getItem(key), /to send/,'a committed send cannot resurrect the draft');
  shell.setDraft('fresh');
  assert.match(t.store.getItem(key), /fresh/);
  shell.setDraft('');
  assert.doesNotMatch(t.store.getItem(key), /fresh/);
  shell.setDraft('older');
  t.store.setItem = () => { throw Error('quota'); };
  shell.phase('sending');
  assert.equal(t.store.getItem(key), null);
  t.store.getItem = () => { throw Error('disabled'); };
  assert.deepEqual(tab(t.store).resume.restore(), {});
});

test('skip commands, likely credentials, references, quotes and attachments', () => {
  const t = tab();
  t.resume.select('A');
  const shell = t.open('A');
  assert(!t.resume.keep(shell));
  for (const text of [' /login abc','dsh login','qomposerchat auth login','orbit-code login',
    'https://example.test/?token=abc','Authorization: Bearer xyz',
    'api_key=abc', 'sk-example', 'password: value', 'x'.repeat(16385)]) {
    shell.setDraft('previous');
    shell.setDraft(text);
    assert.equal(t.resume.hasInput(),true,'unsaved content still blocks an automatic reload');
    assert(t.resume.keep(shell),'an excluded editor remains in memory when leaving the session');
    assert.deepEqual(JSON.parse(t.store.getItem(key)).entries,[{sessionId:'A',workspaceId:'one'}]);
  }
  for (const extra of [{command:{}},{references:[{path:'file'}]}, {quotes:[{text:'quote'}]}]) {
    shell.setDraft('rich content',extra);
    assert.doesNotMatch(t.store.getItem(key), /rich content|file|quote/);
  }
  shell.state.set({...shell.snapshot,attachmentIds:['file-id']});
  shell.setDraft('plain');
  assert.deepEqual(JSON.parse(t.store.getItem(key)).entries,[{sessionId:'A',workspaceId:'one',text:'plain'}]);
});

test('the editor hold follows rich drafts without persisting them or marking sent input dirty',()=>{
  const a=tab();
  a.resume.select('A');
  const editor=a.open('A');
  editor.setDraft('',{quotes:[{text:'private quote'}]});
  a.resume.select('B');
  assert(a.resume.keep(editor));
  assert(a.resume.hasInput());
  assert(!a.store.getItem(key)?.includes('private quote'));
  editor.setDraft('');
  assert(!a.resume.keep(editor));
  assert(!a.resume.hasInput());
  editor.setDraft('password instructions');
  a.page.dispatchEvent(new Event('orbit:signout'));
  assert(!a.resume.keep(editor));
});

test('both pinned factories accept the transforms once and keep the off-mode readers', () => {
  for (const pkg of ['workspace','conversation']) {
    const file = 'node_modules/@deepseek-ai/dsh-client-ui-' + pkg + '/lib/client.js';
    const raw = readFileSync(join(harness().root,file),'utf8');
    const patch = src => mountResumeChat(file,src,undefined,() => 'const OrbitResume={};');
    const result = patch(raw);
    new Script(result);
    assert.throws(() => patch(result), /resume anchor/);
    if (pkg === 'workspace') {
      assert.match(result,/this\.orbitResume\.restore\(\):this\.selection\.getSnapshot\(\)/);
      assert.match(result,/this\.orbitNavigated\|\|initial/);
    } else {
      assert.match(result,/resume\.bind\(binding,shell\);else shell\.setDraft\(readConversationDraft/);
      assert.match(result,/if\(!orbitResume\)d\.draft=text/);
    }
  }
});

test('the pinned navigation waits for readiness and yields to an explicit project switch', async () => {
  const file = 'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js';
  const raw = readFileSync(join(harness().root,file),'utf8');
  const patched = mountResumeChat(file,raw,undefined,() => '');
  const body = patched.slice(patched.indexOf('var UiWorkspaceService=class'), patched.indexOf('function sessionCreateErrorOf('));
  for (const switching of [false,true]) {
    const before = tab();
    before.resume.select('A');
    before.close();
    const t = tab(before.store, {phase:'pending'});
    const opened = [];
    let controller;
    Object.assign(t.ctx.sessions, {
      retain:id => { opened.push(id); return {sessionId:id,release(){}}; },
      subagentAddress:() => undefined,
    });
    t.ctx.layout = {
      beginNavigation() { controller?.abort(); controller = new AbortController(); return controller.signal; },
      selectPanel() { controller?.abort(); },
    };
    t.ctx.uiSession = {};
    const Native = new Script(body + '\nUiWorkspaceService').runInNewContext({
      AbortController, AbortSignal, OrbitResume:{scope:() => true, createResume:() => t.resume},
      _deepseek_ai_cordis:{Service:class { constructor(ctx) { this.ctx = ctx; } }},
      _deepseek_ai_dsh_client_store:{createSnapshotStore(value,options) {
        assert.equal(options,undefined);
        return source(value);
      }},
      RecentSessionViews:class { start() { return () => {}; } show() {} },
    });
    const nav = new Native(t.ctx,{},t.ctx.workspaces,t.ctx.sessions);
    nav.connectBlank = async () => 'B';
    const pending = switching && nav.openWorkspace('two');
    assert.deepEqual(opened, []);
    t.sessions.set({...t.sessions.getSnapshot(),phase:'ready'});
    await pending;
    assert.deepEqual(opened, switching ? ['B'] : ['A']);
    assert.deepEqual(t.resume.restore(), {sessionId:opened[0]});
    t.close();
  }
});
