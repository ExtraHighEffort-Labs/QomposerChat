import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Script } from 'node:vm';
import { buildSync } from 'esbuild';
import { chatStyle } from '../scripts/chat-style.js';
import { simplifyChat } from '../scripts/chat.js';
import { harness, project } from '../scripts/harness.js';
import { mountThreadDetails } from '../scripts/thread-details.js';
import * as details from '../src/ui/thread-details.js';

const file = 'node_modules/@deepseek-ai/dsh-client-ui-session-panel/lib/client.js';
const pins = JSON.parse(readFileSync(join(project, 'scripts/brand-inputs.json'), 'utf8'));
const original = readFileSync(join(harness().root, file), 'utf8').replaceAll('\r\n', '\n');
assert.equal(createHash('sha256').update(original).digest('hex'), pins[file]);
const included = new Map();
const revised = mountThreadDetails('session-panel', simplifyChat(file, original), (name, code) => included.set(name, code));

function storage(values = new Map()) {
  return {values, getItem:key => values.get(key) ?? null, setItem:(key, value) => values.set(key, value)};
}
function browser(localStorage = storage()) {
  return Object.assign(new EventTarget(), {localStorage});
}

test('section choices persist, follow other tabs and default new sections to visible', () => {
  const page = browser(), store = details.preferences(page);
  assert.equal(details.preferences(page), store, 'both bundles share one store');
  let changes = 0;
  const off = store.subscribe(() => changes++);
  store.set('orbit.git', false);
  store.set('__proto__', false);
  assert.deepEqual(details.createPreferences(browser(page.localStorage)).getSnapshot(), {'orbit.git':false});
  const event = Object.assign(new Event('storage'), {key:details.preferenceKey, newValue:'{"items":{"tests":false,"orbit.model":true}}'});
  page.dispatchEvent(event);
  assert.deepEqual(store.getSnapshot(), {tests:false});
  store.set('tests', true);
  assert.equal(page.localStorage.values.get(details.preferenceKey), '{"items":{}}');
  assert.equal(changes, 3);
  off();
  for (const bad of ['no', '[]', 'null', '{"items":4}'])
    assert.deepEqual(details.createPreferences(browser(storage(new Map([[details.preferenceKey, bad]])))).getSnapshot(), {});
  const blocked = details.createPreferences(browser({getItem() { throw Error(); }, setItem() { throw Error(); }}));
  blocked.set('subagents', false);
  assert.deepEqual(blocked.getSnapshot(), {subagents:false});
});

test('hidden sections leave the panel but stay in the menu, including native ones', () => {
  const sections = ['environment','orbit.git','background-jobs','change-requests'].map(id => ({id, label:id+' title'}));
  const ids = choices => details.visibleSections(sections, choices).map(section => section.id);
  assert.deepEqual(ids({'orbit.git':false, environment:false}), ['environment','background-jobs','change-requests']);
  assert.deepEqual(ids({environment:false, tests:false}), ['orbit.git','background-jobs','change-requests']);
  assert.deepEqual(details.menuItems(sections, true).map(([id]) => id),
    ['environment','tests','orbit.git','background-jobs','change-requests']);
  assert.deepEqual(details.menuItems(sections, false).at(-1), ['change-requests','change-requests title']);
  assert(!details.menuItems(sections, false).some(([id]) => id === 'tests'));
});

test('host facts that are missing or malformed stay unknown', () => {
  assert.equal(details.parseDetails([]), null);
  const empty = details.parseDetails({changed:-1, checkpoints:'2', branch:'a\nb', tests:' ', worktree:'yes', testsState:'great', peers:{}});
  assert.deepEqual(empty, {branch:null, changed:null, checkpoints:null, tests:null, testsState:null, worktree:null, review:null, peers:[]});
  const full = details.parseDetails({branch:'feat/a', changed:0, checkpoints:3, tests:'5 passed', testsState:'passed', worktree:true,
    peers:[{sessionId:'b', handle:'@kit'}, {sessionId:'b', handle:'again'}, {sessionId:'../x', handle:'no'}, null]});
  assert.equal(full.changed, 0);
  assert.deepEqual(full.peers, [{sessionId:'b', handle:'kit'}]);
});

