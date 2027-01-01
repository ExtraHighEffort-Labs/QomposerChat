import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import * as branches from '../src/ui/branches.js';

const {branchTurns, branchesEnabled, createBranches} = branches;
const worker = 'session-orbit-'+'a'.repeat(32)+'-worker';
const reviewer = 'session-orbit-'+'b'.repeat(32)+'-review';

function fixture() {
  const page = new EventTarget(), storage = new Map(), calls = [], denied = new Set();
  let enabled = true, login = 'c'.repeat(32);
  page.document = {
    head:{querySelector:key => enabled && key === 'meta[name="orbit-compare"][content="on"]'},
    querySelector:key => key === 'meta[name="orbit-scope"]' ? {content:login} :
      key === 'meta[name="orbit-remote"][content="on"]',
  };
  page.sessionStorage = {
    getItem:key => storage.get(key), setItem:(key, value) => storage.set(key, value),
    removeItem:key => storage.delete(key),
  };
  const spaces = {phase:'ready', archivedSessionIds:[]};
  let list = {phase:'ready', ids:[], byId:{}};
  function add(id, title, extra) {
    list = {...list, ids:[...list.ids,id], byId:{...list.byId,[id]:{id,title,...extra}}};
  }
  add('root','Private title');
  const ctx = {
    sessions:{
      list:{getSnapshot:() => list},
      binding:id => ({session:{getSnapshot:() => ({sessionId:id, openState:'open'})}}),
      async fork({onCreated, ...request}) {
        calls.push(['fork',request]);
        const id = 'child-'+list.ids.length;
        add(id,'Default');
        onCreated(id);
        return id;
      },
      async using(id, options, run) {
        assert.equal(options.source,'workspaceOperation');
        assert.ok(options.signal instanceof AbortSignal);
        return run({binding:{session:{rename:async title => {
          calls.push(['rename',id,title]);
          list.byId[id].title = title;
          return {ok:true};
        }}}});
      },
    },
    workspaces:{list:{getSnapshot:() => spaces}},
    remoteAccess:{source:(kind, id, action) => ({getSnapshot:() => !denied.has(id+' '+action)})},
  };
  const connect = () => createBranches(ctx, {openSession:id => calls.push(['open',id])}, page);
  return {page,ctx,spaces,storage,calls,denied,add,connect,api:connect(),
    disable:() => { enabled = false; }, changeLogin:() => { login = 'd'.repeat(32); }};
}

test('named forks use native end cuts and rename only the new session, with separate navigation', async () => {
  const {api, calls, storage, connect} = fixture();
  const a = await api.fork('root','  First approach  ',17);
  assert.deepEqual(a, {child:'child-1'});
  const b = await api.fork('root','Second approach');
  const nested = await api.fork(a.child,'Nested');
  assert.deepEqual(calls, [
    ['fork',{sessionId:'root',allowMigration:false,atSeq:17}], ['rename',a.child,'First approach'],
    ['fork',{sessionId:'root',allowMigration:false}], ['rename',b.child,'Second approach'],
    ['fork',{sessionId:a.child,allowMigration:false}], ['rename',nested.child,'Nested'],
  ]);
  assert.deepEqual(JSON.parse(storage.get('orbit.branches.v1')), {
    login:'c'.repeat(32), links:[[a.child,'root'],[b.child,'root'],[nested.child,a.child]],
  });
  api.dispose();
  const restored = connect(), tree = restored.tree(nested.child);
  assert.equal(tree.parent, a.child);
  assert.equal(tree.root.title, 'Private title');
  assert.deepEqual(tree.root.children.map(item => item.title), ['First approach','Second approach']);
  assert.equal(tree.root.children[0].children[0].title, 'Nested');
  assert.equal(restored.open(tree.parent), true);
  assert.deepEqual(calls.at(-1), ['open',a.child]);
  restored.dispose();
});

test('only loaded completed turn ends qualify, never outline starts, tools or hidden reasoning', () => {
  const turns = new Map(), previews = [];
  function add(turn, seq, reason, status='closed', branchUnavailable=false) {
    previews.push({turn,seq:seq-4,prompt:'Prompt',response:'Reply',private:'Hidden'});
    turns.set(turn, {status,end:{type:'turn/end',seq,data:{turn,reason:{kind:reason}}},
      data:new Map([['turn-tail',{branchUnavailable}]])});
  }
  add(1,14,'completed');
  add(2,21,'completed','open');
  add(3,40,'error');
  add(4,-1,'completed');
  add(5,52,'completed','closed',true);
  add(6,55,'aborted');
  add(7,72,'completed');
  previews.push({turn:8,seq:101});
  assert.deepEqual(branchTurns({turns}, previews), [
    {turn:1,seq:14,prompt:'Prompt',response:'Reply'}, {turn:7,seq:72,prompt:'Prompt',response:'Reply'},
  ]);
});

