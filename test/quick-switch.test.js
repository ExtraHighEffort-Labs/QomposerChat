import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import { originalCommands } from '../bench/quick-switch.js';
import { quickSwitchCommands } from '../src/ui/quick-switch.js';
import * as sessions from '../src/ui/sessions.js';

function fixture() {
  const spaces = {items:[
    {workspaceId:'empty',title:'Empty',sessionIds:[]},
    {workspaceId:'a',title:'Orchid',sessionIds:['locked','first','second']},
    {workspaceId:'b',title:'Orchid',sessionIds:['third']},
    {workspaceId:'c',title:'Other',sessionIds:['blocked']},
  ],pinnedSessionIds:['second','child','external','hidden'],archivedSessionIds:['hidden']};
  const byId = {
    locked:{formatStatus:'migration-required'}, first:{title:'Review'}, second:{title:'Review'},
    third:{title:'Σχέδιο'}, blocked:{formatStatus:'migration-required'}, hidden:{title:'Archived chat'}, blank:{blank:true},
    side:{origin:'side'}, orphan:{title:'Notes'}, child:{origin:'subagent'},
  };
  for (const [id,session] of Object.entries(byId)) Object.assign(session,{id,updatedAt:5});
  const list = {phase:'ready',ids:[...Object.keys(byId),'first'],byId,projectionsBySession:{
    first:{values:{subagentCatalog:[{id:'child',label:'Review',mode:'continuable'},
      {id:'external',mode:'external'},{id:'hidden',mode:'one-shot'},{id:'child',mode:'continuable'}]}},
    blocked:{values:{subagentCatalog:[{id:'branch',label:'Worker',mode:'one-shot'}]}},
  }};
  return {list,spaces};
}

function trace(build, input) {
  const calls = [];
  const api = {board:()=>calls.push('board'),create:()=>calls.push('create'),
    createIn:id=>calls.push('create '+id),open:row=>calls.push(row.address)};
  const commands = build({...input,api});
  assert.equal(calls.length,0);
  return commands.map(({icon,title,hint,row,run},i)=>{
    run();
    assert.equal(calls.length,i+1);
    return {icon,title,hint,row:row?.id,action:calls[i]};
  });
}

test('Quick switch preserves permissions, order, row identity, search and every action',()=>{
  const {list,spaces} = fixture();
  for (const phase of ['pending','ready','disconnected']) {
    const rows = sessions.sessionIndex({...list,phase},spaces,new Map());
    for (const canCreate of [false,true]) {
      const input = {rows,spaces,ready:phase==='ready',canCreate};
      for (const query of ['', ' \t ', 'orCH   REV', '  PROJECT\tORCH ', 'σχέ', 'session note',
        'Monit AG', 'workspace new', 'other', 'unavailable']) {
        const args = {...input,query};
        assert.deepEqual(trace(quickSwitchCommands,args),trace(originalCommands,args));
      }
      const actions = trace(quickSwitchCommands,{...input,query:''}).map(c=>c.action);
      assert.deepEqual(actions,phase!=='ready' ? ['board'] : [
        'board',...(canCreate ? ['create','create empty'] : []),'first','third',...(canCreate ? ['create c'] : []),
        {parentSessionId:'first',childSessionId:'child',mode:'continuable'},'second','first','third',
        {parentSessionId:'blocked',childSessionId:'branch',mode:'one-shot'},'orphan',
      ]);
    }
  }
});

test('filter before limiting, with stable late pins on either side of the 60 result boundary',()=>{
  for (const count of [0,1,58,59,60,61,150,500]) {
    const rows = Object.freeze(Array.from({length:count},(_,i)=>({
      id:i,title:'Shared '+i,canOpen:true,pinned:i>=60 && i%2===0,
    })));
    for (const query of ['', 'shared', 'SHARED 499', 'nothing']) {
      const input = {rows,spaces:{items:[]},ready:true,canCreate:true,query,api:{}};
      const actual = quickSwitchCommands(input), expected = originalCommands(input);
      assert.equal(actual.length,expected.length);
      if (query==='shared') assert.equal(actual.length,Math.min(count,60));
      actual.forEach((item,i)=>assert.equal(item.row,expected[i].row));
    }
  }
});

test('project eligibility scans each row at most once and stops at the result limit',()=>{
  const items = Array.from({length:1000},(_,i)=>({workspaceId:i,title:'Workspace '+i}));
  let visits = 0;
  const rows = Array.from({length:20000},(_,i)=>({
    project:items[i%items.length],parent:i<19000 ? 'parent' : undefined,
    get canOpen() {visits++; return true},
    get title() {throw Error('Should stop before session results')},
  }));
  const input = {rows,spaces:{items},ready:true,canCreate:false,query:'',api:{}};
  const commands = quickSwitchCommands(input);
  assert.equal(commands.length,60);
  assert.equal(commands.at(-1).title,'Workspace 58');
  assert(visits<=rows.length);
  visits = 0;
  assert.equal(quickSwitchCommands({...input,canCreate:true}).length,60);
  assert.equal(visits,0);
});

