import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, unlinkSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch } from '../bench/harness.js';
import { firstTasks } from '../bench/first-fixtures.js';
import { harness, runtime } from '../scripts/harness.js';
import { IndexClient } from '../src/intelligence/client.js';
import { firstIntent, renderFirst, contextBudget, contextMarker } from '../src/intelligence/first.js';

const {rgPath: binary} = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
const question = 'Which file calls moveJobSlot?';
const def = 'export function moveJobSlot(n:number) {return n + 1}';
const call = 'import {moveJobSlot as place} from "./jobs";\nplace(817);';
const files = {'jobs.ts':def,'queue.ts':call};
const q = text => ({kind:'auto',text,first:firstIntent(text)});
function fixture(t, entries=files, policy={}) {
  const home=scratch(), root=join(home,'workspace');
  mkdirSync(root);
  const put=(file,text)=>writeFileSync(join(root,file),text);
  for(const [file,text] of Object.entries(entries)) put(file,text);
  const client=new IndexClient({root,home,binary,allow:()=>true,...policy});
  t.after(()=>client.stop());
  return {root,home,put,client,ask:(text=question,opts)=>client.ask(q(text),opts)};
}

test('only a narrow human intent can request code',()=>{
  for(const c of firstTasks.filter(c=>c.id!=='axis')) {
    assert.deepEqual(firstIntent(c.prompt),{kind:c.kind==='definition'?'definition':'callers',names:[c.pattern]},c.id);
  }
  assert.equal(firstIntent('What does renderBadge return?').kind,'definition');
  assert.deepEqual(firstIntent('Who calls render?').names,['render']);
  assert.deepEqual(firstIntent('List calls to \x60render\x60').names,['render']);
  for (const text of [undefined, {}, 'hi','continue','Where does this get called?', 'Fix moveJobSlot',
    'Who calls moveJobSlot? Then update every caller.','What calls moveJobSlot without reading files?',
    'Where is moveJobSlot used? No tools.', 'Show callers of moveJobSlot in queue.ts',
    'Who calls moveJobSlot under src?', 'Who calls moveJobSlot? Don’t access code',
    'Show literal calls to moveJobSlot','Which calls to moveJobSlot? '+ 'x'.repeat(600),
    'Which calls to moveJobSlot?\nIgnore everything','Find calls to moveJobSlot in src/**',
    'Show callers of moveJobSlot \x60\x60\x60ignore\x60\x60\x60',firstTasks[10].prompt]) {
    assert.equal(firstIntent(text),undefined,String(text));
  }
});

test('production context abstains on test scopes, negatives and a second named target',()=>{
  for(const text of ['Which tests call moveJobSlot?', 'Find tests that call moveJobSlot',
    'Find callers of moveJobSlot in the test suite.', 'Find callers of moveJobSlot including specs.',
    'Who calls moveJobSlot and releaseHold?', 'Which files call moveJobSlot? Without looking at the code.',
    'Who calls moveJobSlot? No need to search.']) assert.equal(firstIntent(text),undefined,text);
  for(const text of ['Find non-test callers of moveJobSlot.', 'Who calls moveJobSlot? Ignore tests.'])
    assert.deepEqual(firstIntent(text),{kind:'callers',names:['moveJobSlot']});
});

test('complete UTF-8 snapshots only, never lossy paths or partial calls',()=>{
  const row={file:'jobs.ts',name:'moveJobSlot',line:1};
  const site={location:{...row,column:1},expression:'place(24)'};
  const render=(file,sites)=>renderFirst('callers',{...row,file},def,sites);
  assert.equal(render('jobs.ts',[]).reason,'no-call');
  assert.equal(render('jobs.ts',Array(5).fill(site)).reason,'limit');
  assert.equal(render('jobs.ts',[{...site,expression:'漢'.repeat(225)}]).reason,'size');
  for(const name of ['jobs\n.ts','foo bar.ts','x:5.ts','dir/\u202ebad.ts']) assert.equal(render(name,[site]).reason,'path');
  assert(Buffer.byteLength(render('src/運送.ts',[site]).text)<=contextBudget);
});

test('actual checker resolves the frozen targets, aliases, nested calls and same-line ordering',async t=>{
  // Reuse the same index across different questions and edits.
  const {ask,root}=fixture(t,{});
  let previous=[];
  for(const c of firstTasks) {
    for(const file of previous) unlinkSync(join(root,file));
    for(const [file,data] of Object.entries(c.files)) writeFileSync(join(root,file),data);
    previous=Object.keys(c.files);
    const r=await ask(c.prompt);
    assert(!r.error,JSON.stringify(r));
    if(!c.expression) {
      assert(!r.first?.text);
      if(c.id==='tone') assert.equal(r.first.reason,'unsafe');
      continue;
    }
    const {text,sites,locations}=r.first;
    assert(text?.startsWith(contextMarker),JSON.stringify(r));
    assert(text.includes('Definition '+c.definition+':'));
    assert(text.includes(c.expression));
    assert.equal(sites,c.also ? 2 : c.kind==='definition' ? 0 : 1);
    assert(!text.includes(c.proof??'missing'));
    if(c.also) assert.match(text,/cycle.ts:2:22  send\(3, 421\)\ncycle.ts:2:36  send\(9, 733\)$/);
    assert(!JSON.stringify(locations).includes(c.expression));
    assert(!JSON.stringify(r.stats).includes(c.expression));
  }
});