test('branches refuse managed, archived, side, migration and unavailable sessions and require owner meta', async () => {
  const {api, add, page, disable, spaces, calls, denied} = fixture();
  add(worker, 'Worker');
  add(reviewer, 'Reviewer');
  add('side', 'Side', {origin:'side'});
  add('nested', 'Subagent', {origin:'subagent'});
  add('old', 'Old', {formatStatus:'migration-required'});
  add('hidden', 'Hidden');
  spaces.archivedSessionIds.push('hidden');
  for (const id of [worker, reviewer, 'side', 'nested', 'missing', 'hidden', 'old']) {
    assert.equal(api.open(id), false);
    assert.ok((await api.fork(id,'Rejected')).error);
  }
  for (const action of ['session/observeState','session/fork','session/rename']) {
    denied.add('root '+action);
    assert.ok((await api.fork('root','Rejected')).error);
    denied.clear();
  }
  for (const name of ['  ','a'.repeat(81),'\u200B']) assert.ok((await api.fork('root', name)).error);
  assert.ok((await api.fork('root','Name',-1)).error);
  assert.equal(branchesEnabled(page), true);
  assert.equal(branchesEnabled({dshDesktop:{},document:page.document}), false);
  disable();
  assert.ok((await api.fork('root','Rejected')).error);
  assert.equal(api.open('root'), false);
  assert.deepEqual(calls, []);
  api.dispose();
});

test('duplicate creation, sign-out and a late result cannot rename or navigate', async () => {
  const {api, page, ctx, storage, calls} = fixture();
  const first = api.fork('root','First');
  assert.equal(api.getSnapshot().busy, true);
  const duplicate = api.fork('root','Second');
  page.dispatchEvent(new Event('orbit:signout'));
  assert.ok((await first).error);
  assert.ok((await duplicate).error);
  assert.equal(api.open('child-1'), false);
  assert.equal(api.getSnapshot().stopped, true);
  assert.equal(storage.size, 0);
  assert.equal(ctx.sessions.list.getSnapshot().ids.length, 2);
  assert.deepEqual(calls, [['fork',{sessionId:'root',allowMigration:false}]]);
  api.dispose();
});

test('a pending branch rename rechecks authority when the native reference becomes ready',async()=>{
  for (const action of ['signout','dispose','revoke']) {
    const {api,ctx,calls,page,denied}=fixture();
    const using=ctx.sessions.using;
    ctx.sessions.using=async (id,options,run)=>{
      if (action==='signout') page.dispatchEvent(new Event('orbit:signout'));
      if (action==='dispose') api.dispose();
      if (action==='revoke') denied.add(id+' session/rename');
      assert.equal(options.signal.aborted,action!=='revoke');
      return using(id,options,run);
    };
    assert.ok((await api.fork('root','Pending')).error);
    assert.deepEqual(calls.map(call=>call[0]),['fork']);
    api.dispose();
  }
});

test('links handle changed access, damaged storage, interrupted writes and login changes', async () => {
  const {api, page, connect, changeLogin, storage, denied} = fixture();
  const {child} = await api.fork('root','Alternative');
  denied.add('root session/observeState');
  assert.equal(api.tree(child).unavailable, true);
  assert.equal(api.tree(child).root.id, child);
  denied.clear();
  api.dispose();
  changeLogin();
  const fresh = connect();
  assert.equal(fresh.tree(child).parent, undefined);
  fresh.dispose();
  storage.set('orbit.branches.v1', JSON.stringify({login:'d'.repeat(32),links:[[child,'root'],['root',child]]}));
  const cycle = connect();
  assert.deepEqual(cycle.tree(child).root.children, []);
  cycle.dispose();
  storage.set('orbit.branches.v1', '{');
  page.sessionStorage.setItem = () => { throw Error('Storage unavailable'); };
  const memory = connect();
  assert.equal(memory.tree(child).parent, undefined);
  const nested = await memory.fork(child,'Another');
  assert.equal(memory.tree(nested.child).parent, child);
  memory.dispose();
});

