// DSH_PRO_OFFLINE=1 node bench/quick-switch.js
// Compare command construction on the same indexed rows, outside React and the DOM.
import assert from 'node:assert/strict';
import { matches, sessionIndex } from '../src/ui/sessions.js';
import { quickSwitchCommands } from '../src/ui/quick-switch.js';

// The original QuickSwitch computation from 9c74488, also used for differential tests.
export function originalCommands({rows,spaces,canCreate,query,api,ready}) {
  const commands=[
    {icon:'agents',title:'Agents',hint:'Monitor sessions',run:api.board},
    ...(ready&&canCreate?[{icon:'plus',title:'New session',hint:'Current workspace',run:api.create}]:[]),
    ...spaces.items.filter(project=>canCreate||rows.some(row=>row.canOpen&&!row.parent&&row.project===project)).map(project=>({icon:'folder',title:project.title,hint:'Project',run:()=>{
      const recent=rows.find(r=>r.project?.workspaceId===project.workspaceId&&!r.parent&&r.canOpen);
      if(recent) api.open(recent); else if(canCreate) api.createIn(project.workspaceId);
    }})).filter(item=>ready),
    ...rows.filter(row=>row.canOpen).sort((a,b)=>Number(b.pinned)-Number(a.pinned)).map(row=>({
      icon:row.pinned?'pin':row.parent?'branch':'chat',title:row.title,hint:row.project?.title??'Session',
      run:()=>api.open(row),row,
    })),
  ].filter(item=>matches(item.title+' '+item.hint,query)).slice(0,60);
  return commands;
}

function fixture(roots, children, projects, empty=0) {
  const items = Array.from({length:projects},(_,p)=>({workspaceId:'project-'+p,title:'Workspace '+p,sessionIds:[]}));
  const spaces = {items,pinnedSessionIds:[],archivedSessionIds:[]};
  const list = {phase:'ready',ids:[],byId:{},projectionsBySession:{}};
  const statuses = new Map();
  for (let i=0; i<roots; i++) {
    const parent = 'chat-'+i, subagentCatalog = [];
    items[i%(projects-empty)].sessionIds.push(parent);
    if (i%53===0) spaces.pinnedSessionIds.push(parent);
    for (let j=0; j<=children; j++) {
      const n = list.ids.length;
      const id = j ? parent+'-child-'+j : parent;
      const title = j ? 'Review changes for module '+j : 'Implement feature '+i+' and verify behavior';
      const age = (n%10 ? 86400000*(1+n%180) : 0) + (n%1440)*60000;
      const updatedAt = Date.UTC(2026,11,29,16)-age;
      list.ids.push(id);
      list.byId[id] = {id,title,updatedAt,...(j ? {origin:'subagent',parentId:parent} : {})};
      if (j) subagentCatalog.push({id,label:title,createdAt:updatedAt,mode:'one-shot'});
      statuses.set(id,n%211===0 ? {pendingInteraction:{kind:'approval'}} : n%101===0 ? {running:true}
        : n%31===0 ? {orbitLast:'failed'} : n%4===0 ? {running:false} : {orbitLast:'complete'});
    }
    if (children) list.projectionsBySession[parent] = {values:{subagentCatalog}};
  }
  const rows = sessionIndex(list,spaces,statuses);
  assert.equal(rows.length,roots*(children+1));
  return {rows,spaces,api:{},ready:true};
}

const describe = commands=>commands.map(({icon,title,hint,row})=>[icon,title,hint,row?.id]);
function measure(input) {
  const expected = describe(originalCommands(input));
  assert.deepEqual(describe(quickSwitchCommands(input)),expected);
  const samples = [[],[]];
  const variants = [originalCommands,quickSwitchCommands];
  for (let i=0; i<8; i++) {
    for (const k of [i%2,1-i%2]) {
      const start = performance.now();
      const commands = variants[k](input);
      const ms = performance.now()-start;
      if (i) samples[k].push(Number(ms.toFixed(4)));
      assert.deepEqual(describe(commands),expected);
      assert(commands.length<=60);
    }
  }
  const [before,after] = samples.map(raw=>({p50ms:raw.toSorted((a,b)=>a-b)[3],raw}));
  return {rows:input.rows.length,projects:input.spaces.items.length,canCreate:input.canCreate,
    query:input.query,shown:expected.length,before,after};
}

if (import.meta.main) {
  assert.equal(process.env.DSH_PRO_OFFLINE,'1');
  const inputs = [];
  for (const [roots,children,projects] of [[100,0,10],[1000,19,1000],[5000,19,1000]]) {
    const data = fixture(roots,children,projects);
    const lastRoot = data.rows.at(-1-children);
    for (const canCreate of [false,true]) {
      const late = {...data,canCreate,query:'verify '+lastRoot.id.slice(5)};
      assert.deepEqual(quickSwitchCommands(late).map(c=>c.row),[lastRoot]);
      inputs.push({...data,canCreate,query:''},late,{...data,canCreate,query:'no such item'});
    }
  }
  const sparse = fixture(1000,19,500,250);
  for (const canCreate of [false,true]) inputs.push({...sparse,query:'workspace 98',canCreate});
  const results = inputs.map(measure);

  // Instrument after timing. Count every canOpen read, including the original
  // rows.filter pass in addition to its per-project rows.some checks.
  inputs.forEach((input,i)=>{
    let reads = 0;
    const rows = input.rows.map(row=>({...row,get canOpen(){reads++; return row.canOpen}}));
    originalCommands({...input,rows});
    results[i].before.canOpenReads = reads;
    reads = 0;
    quickSwitchCommands({...input,rows});
    results[i].after.canOpenReads = reads;
    assert(reads<=2*rows.length);
  });
  console.log(JSON.stringify({node:process.version,at:new Date().toISOString(),
    method:'Indexed synthetic rows. Two warm-ups, then seven alternating before/after pairs in ms. Excludes selection, React and rendering.',
    results},null,2));
}
