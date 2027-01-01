import test from 'node:test';
import assert from 'node:assert/strict';
import { projectGroup, useProjectGroup } from '../src/ui/project-group.js';
import { remoteRoot } from '../src/ui/remote-path.js';

test('Studio can use a private mount without duplicating a shared remote root',()=>{
  const doc=(primary,fallback)=>({querySelector:selector=>selector==='meta[name="orbit-root"]'
    ? primary && {content:primary} : {dataset:{root:fallback}}});
  assert.equal(remoteRoot(doc(null,'/desktop/')),'/desktop/');
  assert.equal(remoteRoot(doc('/main/','/desktop/')),'/main/');
  assert.equal(remoteRoot(doc(null,'//elsewhere.invalid/')),'/');
});
import { inventory } from '../src/ui/studio-state.js';

function fixture(t) {
  const doc=new EventTarget(), win=new EventTarget(), requests=[], states=[];
  doc.querySelector=()=>undefined;
  globalThis.document=doc;
  globalThis.window=win;
  const client=projectGroup('project',state=>states.push(state),(url,options)=>new Promise(resolve=>{
    requests.push({url,...options,respond:(data,code=200)=>resolve(new Response(data?JSON.stringify(data):null,
      {status:code,headers:{ETag:'"123"'}}))});
  }));
  t.after(()=>{client.dispose();delete globalThis.document;delete globalThis.window;});
  return {client,win,requests,states};
}
const data={workspaceId:'project',messages:[],members:[],revision:1};

test('a delayed recipient action cannot read or write a different project',async t=>{
  const {client,requests}=fixture(t);
  const prior=globalThis.React;
  globalThis.React={
    useRef:()=>({current:client}),useState:()=>[{}],useMemo:fn=>fn(),useLayoutEffect(){},useEffect(){},
  };
  t.after(()=>{ if(prior===undefined)delete globalThis.React; else globalThis.React=prior; });
  const previous=useProjectGroup('other');
  assert.equal(await previous.refresh(),undefined);
  await assert.rejects(previous.act({action:'lead',sessionId:'Atlas'}),/Project closed/);
  assert.equal(requests.length,0);
  const current=useProjectGroup('project');
  const read=current.refresh();
  assert.equal(requests.length,1);
  requests[0].respond(data);
  assert.deepEqual(await read,data);
});

test('a stale snapshot cannot replace a newer mutation, and the client clears all project data on signout',async t=>{
  const {client,win,requests,states}=fixture(t);
  const poll=client.refresh();
  const add=client.act({action:'post',text:'hello'});
  assert.equal(requests[0].signal.aborted,true);
  assert.equal(requests[1].headers['X-Orbit-Group'],'1');
  assert.equal(requests[1].mode,'same-origin');
  assert.equal(requests[1].url,'/orbit/group');
  requests[1].respond(data);
  await add;
  requests[0].respond({...data,revision:0});
  await poll;
  assert.deepEqual(states.at(-1).snapshot,data);
  const before=client.refresh();
  win.dispatchEvent(new Event('orbit:signout'));
  assert.equal(requests[2].signal.aborted,true);
  requests[2].respond(data);
  await before;
  assert.deepEqual(states.at(-1),{});
  await assert.rejects(client.act({action:'stop'}),{code:'stale'});
});

test('conditional refresh reuses unchanged data but never reuses a different project or revoked snapshot',async t=>{
  const {client,requests,states}=fixture(t);
  const fetch=async(body,code)=>{
    const pending=client.refresh();
    requests.at(-1).respond(body,code);
    await pending;
    return states.at(-1);
  };
  const first=await fetch(data);
  assert.equal((await fetch(null,204)).snapshot,first.snapshot);
  assert.equal(requests[1].headers['If-None-Match'],'"123"');
  assert.equal((await fetch({...data,workspaceId:'other'})).snapshot,undefined);
  await fetch(data);
  const revoked=await fetch({error:'forbidden'},403);
  assert.equal(revoked.snapshot,undefined);
  assert.equal(revoked.error.code,'forbidden');
});

test('empty named desks join the floor immediately, while provisional blanks and archived agents stay off',()=>{
  const list={phase:'ready',ids:['a','b','c'],byId:{},projectionsBySession:{}};
  for (const id of list.ids) list.byId[id]={id,title:id,blank:true};
  const spaces={phase:'ready',items:[{workspaceId:'one',sessionIds:list.ids}],archivedSessionIds:['c']};
  const rows=inventory(list,spaces,new Map(),true,new Set(['b','c']));
  assert.deepEqual(rows.map(r=>r.id),['b']);
});
