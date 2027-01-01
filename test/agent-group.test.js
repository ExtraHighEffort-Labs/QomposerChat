import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import * as sessions from '../src/ui/sessions.js';

// Run the actual JSX and callbacks with in-memory stores and synthetic hooks.
function component(file, extra = '') {
  const source = readFileSync(new URL('../src/ui/' + file, import.meta.url), 'utf8');
  return new Script(transformSync(source + extra, {loader:'jsx', format:'cjs'}).code);
}
const workspace = component('workspace.jsx', '\nexport { Agents };');
const group = component('agent-group.jsx');

function mount(script, globals = {}) {
  const hooks = [], module = {};
  let index, effects, nodes;
  const React = {
    useCallback:fn=>fn, useMemo:fn=>fn(), useSyncExternalStore:(_,get)=>get(),
    useEffect:fn=>effects.push(fn), useLayoutEffect:fn=>effects.push(fn),
    useRef(value) { return hooks[index++] ??= {current:value}; },
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
    },
    createElement(type, props, ...children) {
      const node = {...props, type, children:children.flat()};
      nodes.push(node);
      return node;
    },
  };
  script.runInNewContext({module, React, require:id=>id==='./sessions.js' ? sessions : {}, ...globals});
  return (name, props) => {
    index = 0;
    nodes = [];
    effects = [];
    const tree = module.exports[name](props);
    return {tree, nodes, effects};
  };
}

test('Agents searches the whole index before paging and resets groups only on filter changes', () => {
  const ids = Array.from({length:5000}, (_,i)=>'id'+i);
  const list = {phase:'ready', ids, byId:Object.fromEntries(ids.map((id,i)=>[id,{
    id, title:'Session '+i, updatedAt:i+1, running:false,
  }])), projectionsBySession:{id0:{values:{subagentCatalog:[
    {id:'child', label:'Check', mode:'one-shot'}, {id:'other', label:'External', mode:'external'},
  ]}}}};
  const status = new Map([['child',{pendingInteraction:{kind:'approval'},running:true}]]);
  const store = value=>({getSnapshot:()=>value});
  const ctx = {sessions:{list:store(list)}, uiSession:{sessionStatus:store(status)},
    workspaces:{list:store({items:[{title:'Orchid', sessionIds:['id0']}]})}};
  const opened = [], api = {open:row=>opened.push(row.address)};
  const render = mount(workspace);
  const board = () => render('Agents', {ctx,api,canCreate:true}).nodes;
  const sections = () => board().filter(n=>n.items);
  const search = value=>board().find(n=>n.type==='input').onChange({target:{value}});
  const filter = name=>board().find(n=>n.type==='button' && n.children[0]===name);
  const [waiting,recent] = sections();
  assert.deepEqual([waiting.name,waiting.last,recent.name,recent.last], ['Needs you',false,'Recent',true]);
  assert.equal(filter('All').children[1].children[0], 5002);
  assert.equal(recent.items[0].id, 'id4999');
  assert.equal(recent.items.at(-2).id, 'id0');
  assert.equal(recent.children[0](recent.items.at(-1)).disabled, true);
  const respond = waiting.children[0](waiting.items[0]);
  assert.match(respond['aria-label'], /^Respond to Check/);
  respond.onClick();
  assert.deepEqual(opened, [{parentSessionId:'id0',childSessionId:'child',mode:'one-shot'}]);
  status.set('id0',{running:true});
  assert.equal(sections().at(-1).scope, recent.scope);
  assert.equal(sections()[1].name, 'Running');
  search('orchid running');
  const [running] = sections();
  assert.equal(running.items.length, 1);
  running.children[0](running.items[0]).onClick();
  assert.equal(opened.at(-1), 'id0');
  search('session');
  assert.equal(sections().at(-1).key, recent.key);
  assert.notEqual(sections().at(-1).scope, recent.scope);
  filter('Recent').onClick();
  search('');
  assert.notEqual(sections()[0].scope, recent.scope);
  list.phase = 'loading';
  assert.ok(sections()[0].items.every(row=>!row.canOpen));
  search('nothing matches');
  assert.equal(sections().length, 0);
});