function clock() {
  let time = 0, id = 0;
  const timers = new Map();
  return {now:() => time, wait(run, ms) { timers.set(++id, {run, at:time + ms}); return id; }, stop:key => timers.delete(key), timers,
    async advance(ms) {
      time += ms;
      for (const [key, timer] of [...timers]) if (timer.at <= time && timers.delete(key)) timer.run();
      await settle();
    }};
}

test('rows share one throttled request and a closed panel cancels it', async () => {
  const time = clock(), calls = [];
  const store = details.createDetails((id, workspace, signal) => new Promise((resolve, reject) => calls.push({id, workspace, signal, resolve, reject})), time);
  let seen = 0;
  const stop = store.watch('a', 'w', () => seen++), other = store.watch('a', 'w', () => seen++);
  assert.equal(calls.length, 1);
  store.refresh('a');
  calls[0].resolve({branch:'main'});
  await settle();
  assert.equal(store.getSnapshot('a').branch, 'main');
  assert.equal(seen, 2);
  store.refresh('a');
  assert.equal(calls.length, 1, 'waits out the five second gap');
  await time.advance(5000);
  assert.equal(calls.length, 2);
  calls[1].reject(Error('offline'));
  await settle();
  assert.equal(store.getSnapshot('a'), null, 'does not leave stale facts');
  store.refresh('a');
  stop();
  await time.advance(5000);
  assert.equal(calls.length, 3);
  other();
  assert.equal(calls[2].signal.aborted, true);
  calls[2].resolve({branch:'late'});
  await settle();
  assert.equal(store.getSnapshot('a'), null);
  store.watch('b', null, () => {});
  calls[3].reject(Object.assign(Error(), {status:404}));
  await settle();
  store.refresh('b');
  await time.advance(60000);
  assert.equal(calls.length, 4, 'an older host is asked once');
  assert.equal(time.timers.size, 0);
});

test('the workspace is one row without repeating the project title', () => {
  const home = 'C:\\Users\\me';
  assert.deepEqual(details.workspaceLabel({title:'AI Agent Wonderland', path:'C:\\Dev\\AI Agent Wonderland', home, worktree:null}),
    {title:'AI Agent Wonderland', detail:'C:\\Dev', full:'C:\\Dev\\AI Agent Wonderland'});
  assert.equal(details.workspaceLabel({title:'Shop', path:home+'\\trees\\fix-1', home, worktree:true}).detail, 'Worktree · ~\\trees\\fix-1');
  assert.equal(details.workspaceLabel({title:'Shop', path:'/srv/shop/', worktree:false}).detail, 'Local checkout · /srv');
  assert.equal(details.shortPath('C:\\Users\\mebius\\x', home), 'C:\\Users\\mebius\\x');
  assert.deepEqual(details.pathParts('C:\\x'), {name:'x', parent:'C:\\'});
});

test('usage, model and progress never invent a value', () => {
  assert.equal(details.contextUse({pressureTokens:50}), null);
  assert.deepEqual(details.contextUse({pressureTokens:50, projectedTokens:64, contextWindow:128}), {percent:50, used:64, size:128});
  assert.equal(details.tokenUse({uncachedInputTokens:0, outputTokens:0}), null);
  assert.equal(details.tokenUse({uncachedInputTokens:1, cacheReadTokens:9999}).hit, '>99%');
  assert.equal(details.tokenUse({cacheReadTokens:10}).hit, '100%');
  assert.equal(details.tokenUse({outputTokens:4}).hit, null);
  assert.deepEqual([999, 1200, 999_600, 1_250_000].map(details.tokens), ['999','1.2K','1M','1.3M']);
  assert.equal(details.modelUse({next:null, lastUsed:null}, {decodeMs:0, decodeTokens:0}), null);
  assert.deepEqual(details.modelUse({lastUsed:{model:'deepseek-v4-flash'}, next:{model:'deepseek-v4-pro', reasoningEffort:'max'}}, {decodeMs:2000, decodeTokens:90}),
    {id:'deepseek-v4-pro', model:'V4 Pro', effort:'Max', speed:'45 tok/s'});
  assert.equal(details.modelUse({lastUsed:{model:'other'}}).effort, 'Default');
  assert.equal(details.modelUse({lastUsed:{model:'other'}}).speed, null);
  assert.equal(details.progress({goal:null, plan:{active:false, pending:false}, todos:[]}), null);
  const work = details.progress({plan:{active:false, pending:true}, goal:{goal:{objective:'Ship', phase:'blocked', blockedReason:{message:'Key'}}},
    todos:[{content:'a', status:'completed'}, {content:'b', status:'pending'}, {content:'c', status:'in_progress'}]});
  assert.equal(work.plan, 'Entering plan mode');
  assert.equal(work.goal.reason, 'Key');
  assert.deepEqual([work.done, ...work.todos.map(todo => todo.content)], [1,'c','b','a']);
  assert.equal(details.pickEditor(['explorer','terminal'], 'explorer'), null);
  assert.equal(details.pickEditor(['cursor','vscode'], 'vscode').name, 'VS Code');
});