test('workspace attachment and rename failures leave one reachable child without exposing host errors', async () => {
  for (const attach of [true,false]) {
    const {api,ctx,add,calls} = fixture();
    if (attach) ctx.sessions.fork = async ({onCreated}) => {
      add('child-1','Default');
      onCreated('child-1');
      throw Object.assign(Error('Private path'), {rpcError:{code:'session/workspace-attach-failed'}});
    };
    else ctx.sessions.using = async () => { throw Error('Private path'); };
    const result = await api.fork('root','Alternative');
    assert.equal(result.child, 'child-1');
    assert.match(result.error, attach ? /Ungrouped/ : /naming/);
    assert.doesNotMatch(result.error, /Private path/);
    assert.equal(api.tree('child-1').parent, 'root');
    assert.equal(api.getSnapshot().busy, false);
    assert.ok(calls.length <= 1);
    api.dispose();
  }
});

// Drive the actual registered header and its controls with the same hook
// shapes as ui-session and ui-chat. The fixture owns the entire clipboard.
test('summary requires explicit selection and copy, never a fork, prompt, file action or draft update', async () => {
  const {page,ctx,disable,calls,storage} = fixture();
  const module = {}, hooks = [], copies = [], cleanups = [];
  let cursor, nodes, renderSlot;
  const source = readFileSync(new URL('../src/ui/branches.jsx', import.meta.url), 'utf8');
  const script = new Script(transformSync(source, {loader:'jsx',format:'cjs'}).code);
  const clipboard = {writeText:async value => copies.push(value)};
  const React = {
    Fragment:'fragment', useId:() => 'id'+cursor++, useEffect(){}, useLayoutEffect(){},
    useSyncExternalStore:(_, snapshot) => snapshot(),
    useRef(value) { return hooks[cursor++] ??= {current:value}; },
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], value => { hooks[index] = value; }];
    },
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props);
      if (props?.ref) props.ref.current = {value:props.value, select:() => copies.push('manual')};
      const node = {type,props,children:children.flat()};
      nodes.push(node);
      return node;
    },
  };
  script.runInNewContext({module, require:() => branches, React, window:page, navigator:{clipboard}});
  ctx.effect = setup => cleanups.push(setup());
  ctx.slots = {
    inject:(_, register) => register(),
    register(slot, render) {
      assert.equal(slot.name, 'conversation.session.header.utilities');
      renderSlot = render;
    },
  };
  module.exports.registerBranches(ctx, {}, page);
  const end = {type:'turn/end',seq:18,data:{turn:1,reason:{kind:'completed'}}};
  function render(sessionId='root') {
    cursor = 0;
    nodes = [];
    renderSlot({
      sessionId,useAccess:() => true,
      useSession:fn => fn(ctx.sessions.binding(sessionId).session.getSnapshot()),
      useSessions:fn => fn(ctx.sessions.list.getSnapshot()), useWorkspaces:fn => fn(ctx.workspaces.list.getSnapshot()),
      useChat:fn => fn({
        timeline:{turns:new Map([[1,{end,status:'closed',data:new Map()}]])},
        navigation:{items:() => [{turn:1,prompt:'Private prompt',response:'Chosen excerpt'}]},
      }),
    });
    return nodes;
  }
  const button = text => render().find(n => n.type === 'button' && n.children.includes(text)).props;
  assert.equal(render(worker).length, 0);
  render().find(n => n.props?.className === 'ob-launch').props.onClick();
  assert.equal(button('Copy summary').disabled, true);
  render().find(n => n.type === 'select' && n.props.id.endsWith('-excerpt')).props.onChange({target:{value:'18'}});
  assert.equal(button('Copy summary').disabled, true);
  button('Add excerpt').onClick();
  const field = render().find(n => n.type === 'textarea');
  assert.equal(field.props.value, 'Chosen excerpt');
  field.props.onChange({target:{value:'Edited summary'}});
  assert.deepEqual(copies, []);
  await button('Copy summary').onClick();
  assert.deepEqual(copies, ['Edited summary']);
  clipboard.writeText = async () => { throw Error('blocked'); };
  await button('Copy summary').onClick();
  assert.deepEqual(copies, ['Edited summary','manual']);
  assert.deepEqual(calls, []);
  assert.equal(storage.size, 0);
  cleanups.forEach(dispose => dispose());
  disable();
  renderSlot = undefined;
  module.exports.registerBranches(ctx, {}, page);
  assert.equal(renderSlot, undefined);
});