test('a pinned child keeps its explicit workspace and direct parent without granting folder access',()=>{
  const {list,spaces} = fixture();
  spaces.items[0].sessionIds.push('child');
  list.projectionsBySession.child={values:{subagentCatalog:[{id:'nested',label:'Nested',mode:'one-shot'}]}};
  const rows = sessions.sessionIndex(list,spaces,new Map());
  const input = {rows,spaces,ready:true,canCreate:false,query:'empty'};
  const commands = trace(quickSwitchCommands,input);
  assert.deepEqual(commands,trace(originalCommands,input));
  assert.deepEqual(commands.map(item=>item.action),[
    {parentSessionId:'first',childSessionId:'child',mode:'continuable'},
    {parentSessionId:'child',childSessionId:'nested',mode:'one-shot'},
  ]);
  assert.deepEqual(commands.map(item=>item.icon),['pin','branch']);
});

test('an empty pin list bounds a broad search, while a late pin can still win',()=>{
  let reads=0;
  const rows = Array.from({length:500},(_,i)=>({
    id:i,title:'Match '+i,pinned:false,get canOpen(){reads++;return true},
  }));
  const input = {rows,spaces:{items:[],pinnedSessionIds:[]},ready:true,canCreate:false,query:'match',api:{}};
  const results = quickSwitchCommands(input);
  assert.equal(results.length,60);
  assert.equal(reads,60);
  rows.at(-1).pinned=true;
  input.spaces.pinnedSessionIds=[rows.at(-1).id];
  assert.equal(quickSwitchCommands(input)[0].row,rows.at(-1));
});

// Exercise the actual JSX handlers against synthetic stores. Only the hook state
// and the dialog's close method are needed here, without a browser or a provider.
function palette(window) {
  const source = readFileSync(new URL('../src/ui/workspace.jsx',import.meta.url),'utf8');
  const script = new Script(transformSync(source+'\nexport { QuickSwitch };',{loader:'jsx',format:'cjs'}).code);
  const data = fixture(), statuses = new Map(), calls = [], hooks = [], module = {};
  let cursor, input, options, alert, link, searches=0, folderIcons=0, canCreate=true;
  const React = {
    useRef:()=>({current:{close:()=>calls.push('close')}}),useId:()=>'id',useEffect(){},useLayoutEffect(){},
    useCallback:fn=>fn,useSyncExternalStore:(_,snapshot)=>snapshot(),
    useMemo(fn,deps) {
      const i = cursor++;
      if (!hooks[i] || deps.some((d,j)=>d!==hooks[i].deps[j])) hooks[i]={deps,value:fn()};
      return hooks[i].value;
    },
    useState(initial) {
      const i = cursor++;
      hooks[i] ??= initial;
      return [hooks[i],value=>{hooks[i]=value}];
    },
    createElement(type,props,...children) {
      if (props?.name==='folder') folderIcons++;
      if (type==='input') input=props;
      if (props?.role==='option') options.push(props);
      if (props?.role==='alert') alert={...props,text:children.join('')};
      if (type==='a') link={...props,text:children.join('')};
    },
  };
  script.runInNewContext({module,React,window,require:name=>({
    './sessions.js':sessions,'./quick-switch.js':{quickSwitchCommands(args){searches++;return quickSwitchCommands(args)}},
  })[name] ?? {}});
  const ctx = {sessions:{list:{getSnapshot:()=>data.list}},workspaces:{list:{getSnapshot:()=>data.spaces}},
    uiSession:{sessionStatus:{getSnapshot:()=>statuses}}};
  const api = {open:row=>calls.push(row.id),board:()=>calls.push('board'),create:()=>calls.push('create')};
  function render() {
    cursor=0; options=[]; alert=link=undefined;
    module.exports.QuickSwitch({ctx,api,canCreate});
    const selected = options.findIndex(o=>o['aria-selected']);
    assert.equal(input['aria-activedescendant'],options[selected]?.id);
    return selected;
  }
  function press(key, extra={}) {
    let prevented=false;
    input.onKeyDown({key,preventDefault(){prevented=true},...extra});
    return prevented;
  }
  return {render,press,data,calls,size:()=>options.length,type:value=>input.onChange({target:{value}}),
    recovery:()=>({alert,link,description:input['aria-describedby']}),
    allowCreate:value=>{canCreate=value},counts:()=>({searches,folderIcons})};
}