test('related chats list each conversation once and only link the ones that open', () => {
  const rows = [{id:'p', title:'Plan', canOpen:true, state:'running'}, {id:'b', title:'Try B', canOpen:false, state:'idle'}, {id:'me', title:'Me', canOpen:true}];
  const tree = {parent:'p', root:{id:'p', title:'Plan', children:[{id:'me', title:'Me', children:[{id:'b', title:'Try B', children:[]}]}]}};
  const found = details.relatedChats({sessionId:'me', tree, rows, peers:[{sessionId:'b', handle:'bee'}, {sessionId:'z', handle:'zed'}]});
  assert.deepEqual(found.map(chat => [chat.relation, chat.title, !!chat.row]),
    [['Branched from','Plan',true], ['Branch','Try B',false], ['Peer','@zed',false]]);
  assert.deepEqual(details.relatedChats({sessionId:'me', parentId:'gone', rows, peers:[]}), []);
});

// Run the patched native state class, not a copy of its rules.
function nativePanel(saved = new Map()) {
  const start = revised.indexOf('const PINNED_STORAGE_KEY='), end = revised.indexOf('const EMPTY_ITEMS=[]', start);
  assert(start > 0 && end > start);
  const observers = [];
  const context = {
    react:{}, _deepseek_ai_dsh_client_store:{createSnapshotStore(value, options) {
      const name = options?.persist.name, listeners = new Set();
      if (name && saved.has(name)) value = saved.get(name);
      return {getSnapshot:() => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        set(next) { value = next; if (name) saved.set(name, next); for (const fn of listeners) fn(); }};
    }},
    ResizeObserver:class { constructor(run) { this.run = run; observers.push(this); } observe() {} disconnect() {} },
  };
  const api = new Script(revised.slice(start, end)+';({state:new SessionPanelState,presentationOf})').runInNewContext(context);
  const mount = id => {
    const attach = api.state.createProbeRef(id, 'probe-'+id);
    attach({});
    const observer = observers.at(-1);
    return {fits:value => observer.run([{contentRect:{width:value ? 1 : 0}}]), leave:() => attach(null)};
  };
  const shown = id => api.presentationOf(api.state.probes.getSnapshot().get('probe-'+id) === true, api.state.visibility.getSnapshot(), id);
  return {...api, mount, shown, saved};
}

