import test from 'node:test';
import assert from 'node:assert/strict';
import { checksView, currentProjects, patternError } from '../src/ui/checks-view.js';

const rows = ['a','b','other'].map(id=>({id,title:'Session '+id,canOpen:true,project:{title:'App',workspaceId:id}}));
const sources = [{sessionId:'a',root:'C:\\One\\App'},{sessionId:'b',root:'C:\\Two\\App'}];
const settings = {
  preset:'off',include:['**'],timeoutMs:15000,revision:'original',locked:false,
  presets:[
    {id:'off',label:'Off',command:''},
    {id:'node-test',label:'Node.js',command:'wrapper node --test'},
    {id:'npm-test',label:'npm',command:'wrapper npm.cmd test'},
    {id:'pytest',label:'pytest',command:'wrapper python -m pytest -p no:cacheprovider'},
    {id:'package-json',label:'Load package.json only',command:'read manifest'},
  ],
};
const change = {preset:'node-test',include:['src/**/*.js','package.json'],timeoutMs:120000,confirmed:true};

function fixture() {
  const calls = [];
  let view;
  const client = checksView((body,signal)=>{
    const reply = Promise.withResolvers();
    calls.push({body,signal,...reply});
    return reply.promise;
  },next=>{view=next});
  return {client,calls,get view(){return view},async respond(action,data) {
    calls.at(-1).resolve(data);
    await action;
  }};
}

test('project choices require both server eligibility and a visible, available parent session',async()=>{
  const f = fixture();
  assert.equal(f.calls.length,0);
  await f.respond(f.client.refresh([...rows,{id:'child',parent:'Session a',canOpen:true},{id:'closed',canOpen:false}]),
    {sources:[...sources,...['missing','child','closed'].map(sessionId=>({sessionId,root:'/elsewhere'}))]});
  assert.deepEqual(f.calls[0].body,{action:'projects'});
  assert.deepEqual(f.view.sources.map(({sessionId,root})=>({sessionId,root})),sources);
  f.client.select('other');
  assert.equal(f.calls.length,1);
  await f.respond(f.client.select('a'),{...settings,extra:'private'});
  assert.deepEqual(f.calls[1].body,{action:'settings',sessionId:'a'});
  assert.deepEqual(f.view.settings,settings);
  assert.equal(f.view.settings.presets[1].command,'wrapper node --test');
});

test('same-name sessions remain distinguishable and a disconnected or moved workspace disappears',async()=>{
  const f = fixture();
  const same = rows.map(row=>({...row,title:'Untitled'}));
  await f.respond(f.client.refresh(same),{sources:sources.map(item=>({...item,root:'/app'}))});
  const choices = currentProjects(f.view.sources,same);
  assert.notEqual(choices[0].label,choices[1].label);
  assert.deepEqual(currentProjects(choices,[{...same[0],canOpen:false},{...same[1],project:{workspaceId:'moved'}}]),[]);
  assert.deepEqual(currentProjects(choices,[same[1]]),[choices[1]]);
});

test('save carries only the chosen preset, filters, timeout, session and latest revision',async()=>{
  const f = fixture();
  await f.respond(f.client.refresh(rows),{sources});
  await f.respond(f.client.select('a'),settings);
  for (const invalid of [{confirmed:false},{confirmed:'yes'},{preset:'custom'},{include:['../app']},
    {timeoutMs:0},{timeoutMs:1.5},{timeoutMs:120001},{timeoutMs:'1'}]) {
    f.client.save('a',{...change,...invalid});
  }
  f.client.save('b',change);
  assert.equal(f.calls.length,2);
  const save = f.client.save('a',{...change,root:'/elsewhere',command:'ignored',revision:'ignored'});
  assert.deepEqual(f.calls.at(-1).body,{action:'save',sessionId:'a',revision:'original',
    preset:'node-test',include:change.include,timeoutMs:120000});
  f.client.save('a',change);
  f.client.select('b');
  f.client.refresh(rows);
  assert.equal(f.calls.length,3);
  await f.respond(save,{...settings,...change,revision:'new'});
  assert.equal(f.view.saved,true);
  await f.respond(f.client.save('a',{...change,preset:'off',timeoutMs:1}),
    {...settings,include:change.include,timeoutMs:1,revision:'off'});
  assert.deepEqual(f.calls.at(-1).body,{action:'save',sessionId:'a',revision:'new',
    preset:'off',include:change.include,timeoutMs:1});
  assert.equal(f.view.settings.preset,'off');
  assert.equal(f.calls.length,4);
});

test('switching, closing and signing out invalidate outstanding replies even when the transport resolves',async()=>{
  const f = fixture();
  await f.respond(f.client.refresh(rows),{sources});
  const first = f.client.select('a');
  await f.respond(f.client.select('b'),{...settings,locked:true});
  assert.equal(f.calls[1].signal.aborted,true);
  f.calls[1].resolve(settings);
  await first;
  assert.equal(f.view.sessionId,'b');
  assert.equal(f.view.settings.locked,true);
  f.client.save('b',change);
  assert.equal(f.calls.length,3);
  await f.respond(f.client.select('a'),settings);
  const pending = f.client.save('a',change);
  f.client.clear();
  assert.equal(f.calls.at(-1).signal.aborted,true);
  await f.respond(pending,settings);
  assert.deepEqual(f.view,{});
  const reload = f.client.refresh(rows);
  f.client.clear();
  await f.respond(reload,{sources});
  assert.deepEqual(f.view,{});
});

test('conflicts and unconfirmed saves discard stale choices without echoing errors or retrying',async()=>{
  for (const code of ['conflict','locked','forbidden','private']) {
    const f = fixture();
    await f.respond(f.client.refresh(rows),{sources});
    await f.respond(f.client.select('a'),settings);
    const save = f.client.save('a',change);
    f.calls.at(-1).reject(Object.assign(Error('private error text'),{code}));
    await save;
    assert.deepEqual(Object.keys(f.view),['error']);
    assert.doesNotMatch(f.view.error,/private/);
    f.client.save('a',change);
    f.client.select('a');
    assert.equal(f.calls.length,3);
  }
});

test('malformed or ambiguous responses never produce an editable form',async()=>{
  const f = fixture();
  for (const data of [null,{}, {sources:[...sources,...sources]}, {sources:[{sessionId:'a',root:''}]}]) {
    await f.respond(f.client.refresh(rows),data);
    assert.deepEqual(Object.keys(f.view),['error']);
  }
  for (const bad of [{preset:'other'},{presets:settings.presets.slice(1)},{locked:'false'},
    {revision:null},{include:['/absolute']},{timeoutMs:0}]) {
    await f.respond(f.client.refresh(rows),{sources});
    await f.respond(f.client.select('a'),{...settings,...bad});
    assert.deepEqual(Object.keys(f.view),['error']);
  }
  await f.respond(f.client.refresh(rows),{sources});
  await f.respond(f.client.select('a'),settings);
  await f.respond(f.client.save('a',change),settings);
  assert.deepEqual(Object.keys(f.view),['error']);
});

test('file triggers use distinct relative slash globs within the project limits',()=>{
  assert.equal(patternError(['**','lib/src/**/*.js','test/file name.js','a'.repeat(256)]),'');
  for (const bad of [[],[''],['src','src'],[' padded'],['bad\u202Ename'],['/file'],['C:\\app'],
    ['src//*'],['./test'],['src/../test'],['src/**.js'],['*.{js,ts}'],['?'],['[a]'],['a'.repeat(257)],
    Array.from({length:17},(_,i)=>String(i))]) assert.ok(patternError(bad));
});