test('keyboard selection wraps, reuses option content, ignores IME and follows changing access',()=>{
  const {render,press,data,calls,size,type,allowCreate,counts} = palette();
  assert.equal(render(),0);
  assert(press('ArrowUp'));
  assert.equal(render(),size()-1);
  assert(press('ArrowDown'));
  assert.equal(render(),0);
  assert.deepEqual(counts(),{searches:1,folderIcons:4});
  assert(!press('Enter',{nativeEvent:{isComposing:true}}));
  type('Empty');
  assert.equal(render(),0);
  allowCreate(false);
  assert.equal(render(),-1);
  assert(!press('Enter'));
  type('review orchid');
  assert.equal(render(),0);
  assert(press('ArrowDown'));
  assert.equal(render(),1);
  data.list={...data.list,phase:'pending'};
  assert.equal(render(),-1);
  assert(!press('Enter'));
  data.list={...data.list,phase:'ready'};
  assert.equal(render(),1);
  assert(press('Enter'));
  assert.deepEqual(calls,['close','second']);
});

test('the first workspace snapshot gates archived rows without blocking global keyboard actions',()=>{
  for (const canCreate of [true,false]) {
    const {render,press,data,calls,type,allowCreate} = palette();
    data.spaces={phase:'pending',state:'loading',items:[],archivedSessionIds:[],pinnedSessionIds:[]};
    allowCreate(canCreate);
    assert.equal(render(),0);
    type('Archived chat');
    assert.equal(render(),-1);
    assert(!press('Enter'));
    type('');
    assert.equal(render(),0);
    assert(!press('Escape'));
    assert(press('ArrowUp'));
    assert.equal(render(),canCreate?1:0);
    assert(press('Enter'));
    assert.deepEqual(calls,['close',canCreate?'create':'board']);
  }
});

test('phase-less stores and reconnects with a complete snapshot keep session keyboard navigation',()=>{
  for (const snapshot of [{},{phase:'ready',state:'loading'}]) {
    const {render,press,data,calls,type,allowCreate} = palette();
    data.spaces={...data.spaces,...snapshot};
    allowCreate(false);
    render();
    type('Archived chat');
    assert.equal(render(),-1);
    type('review orchid');
    assert.equal(render(),0);
    assert(press('Enter'));
    assert.deepEqual(calls,['close','child']);
  }
});

test('a failed first workspace load offers a clean new tab and keeps archived results hidden through recovery',()=>{
  const location={protocol:'https:',origin:'https://orbit.test',pathname:'/app/',search:'?pair=ignored',hash:'#ignored',
    reload:()=>assert.fail('must not unload this tab')};
  const {data,render,type,press,recovery,calls} = palette({location});
  const ready=data.spaces;
  data.spaces={phase:'pending',state:'loading',items:[],archivedSessionIds:[],pinnedSessionIds:[]};
  render();
  assert.equal(recovery().link,undefined);
  data.spaces={...data.spaces,state:'error'};
  assert.equal(render(),0); // An available global action must not hide the error.
  const {alert,link,description}=recovery();
  assert.equal(alert.text,'Couldn’t load projects.');
  assert.equal(description,alert.id);
  assert.equal(link.text,'Reload in a new tab');
  assert.equal(link.href,'https://orbit.test/app/');
  assert.equal(link.target,'_blank');
  assert.equal(link.rel,'noopener noreferrer');
  type('Archived chat');
  assert.equal(render(),-1);
  assert(!press('Enter'));
  assert(recovery().alert);
  assert.deepEqual(calls,[]);
  data.spaces={...ready,phase:'ready',state:'idle'};
  assert.equal(render(),-1);
  assert.deepEqual(recovery(),{alert:undefined,link:undefined,description:undefined});
  type('review orchid');
  assert.equal(render(),0);
  assert(press('Enter'));
  assert.deepEqual(calls,['close','child']);
});

test('project load failure does not offer web navigation in a desktop or custom transport',()=>{
  const location={protocol:'http:',origin:'http://localhost',pathname:'/'};
  for (const page of [{location,dshDesktop:{}},{location,__DSH_TRANSPORT__:{}},{location:{protocol:'file:'}}]) {
    const {data,render,recovery}=palette(page);
    data.spaces={...data.spaces,phase:'pending',state:'error'};
    render();
    assert(recovery().alert);
    assert.equal(recovery().link,undefined);
    data.spaces={...data.spaces,phase:'ready'};
    render();
    assert.equal(recovery().alert,undefined);
  }
});
