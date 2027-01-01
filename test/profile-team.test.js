import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import * as schema from '../src/profile-schema.js';
import * as plan from '../src/team-plan.js';
import * as draft from '../src/ui/team-draft.js';
import * as teamClient from '../src/ui/team-client.js';
import * as profileClient from '../src/ui/profile-client.js';

const source = {id:'source',revision:'a'.repeat(32),route:'account',writable:true,tools:['read','grep','glob','edit']};
const saved = {id:'b'.repeat(32),name:'Formatting',preset:'edit',origin:'project',enabled:true,
  instructions:'Retain <strong> as plain text.\nPreserve formatting.'};
const library = {revision:4,disabledPresets:['research'],unavailable:false,sources:[source],extension:'off',busy:false,
  roles:[...schema.defaults.map(role=>({...role,origin:'builtin',enabled:true})),saved,
    {...saved,id:'c'.repeat(32),name:'Disabled',enabled:false},
    {...saved,id:'d'.repeat(32),name:'File creator',preset:'write'}]};

// Run the real form and profile client with synthetic hooks and deferred
// responses. Keep all network activity inside the test.
const script = new Script(transformSync(readFileSync(new URL('../src/ui/team-form.jsx',import.meta.url),'utf8'),
  {loader:'jsx',format:'cjs'}).code);
function editor(t,enabled=true,accepted=true) {
  const {document,window} = globalThis;
  globalThis.document = {querySelector:key=>enabled && key==='meta[name="orbit-profiles"][content="on"]'?{content:'on'}:null};
  globalThis.window = new EventTarget();
  const calls = [], starts = [], hooks = [], cleanup = [], module = {};
  const snapshot = {...teamClient.initialTeamSnapshot(),sources:[source.id],concurrency:2,
    checks:[{id:'node-test',command:'node --test',label:'Node'}]};
  let cursor, nodes, effects;
  t.mock.method(globalThis,'fetch',(url,options)=>{
    const reply = Promise.withResolvers();
    calls.push({url,body:JSON.parse(options.body),signal:options.signal,...reply});
    return reply.promise;
  });
  t.after(()=>{
    for (const stop of cleanup) stop();
    if (document===undefined) delete globalThis.document;
    else globalThis.document = document;
    if (window===undefined) delete globalThis.window;
    else globalThis.window = window;
  });
  script.runInNewContext({module,crypto,require:name=>({
    '../profile-schema.js':schema,'../team-plan.js':plan,'./team-draft.js':draft,
    './team-client.js':teamClient,'./profile-client.js':profileClient,
  })[name],React:{
    Fragment:'fragment',useId:()=>String(cursor++),
    useRef:value=>hooks[cursor++] ??= {current:value},
    useState(initial) {
      const index=cursor++;
      if (!(index in hooks)) hooks[index]=typeof initial==='function'?initial():initial;
      return [hooks[index],value=>{hooks[index]=value}];
    },
    useEffect(fn) {
      const index=cursor++;
      if (hooks[index]) return;
      hooks[index]=true;
      cleanup.push(fn());
    },
    useLayoutEffect:fn=>effects.push(fn),
    createElement(type,props,...children) {
      if (typeof type==='function') return type({...props,children});
      if (props?.ref) props.ref.current={querySelector:()=>null};
      const node={type,props,children:children.flat()};
      nodes.push(node);
      return node;
    },
  }});
  function render() {
    cursor=0; nodes=[]; effects=[];
    module.exports.TeamForm({rows:[{id:source.id,title:'Main'}],snapshot,
      onStart(...args){starts.push(structuredClone(args));return accepted}});
    for (const effect of effects) effect();
    return nodes;
  }
  const field=name=>render().find(n=>n.props?.name===name)?.props;
  const change=(name,value)=>{
    const target={value,checked:value,setCustomValidity(){}};
    field(name).onChange({target,currentTarget:target});
  };
  const button=label=>render().find(n=>n.type==='button' && n.children.includes(label)).props;
  const preview=()=>render().find(n=>n.type==='form').props.onSubmit({preventDefault(){},currentTarget:{checkValidity:()=>true}});
  const text=()=>render().flatMap(n=>n.children.filter(child=>typeof child==='string')).join(' ');
  change('title','Team');
  change('t1-title','Interface');
  change('t1-brief','Update the form.');
  change('t1-files','src/form.js');
  preview();
  return {calls,starts,field,change,button,preview,text,snapshot,async respond(value=library) {
    calls.at(-1).resolve(Response.json(value));
    await tick();
  }};
}

for (const enabled of [false,true]) test('ordinary team preview and start never load profiles, flag '+enabled,async t=>{
  const ui=editor(t,enabled);
  assert.equal(!!ui.field('useRoles'),enabled);
  assert.doesNotMatch(ui.text(),/signed-in account|API key/);
  ui.change('confirm',true);
  await ui.button('Start team').onClick();
  assert.equal(ui.starts.length,1);
  assert.equal(ui.starts[0].length,1);
  assert.deepEqual(ui.calls,[]);
});