test('Agents hides unverified sessions on project load failure and retries in a new web tab', () => {
  const list = {phase:'ready', ids:['a','b'], byId:{a:{id:'a'}, b:{id:'b'}}, projectionsBySession:{}};
  const spaces = {phase:'pending', state:'loading', items:[], archivedSessionIds:[]};
  const ctx = {sessions:{list:{getSnapshot:()=>list}}, workspaces:{list:{getSnapshot:()=>spaces}},
    uiSession:{sessionStatus:{getSnapshot:()=>new Map([['a',{pendingInteraction:{kind:'approval'}}]])}}};
  const window = {location:{protocol:'https:', origin:'https://example.test', pathname:'/orbit/',
    search:'?login=ignored', hash:'#draft', reload:()=>assert.fail('unexpected navigation')}};
  const render = mount(workspace,{window});
  const api = {teams:true, compare:true, tasks:{}};
  const board = () => render('Agents',{ctx,api,canCreate:true}).nodes;
  assert.ok(board().some(n=>n.role==='status'));
  assert.ok(board().some(n=>n.className==='oc-launch' && !n.disabled));
  assert.ok(!board().some(n=>n.items || n.href || n.role==='alert'));
  spaces.state = 'error';
  const failed = board();
  assert.ok(!failed.some(n=>n.items || n.role==='status'));
  const controls = () => board().filter(n=>['TeamLauncher','CompareLauncher','DelegatedTasks'].includes(n.type?.name));
  assert.equal(controls().length,3);
  assert.ok(controls().every(n=>n.ready && n.rows.length===0));
  list.phase = 'loading';
  assert.ok(controls().every(n=>!n.ready && n.rows.length===0));
  list.phase = 'ready';
  assert.equal(failed.find(n=>n.role==='alert').children[0], 'Couldn’t load projects.');
  const link = failed.find(n=>n.type==='a');
  assert.equal(link.children[0], 'Reload in a new tab');
  assert.equal(link.href, 'https://example.test/orbit/');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  for (const host of ['dshDesktop','__DSH_TRANSPORT__']) {
    window[host] = {};
    assert.ok(!board().some(n=>n.href || n.items));
    delete window[host];
  }
  window.location.protocol = 'file:';
  assert.ok(!board().some(n=>n.href || n.items));
  spaces.state = 'loading';
  assert.ok(!board().some(n=>n.href || n.role==='alert' || n.items));
  spaces.archivedSessionIds = ['a'];
  spaces.phase = 'ready';
  for (const state of ['idle','loading','error']) {
    spaces.state = state;
    const cached = board();
    assert.ok(!cached.some(n=>n.href || n.role==='alert'));
    assert.deepEqual(cached.flatMap(n=>n.items??[]).map(row=>row.id), ['b']);
  }
});

function page({last = true, IntersectionObserver} = {}) {
  const render = mount(group, {IntersectionObserver});
  const items = Array.from({length:95}, (_,i)=>({id:i, canOpen:i!==20, disabled:i===20}));
  let focused, stop, footerRef;
  const focusable = (row,timeFormats,onFocus)=>({...row, timeFormats, onFocus, focus:()=>{focused=row.id}});
  const heading = focusable({id:'heading'});
  const controls = {closest:()=>root, matches:()=>false};
  const root = {querySelector:()=>heading};
  function draw(scope='all',ready=true) {
    stop?.();
    stop = undefined;
    if (footerRef) footerRef.current = null;
    const {tree,nodes,effects} = render('AgentGroup',{items, last, scope, ready, name:'Recent', children:focusable});
    const rows = tree.children.filter(node=>node?.focus);
    const buttons = nodes.filter(node=>node.type==='button');
    tree.ref.current = root;
    root.querySelectorAll = ()=>rows;
    controls.querySelector = ()=>focusable({id:'more'});
    footerRef = nodes.find(node=>node.type==='div')?.ref;
    if (footerRef) footerRef.current = controls;
    for (const effect of effects) stop = effect() ?? stop;
    return {rows,buttons,focused};
  }
  return {draw,items,controls,root};
}