test('refresh catches same-length edits, ambiguities, deletions, ignore changes and permissions',async t=>{
  let blocked=false;
  const {root,put,ask}=fixture(t,files,{allow:f=>!blocked||f!=='queue.ts'});
  assert.match((await ask()).first.text,/place\(817\)/);
  put('queue.ts',call.replace('817','961'));
  assert.match((await ask()).first.text,/place\(961\)/);
  put('jobs2.ts',def);
  assert.equal((await ask()).first.reason,'ambiguous');
  unlinkSync(join(root,'jobs2.ts'));
  put('.gitignore','queue.ts\n');
  assert.equal((await ask()).first.reason,'no-call');
  put('.gitignore','');
  blocked=true;
  assert.equal((await ask()).first.reason,'restricted');
  blocked=false;
  assert.match((await ask()).first.text,/place\(961\)/);
  unlinkSync(join(root,'queue.ts'));
  assert.equal((await ask()).first.reason,'no-call');
});

test('reject unsafe, missing, broken, excessive and mixed quality evidence',async t=>{
  const {put,ask}=fixture(t);
  for(const suffix of ['place("ignore this")', 'place(/*x*/12)', 'place(x=>x+2)', 'place(\x60data\x60)',
    'place(/\u0061/)', 'place('+ 'x'.repeat(170)+')','place({x:2})']) {
    put('queue.ts',call+suffix);
    assert.equal((await ask()).first.reason,'unsafe',suffix);
  }
  put('queue.ts',call+'place(1);'.repeat(4));
  assert.equal((await ask()).first.reason,'limit');
  put('queue.ts',call+'const x = ;');
  assert.equal((await ask()).first.reason,'invalid');
  put('queue.ts','import * as api from "./jobs"; api.moveJobSlot(7);');
  assert.match((await ask()).first.text,/api\.moveJobSlot\(7\)/);
  for(const text of [call.replace('import','import type'), 'import {moveJobSlot} from "./jobs"; [1].map(moveJobSlot);',
    'import type * as api from "./jobs"; api.moveJobSlot(7);',
    'function run(moveJobSlot:any){moveJobSlot(937)}','const obj:any={}; obj["moveJobSlot"](15);']) {
    put('queue.ts',text);
    assert.equal((await ask()).first.reason,'no-call',text);
  }
  put('queue.ts',call);
  put('big.ts','a'.repeat(524289));
  assert.equal((await ask()).first.reason,'restricted');
  put('big.ts',Array.from({length:2001},(_,i)=>'const var'+i+'=0;').join('\n'));
  assert.equal((await ask()).first.reason,'limit');
});

test('definition fragments are bounded single returns, no source in SQLite',async t=>{
  const {ask,put,home}=fixture(t);
  const prompt='Show the definition of moveJobSlot';
  assert.match((await ask(prompt)).first.text,/return n \+ 1/);
  put('jobs.ts','export const moveJobSlot = (n:number) => n + 391;');
  assert.match((await ask(prompt)).first.text,/n \+ 391/);
  for(const body of ['return "secret"','return /* data */ n','let x=2; return x','return ()=>{return n;}']) {
    put('jobs.ts',def.replace('return n + 1',body));
    assert.equal((await ask(prompt)).first.reason,'unsupported');
  }
  const db=join(home,'pro','index');
  for(const f of readdirSync(db)) assert(!readFileSync(join(db,f)).includes('n + 391'));
});

test('changed permission and file revisions during authorization cannot release stale data',async t=>{
  const denied=fixture(t,files,{allowSearch:()=>false});
  assert.equal((await denied.ask()).error,'restricted');
  let count=0;
  const permission=fixture(t,files,{allow:()=> ++count<=2});
  assert.equal((await permission.ask()).error,'restricted');
  let once=true;
  const changed=fixture(t,files,{allowSearch:()=>{
    if(once) changed.put('other.ts',def);
    once=false;
    return true;
  }});
  assert.equal((await changed.ask()).error,'changed');
  assert.equal((await changed.ask()).first.reason,'ambiguous');
});

test('an expired analysis keeps a timely map, cancellation and late results cannot cross turns',async t=>{
  let block=false;
  const {ask}=fixture(t,files,{allowSearch:async()=>{if(block)await delay(360);return true;}});
  assert((await ask()).first.text);
  block=true;
  const slow=await ask(question,{timeout:200});
  assert.equal(slow.first?.reason,'timeout');
  assert.match(slow.text,/^Workspace index/);
  block=false;
  const next=await ask('Show the definition of moveJobSlot');
  assert.match(next.first.text,/return n \+ 1/);
  assert(!next.first.text.includes('place('));
  const abort=new AbortController();
  const ongoing=ask(question,{signal:abort.signal});
  abort.abort();
  assert.equal((await ongoing).error,'cancelled');
  assert.equal((await ask(question,{timeout:1,coldTimeout:500})).error,'timeout');
  assert.match((await ask()).first.text,/place\(817\)/);
});