test('only compatible enabled roles appear and changed selections invalidate consent',async t=>{
  const ui=editor(t);
  ui.change('confirm',true);
  ui.change('useRoles',true);
  assert.equal(ui.field('confirm').checked,false);
  assert.equal(ui.field('confirm').disabled,true);
  assert.equal(ui.calls[0].url,'/orbit/profiles');
  assert.deepEqual(ui.calls[0].body,{action:'list'});
  await ui.respond();
  assert.doesNotMatch(ui.text(),/Researcher|Disabled|File creator/);
  assert.equal(ui.field('confirm').disabled,true);
  ui.change('t1-profile',saved.id);
  assert.ok(ui.text().includes(saved.instructions));
  assert.match(ui.text(),/read, grep, glob, edit/);
  assert.match(ui.text(),/src\/form.js/);
  ui.change('confirm',true);
  ui.change('t2-profile','builtin-reader');
  assert.equal(ui.field('confirm').checked,false);
  assert.equal(ui.button('Start team').disabled,true);
  ui.change('confirm',true);
  await ui.button('Start team').onClick();
  const [approved,profiles]=ui.starts[0];
  assert.deepEqual(plan.validateTeam(approved),approved);
  assert.deepEqual(profiles,{revision:4,sourceRevision:source.revision,bindings:[
    {taskId:'t1',roleId:saved.id},{taskId:'t2',roleId:'builtin-reader'},
  ]});
  assert.equal(ui.calls.length,1);
});

test('editing forgets roles and binds the reviewer to the renumbered plan, skipping testers',async t=>{
  const ui=editor(t);
  ui.change('useRoles',true);
  await ui.respond();
  ui.change('t2-profile','builtin-reader');
  ui.change('confirm',true);
  ui.button('Back to edit').onClick();
  ui.button('Add check').onClick();
  ui.change('t2-check','node-test');
  ui.preview();
  assert.equal(ui.field('useRoles').checked,false);
  assert.equal(ui.field('confirm').checked,false);
  assert.equal(ui.calls.length,1);
  ui.change('useRoles',true);
  await ui.respond();
  assert.equal(ui.field('t2-profile'),undefined);
  assert.equal(ui.field('t3-profile').value,'');
  ui.change('t3-profile','builtin-reader');
  ui.change('confirm',true);
  await ui.button('Start team').onClick();
  assert.deepEqual(ui.starts[0][1],{revision:4,sourceRevision:source.revision,bindings:[{taskId:'t3',roleId:'builtin-reader'}]});
});

test('approval pins the matching source and billing route even when the library revision is unchanged',async t=>{
  const ui=editor(t);
  const other={...source,id:'other',route:'api-key',revision:'e'.repeat(32)};
  ui.change('useRoles',true);
  await ui.respond({...library,sources:[other,source]});
  ui.change('t1-profile',saved.id);
  assert.match(ui.text(),/signed-in account/);
  assert.doesNotMatch(ui.text(),/API key/);
  ui.change('confirm',true);
  const stale=ui.button('Start team');
  assert.equal(stale.disabled,false);
  ui.button('Reload roles').onClick();
  await stale.onClick();
  assert.deepEqual(ui.starts,[]);
  const changed={...source,route:'api-key',revision:'f'.repeat(32)};
  await ui.respond({...library,sources:[other,changed]});
  assert.equal(ui.field('confirm').checked,false);
  assert.equal(ui.field('t1-profile').value,'');
  ui.change('t1-profile',saved.id);
  assert.match(ui.text(),/configured API key/);
  assert.doesNotMatch(ui.text(),/signed-in account/);
  assert.equal(ui.button('Start team').disabled,true);
  ui.change('confirm',true);
  await stale.onClick();
  assert.deepEqual(ui.starts,[]);
  await ui.button('Start team').onClick();
  assert.equal(ui.starts.length,1);
  assert.deepEqual(ui.starts[0][1],{revision:library.revision,sourceRevision:changed.revision,
    bindings:[{taskId:'t1',roleId:saved.id}]});
});

test('missing source revision or a different session cannot authorize a saved role',async t=>{
  const ui=editor(t);
  ui.change('useRoles',true);
  for (const item of [{...source,revision:undefined},{...source,id:'other'}]) {
    await ui.respond({...library,sources:[item]});
    assert.equal(ui.field('t2-profile'),undefined);
    assert.equal(ui.field('confirm').disabled,true);
    ui.change('confirm',true);
    assert.equal(ui.field('confirm').checked,false);
    await ui.button('Start team').onClick();
    assert.deepEqual(ui.starts,[]);
    if (!item.revision) ui.button('Reload roles').onClick();
  }
});

test('reload, source permission changes, sign-out and late responses cannot reuse a selection',async t=>{
  const ui=editor(t);
  ui.change('useRoles',true);
  ui.change('useRoles',false);
  assert.ok(ui.calls[0].signal.aborted);
  await ui.respond();
  assert.equal(ui.field('t1-profile'),undefined);
  ui.change('useRoles',true);
  await ui.respond();
  ui.change('t1-profile',saved.id);
  ui.change('confirm',true);
  ui.button('Reload roles').onClick();
  assert.equal(ui.field('confirm').checked,false);
  await ui.respond({...library,sources:[{...source,writable:false}]});
  assert.equal(ui.field('t1-profile'),undefined);
  ui.change('t2-profile','builtin-reader');
  ui.change('confirm',true);
  window.dispatchEvent(new Event('orbit:signout'));
  assert.equal(ui.field('t2-profile'),undefined);
  assert.equal(ui.field('confirm').checked,false);
  assert.equal(ui.button('Start team').disabled,true);
  assert.deepEqual(ui.starts,[]);
});

test('rejected role launch requires fresh selection and approval without an automatic retry',async t=>{
  const ui=editor(t,true,false);
  ui.change('useRoles',true);
  await ui.respond();
  ui.change('t1-profile',saved.id);
  ui.change('confirm',true);
  await ui.button('Start team').onClick();
  assert.equal(ui.field('confirm').checked,false);
  assert.equal(ui.field('confirm').disabled,true);
  assert.equal(ui.calls.length,1);
  ui.button('Reload roles').onClick();
  await ui.respond({...library,revision:5});
  assert.equal(ui.field('t1-profile').value,'');
  assert.equal(ui.button('Start team').disabled,true);
  assert.equal(ui.starts.length,1);
});
