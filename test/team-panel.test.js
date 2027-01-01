import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import { initialTeamSnapshot } from '../src/ui/team-client.js';
import * as view from '../src/ui/team-view.js';

const worker = {id:'worker',canOpen:true,pending:false};
const reviewer = {id:'review',canOpen:true,pending:false};
const team = {
  id:'a'.repeat(32),title:'Dates',status:'waiting',round:0,revision:14,requests:6,requestLimit:20,
  minutes:10,concurrency:2,deadline:600000,canRepair:true,notes:[{text:'Use UTC',at:10}],
  tasks:[
    {id:'t5',role:'implementer',title:'Format dates',files:['src/dates.js'],gate:'completion',
      status:'passed',requests:2,sessionId:'worker'},
    {id:'t3',role:'tester',gate:'tests',dependsOn:['t5'],check:'node-test',status:'passed',
      evidence:{status:'passed',passed:5,failed:0,checks:1}},
    {id:'t8',role:'reviewer',title:'Inspect',gate:'approval',dependsOn:['t3'],
      status:'approval',requests:2,sessionId:'review'},
  ],
};
const snapshot = {...initialTeamSnapshot(),busy:true,teams:[team]};

test('team progress waits for final owner approval, independently of test evidence',()=>{
  const current = view.teamView(team);
  assert.equal(current.finished,2);
  assert.equal(current.state,'Needs owner approval');
  assert.equal(current.remaining,14);
  assert.equal(current.canRepair,true);
  const passed = team.tasks.map(task=>({...task,status:'passed'}));
  assert.equal(view.teamView({...team,tasks:passed}).approved,false);
  assert.equal(view.teamView({...team,status:'completed'}).approved,false);
  assert.equal(view.teamView({...team,status:'completed',tasks:passed}).approved,true);
  assert.equal(view.timeLeft(63001,3000),'1m 01s');
  assert.equal(view.timeLeft(100,200),'0m 00s');
  assert.equal(view.timeLeft(undefined,200),'—');
  const evidence = team.tasks[1].evidence;
  assert.equal(view.evidenceLabel(evidence),'Check passed · 1 check · 5 passed · 0 failed');
  assert.match(view.evidenceLabel({...evidence,stale:true}),/^Outdated/);
  assert.match(view.evidenceLabel({...evidence,failed:1}),/^Check failed/);
  assert.match(view.evidenceLabel({status:'passed'}),/^Unverified/);
  assert.doesNotMatch(view.evidenceLabel({status:'private output'}),/private output/);
});

test('repair is available once, only at a live review or failed test gate with budget',()=>{
  const tasks = team.tasks.map(task=>task.role==='reviewer'?{...task,status:'waiting'}:
    task.role==='tester'?{...task,status:'failed'}:task);
  const failed = {...team,tasks};
  assert.equal(view.teamView(failed).canRepair,true);
  for (const patch of [{historical:true},{status:'cancelled'},{round:1},{canRepair:false},
    {requests:20},{tasks:[...tasks,{id:'t1',status:'running'}]},{tasks:[team.tasks[0]]}]) {
    assert.equal(view.teamView({...failed,...patch}).canRepair,false);
  }
});

// Exercise the panel's actual handlers with synthetic hooks. The client and
// plan editor have their own tests. No browser, persistent state or network.
const script = new Script(transformSync(readFileSync(new URL('../src/ui/team-panel.jsx',import.meta.url),'utf8'),
  {loader:'jsx',format:'cjs'}).code);