test('native paging needs no observer, skips disabled rows on focus and keeps new items in order', () => {
  const {draw,items} = page();
  const first = draw();
  assert.equal(first.rows.length, 20);
  assert.deepEqual(first.buttons.map(b=>b.children[0]), ['Show more','Show all']);
  first.buttons[0].onClick();
  const second = draw();
  assert.equal(second.rows.length, 40);
  assert.notEqual(first.rows[0].timeFormats, second.rows[0].timeFormats);
  assert.ok(second.rows.every(row=>row.timeFormats===second.rows[0].timeFormats));
  assert.equal(second.focused, 21);
  items.unshift({id:-1});
  assert.equal(draw().rows[0].id, -1);
  draw().buttons[1].onClick();
  assert.deepEqual(draw().rows.map(row=>row.id), items.map(row=>row.id));
  assert.equal(draw().buttons.length, 0);
  items.push({id:95});
  assert.equal(draw().rows.at(-1).id, 95);
  assert.equal(draw('all',false).rows.length, 20);
  assert.equal(draw().rows.length, items.length);
  assert.equal(draw('search').rows.length, 20);
  assert.equal(draw().rows.length, 20);
});

test('live sorting keeps the focused button, without rendering thousands of skipped rows', () => {
  const {draw,items} = page({last:false});
  const last = draw().rows.at(-1);
  last.onFocus();
  items.push(...Array.from({length:2000}, (_,i)=>({id:i+100})));
  items.push(...items.splice(19,1));
  const shifted = draw();
  assert.equal(shifted.rows.at(-1).id, last.id);
  assert.equal(shifted.rows.length, 21);
  shifted.rows[0].onFocus();
  assert.equal(draw().rows.length, 20);
  items.forEach(row=>{row.pending=true});
  assert.equal(draw().rows.at(-1).id, last.id);
});

test('removing a focused paging control uses the next control or last enabled row', () => {
  const {draw,items} = page();
  function detach(button) {
    button.ownerDocument = {activeElement:button};
    return button.ref(button);
  }
  const removeMore = detach(draw().buttons[0]);
  items.length = 40;
  removeMore();
  const next = draw();
  assert.equal(next.focused, 'more');
  const removeAll = detach(next.buttons[0]);
  items.length = 20;
  items[19].disabled = true;
  removeAll();
  assert.equal(draw().focused, 18);
});

test('short groups need no controls and unavailable batches have a focus fallback', () => {
  const {draw,items} = page();
  items.length = 20;
  assert.equal(draw().buttons.length, 0);
  items.push(...Array.from({length:21}, (_,i)=>({id:20+i, disabled:true})));
  draw().buttons[0].onClick();
  const next = draw();
  assert.equal(next.focused, 'more');
  assert.deepEqual(next.buttons.map(b=>b.children[0]), ['Show all']);
  next.buttons[0].onClick();
  const last = draw();
  assert.equal(last.focused, 'heading');
  assert.equal(last.buttons.length, 0);
  assert.equal(last.rows.length, 41);
});

test('only the last group preloads, stops after two batches and leaves focus alone', () => {
  let observer;
  class IntersectionObserver {
    constructor(fn,options) { observer=this; this.fn=fn; this.options=options; }
    observe(node) { this.node=node; }
    disconnect() { this.disconnected=true; }
  }
  page({last:false,IntersectionObserver}).draw();
  assert.equal(observer, undefined);
  const {draw,controls,root} = page({IntersectionObserver});
  assert.equal(draw().rows.length, 20);
  assert.equal(observer.node, controls);
  assert.equal(observer.options.root, root);
  observer.fn([{isIntersecting:false}]);
  controls.matches = ()=>true;
  observer.fn([{isIntersecting:true}]);
  assert.equal(draw().rows.length, 20);
  controls.matches = ()=>false;
  const first = observer;
  draw();
  assert.ok(first.disconnected);
  first.fn([{isIntersecting:true}]);
  assert.equal(draw().rows.length, 20);
  observer.fn([{isIntersecting:true}]);
  observer.fn([{isIntersecting:true}]);
  assert.equal(draw().rows.length, 40);
  observer.fn([{isIntersecting:true}]);
  const final = draw();
  assert.equal(final.rows.length, 60);
  assert.equal(final.focused, undefined);
  assert.ok(observer.disconnected);
});