test('pinning docks the panel, survives a reload and collapses without losing the pin', () => {
  const panel = nativePanel(), view = panel.mount('a');
  view.fits(true);
  assert.equal(panel.shown('a'), 'hidden');
  panel.state.toggle('a');
  assert.equal(panel.shown('a'), 'overlay', 'an unpinned panel floats even with room to dock');
  panel.state.setPinned('a', true);
  assert.equal(panel.shown('a'), 'docked');
  view.fits(false);
  assert.equal(panel.shown('a'), 'hidden', 'narrow collapses instead of covering chat');
  panel.state.toggle('a');
  assert.equal(panel.shown('a'), 'overlay');
  view.fits(true);
  assert.equal(panel.shown('a'), 'docked');
  assert.equal(panel.state.visibility.getSnapshot().overlay, null);

  const again = nativePanel(panel.saved), next = again.mount('b');
  next.fits(true);
  assert.equal(again.shown('b'), 'docked', 'the pin applies to every chat after a reload');
  again.state.toggle('b');
  assert.equal(again.shown('b'), 'hidden');
  assert.equal(again.state.visibility.getSnapshot().keep, true, 'hiding is not unpinning');
  again.state.toggle('b');
  assert.equal(again.shown('b'), 'docked');
  again.state.setPinned('b', false);
  assert.equal(again.shown('b'), 'overlay', 'unpin leaves the panel open');
  again.state.hide('b');
  assert.equal(again.shown('b'), 'hidden', 'close dismisses the floating panel');
  again.state.setPinned('b', true);
  again.state.hide('b');
  assert.equal(again.shown('b'), 'hidden');
  assert.equal(again.state.visibility.getSnapshot().keep, true, 'closing keeps the pin');
  again.state.setPinned('b', false);
  assert.equal(nativePanel(again.saved).state.visibility.getSnapshot().keep, false);
  next.leave();
  assert.equal(again.state.visibility.getSnapshot().overlay, null, 'a floating panel closes with its chat');
});

test('the patched bundle parses, keeps native job controls and refuses a second or unknown patch', () => {
  new Script(revised);
  assert(included.has('scripts/thread-details.js') && included.has('ui/thread-details-panel.jsx'));
  for (const kept of ['data-stop-state', 'conversation.session.panel.activity.item.content', 'formatActivityDuration', 'data-session-panel-probe'])
    assert(revised.includes(kept), kept);
  assert.throws(() => mountThreadDetails('session-panel', revised, () => {}), /unique thread details anchor/);
  assert.equal(mountThreadDetails('jobs', 'untouched', () => assert.fail()), 'untouched');
});

test('styles resolve against the pinned panel and rows sit on native slots', () => {
  const css = readFileSync(join(project, 'src/ui/thread-details.css'), 'utf8');
  assert(!/SessionPanel__/.test(chatStyle(css, [original])));
  const bundle = buildSync({absWorkingDir:project, entryPoints:['src/ui/thread-details.jsx'], write:false, bundle:true, format:'iife',
    globalName:'Panel', jsxFactory:'React.createElement', jsxFragment:'React.Fragment', target:'es2022'}).outputFiles[0].text;
  const slots = [], React = {createElement:(type, props, ...children) => ({type, props, children}), useSyncExternalStore:(_, get) => get(), useCallback:fn => fn};
  const page = browser();
  const {registerThreadDetails} = new Script(bundle+';Panel').runInNewContext({React, window:page, AbortController, setTimeout, clearTimeout, Date});
  const ctx = {slots:{inject(name, effect) { const run = effect(); if (run?.next) for (const _ of run); }, register:(options, View) => slots.push({...options, View})},
    inject:(_, run) => run({...ctx, jobs:{state:{subscribe() {}, getSnapshot:() => ({rows:{a:[{id:7, label:'x'.repeat(900)}]}})}}})};
  registerThreadDetails(ctx, {});
  assert.deepEqual(slots.map(slot => slot.id ?? slot.key), ['environment','project','orbit.tests','orbit.git','orbit.progress','orbit.related','orbit.context','orbit.model','background-jobs']);
  assert.equal(slots[0].View(), null, 'the duplicate project row is gone');
  assert(slots.filter(slot => ['environment','project','background-jobs'].includes(slot.id ?? slot.key)).every(slot => slot.priority === -1));
  const render = node => typeof node?.type === 'function' ? render(node.type(node.props)) : node;
  const command = render(slots.at(-1).View({sessionId:'a', itemId:'7'}));
  assert.equal(command.children[0].length, 900, 'the whole command is available');
  const values = {contextPressure:{pressureTokens:10, contextWindow:100}};
  const view = id => slots.find(slot => slot.id === id).View({useProjection:key => values[key]});
  assert.equal(render(view('orbit.model')) ?? null, null, 'no model, no section');
  assert.match(JSON.stringify(render(view('orbit.context'))), /10,"% used"/);
});