test('the waiting launcher counts down without a board publish and cleans up its own timer',()=>{
  let now = 1000, countdown, timer, cleanup, localTime;
  const module = {}, React = {
    useState:()=>[false],useEffect(){},
    createElement(type,props,...children) {
      if (typeof type==='function') countdown=()=>type(props);
      return children.join('');
    },
  };
  script.runInNewContext({module,React,Date:{now:()=>now},
    require:name=>name==='./team-view.js'?view:{},
    setTimeout(fn,ms){assert.equal(ms,1000);return timer=fn},
    clearTimeout(id){assert.equal(id,timer);timer=undefined},
  });
  module.exports.TeamPanel({api:{teams:true},ready:true,attention:{status:'waiting',deadline:61000}});
  // Render only the countdown from here, with no further launcher renders.
  React.useState = initial=>[localTime??initial(),value=>{localTime=value}];
  React.useEffect = effect=>{cleanup=effect()};
  assert.match(countdown(),/1m 00s/);
  now+=1000;
  timer();
  cleanup();
  assert.match(countdown(),/0m 59s/);
  cleanup();
  assert.equal(timer,undefined);
});

function panel(initial=snapshot,rows=[worker,reviewer]) {
  const module = {}, calls = [], hooks = [], cleanup = [];
  const dialog = {open:false,showModal(){this.open=true},close(){this.open=false}};
  const api = {teams:true,open:row=>calls.push(['open',row])};
  let cursor,update,nodes,effects;
  function createTeamClient(change) {
    update = change;
    const operations = ['refresh','approve','note','repair','cancel','start'];
    return {
      ...Object.fromEntries(operations.map(name=>[name,async(...args)=>{calls.push([name,...args]);return true}])),
      connect(){change(initial);return ()=>calls.push(['disconnect'])},
      dispose(){calls.push(['dispose'])},
    };
  }
  function effect(fn) {
    const i = cursor++;
    if (i in hooks) return;
    hooks[i] = true;
    effects.push(()=>{const stop=fn();if (stop) cleanup.push(stop)});
  }
  script.runInNewContext({module,setInterval:()=>1,clearInterval(){},
    require(name) {
      if (name==='./team-client.js') return {initialTeamSnapshot,createTeamClient};
      if (name==='./team-view.js') return view;
      assert.equal(name,'./team-form.jsx');
      return {TeamForm(props) {
        const node={type:'plan',props,children:[]};
        nodes.push(node);
        return node;
      }};
    },
    React:{
      Fragment:'fragment',useId:()=>String(cursor++),useEffect:effect,useLayoutEffect:effect,
      useRef(value){return hooks[cursor++] ??= {current:value}},
      useState(initial) {
        const i=cursor++;
        if (!(i in hooks)) hooks[i]=typeof initial==='function'?initial():initial;
        return [hooks[i],value=>{hooks[i]=value}];
      },
      createElement(type,props,...children) {
        if (typeof type==='function') return type(props);
        if (props?.ref) props.ref.current=type==='dialog'?dialog:{focus(){}};
        const node={type,props,children:children.flat()};
        nodes.push(node);
        return node;
      },
    },
  });
  function render() {
    cursor=0;
    nodes=[];
    effects=[];
    module.exports.TeamPanel({api,rows,ready:true});
    for (const apply of effects) apply();
    return nodes;
  }
  const button = label=>render().find(n=>n.type==='button' && n.children.includes(label))?.props;
  const text = ()=>render().flatMap(n=>n.children.filter(value=>typeof value==='string')).join(' ');
  button('Teams').onClick();
  render();
  return {dialog,button,text,render,calls,update,unmount:()=>cleanup.forEach(fn=>fn())};
}

test('New team uses the existing dialog and starts only the plan handed back by the editor',async()=>{
  const idle = initialTeamSnapshot();
  const p = panel(idle);
  p.button('New team').onClick();
  assert.equal(p.render().filter(node=>node.type==='dialog').length,1);
  const editor = ()=>p.render().find(node=>node.type==='plan')?.props;
  assert.equal(editor().snapshot,idle);
  editor().onCancel();
  assert.equal(editor(),undefined);
  assert.deepEqual(p.calls,[]);
  p.button('New team').onClick();
  const plan = {id:team.id};
  assert.equal(await editor().onStart(plan),true);
  assert.equal(editor(),undefined);
  assert.deepEqual(p.calls,[['start',plan]]);
  p.button('New team').onClick();
  const profiles = {revision:5,sourceRevision:'b'.repeat(32),bindings:[{taskId:'t8',roleId:'builtin-reader'}]};
  assert.equal(await editor().onStart(plan,profiles),true);
  assert.deepEqual(p.calls.at(-1),['start',plan,profiles]);
});

test('review and pending inbox links use the native row, never an implicit team approval',()=>{
  const p=panel();
  assert.ok(p.dialog.open);
  assert.match(p.text(),/src\/dates\.js/);
  assert.match(p.text(),/Depends on\s+t5/);
  assert.match(p.text(),/Use UTC/);
  p.button('Open review').onClick();
  assert.deepEqual(p.calls,[['open',reviewer]]);
  assert.equal(p.dialog.open,false);
  p.unmount();
  assert.deepEqual(p.calls.slice(1),[['disconnect'],['dispose']]);
  const row={...worker,pending:true,state:'approval'};
  const inbox=panel(snapshot,[row,reviewer]);
  inbox.button('Respond').onClick();
  assert.deepEqual(inbox.calls,[['open',row]]);
});

test('approval uses the current task ID and revision, cancellation needs confirmation',()=>{
  const p=panel();
  assert.ok(p.button('New team').disabled);
  p.update({...snapshot,teams:[{...team,status:'running'}]});
  assert.ok(p.button('Approve team').disabled);
  assert.match(p.text(),/independent tasks finish/);
  p.update({...snapshot,pending:true});
  assert.ok(p.button('Approve team').disabled);
  p.update({...snapshot,error:'stale_revision'});
  assert.ok(p.button('Approve team').disabled);
  p.update({...snapshot,teams:[{...team,revision:15}]});
  p.button('Approve team').onClick();
  assert.deepEqual(p.calls,[['approve',team.id,'t8',15]]);
  assert.doesNotMatch(p.text(),/Owner approved/);
  p.button('Cancel team').onClick();
  p.button('Keep running').onClick();
  assert.equal(p.calls.length,1);
  p.button('Cancel team').onClick();
  p.button('Confirm cancellation').onClick();
  assert.deepEqual(p.calls.at(-1),['cancel',team.id]);
});

test('notes and repairs are separate submissions with explicit repair consent',async()=>{
  const p=panel();
  const [repair,note]=p.render().filter(n=>n.type==='form' && n.props.onSubmit);
  const message={value:'  ',setCustomValidity(){},reportValidity(){}};
  const consent={checked:true};
  const event={preventDefault(){},currentTarget:{elements:{message,consent},reset(){}}};
  await repair.props.onSubmit(event);
  message.value=' Fix UTC ';
  consent.checked=false;
  await repair.props.onSubmit(event);
  assert.equal(p.calls.length,0);
  await note.props.onSubmit(event);
  consent.checked=true;
  await repair.props.onSubmit(event);
  assert.equal(consent.checked,false);
  assert.deepEqual(p.calls,[['note',team.id,14,'Fix UTC'],['repair',team.id,14,'Fix UTC']]);
});

test('history and sign-out drop private details and all live controls',()=>{
  const history={...team,historical:true,tree:'private path'};
  const p=panel({...snapshot,busy:false,teams:[history]});
  assert.match(p.text(),/Read-only summary/);
  assert.match(p.text(),/Interrupted/);
  assert.doesNotMatch(p.text(),/private path|Use UTC|Dates|dates\.js|Open review|Approve team|Cancel team|Start repair|Add note/);
  p.update({...initialTeamSnapshot(),error:'forbidden'});
  assert.doesNotMatch(p.text(),/Team #|New team|Refresh/);
  assert.match(p.text(),/owner session/);
  assert.deepEqual(p.calls,[]);
});
