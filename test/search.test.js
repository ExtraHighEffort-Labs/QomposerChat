import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scratch } from '../bench/harness.js';
import { tasks } from '../bench/search-fixtures.js';
import { calls } from '../bench/call-fixtures.js';
import { harness, runtime } from '../scripts/harness.js';
import { IndexClient } from '../src/intelligence/client.js';
import { callerIntent, renderCallers, searchRequest } from '../src/intelligence/search.js';

const {rgPath: binary} = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
const row = {path:'app.ts',lineNumber:1,line:'export function chargeAccount(){}'};
const result = {content:[{type:'text',text:'Found 1 match'}],meta:{shape:'matches',total:1,truncated:false},
  value:{matches:[row]},isError:false};
const exec = {arguments:{pattern:'chargeAccount'},signal:new AbortController().signal};
const decision = {kind:'accept'};
const intent = callerIntent('Which files call chargeAccount?');

test('only the human caller question and a matching simple identifier qualify',()=>{
  for(const q of ['hello','Find the definition of chargeAccount','What literal does chargeAccount return?',
    'Search for the literal text calls chargeAccount', 'Explain this source file', 'Exact matches for calls to chargeAccount',
    'Where is chargeAccount used? Do not include callers.']) assert.equal(callerIntent(q),undefined);
  for(const q of ['What calls chargeAccount?','Where is chargeAccount used?', 'Who invokes chargeAccount?',
    'What would break if we changed chargeAccount?','What is the impact of replacing chargeAccount?']) {
    assert.equal(searchRequest(callerIntent(q),exec,result,decision).query?.symbol,'chargeAccount',q);
  }
  for(const pattern of ['charge','ch.*','ChargeAccount','foo|bar','chargeAccount$','\\bchargeAccount\\b'])
    assert.equal(searchRequest(intent,{...exec,arguments:{pattern}},result,decision).skip,'pattern');
});

test('search cannot replace an error, filtered projection, cancellation, partial, broad or nested call',()=>{
  const check = (e,r,d)=>assert(searchRequest(intent,{...exec,...e},{...result,...r},d??decision).skip);
  for (const e of [{host:{}},{parent:{}},{signal:AbortSignal.abort()}]) check(e);
  for (const r of [{isError:true},{content:[{type:'text',text:'… (line truncated)'}]},{meta:{...result.meta,truncated:true}},
    {value:{matches:[row],incomplete:''}},{value:{matches:[]},meta:{...result.meta,total:0}},
    {value:{matches:Array(25).fill(row)},meta:{...result.meta,total:25}}]) check({},r);
  check({arguments:{...exec.arguments,context:1}});
  for(const d of [{kind:'block'},{...decision,content:[]},{...decision,value:{}}]) check({},{},d);
});

test('rendering bounds whole locations, counts omissions and never outputs source or call arguments',()=>{
  const refs=Array.from({length:9},(_,i)=>({file:'宛'.repeat(38)+i+'.ts',line:18,name:'bill',secret:'NEVER'}));
  const section=renderCallers('chargeAccount',refs);
  assert(Buffer.byteLength(section.text)<=512);
  assert(section.rows.length>0 && section.rows.length<=4);
  assert.match(section.text,/Additional sites omitted/);
  assert.doesNotMatch(section.text,/NEVER|�/);
  assert.equal(renderCallers('chargeAccount',[]),undefined);
  assert.equal(renderCallers('chargeAccount',[{...refs[0],file:'z'.repeat(530)}]),undefined);
});

test('the expression budget preserves every original location and the omission notice',()=>{
  const refs=Array.from({length:5},(_,i)=>({file:'code/step'+i+'.ts',line:18,name:'bill'}));
  const call='bill('+'都'.repeat(48)+')';
  const expressions=new Map(refs.map(site=>[site.file+':18',call]));
  const original=renderCallers('chargeAccount',refs);
  const preview=renderCallers('chargeAccount',refs,expressions);
  assert.equal(original.expressionCount,0);
  assert.deepEqual(preview.rows,original.rows);
  assert.equal(preview.rows.length,4);
  assert(preview.expressionCount>0 && preview.expressionCount<4);
  assert(Buffer.byteLength(preview.text)<=512);
  assert.equal(preview.text.replaceAll(call,'bill'),original.text);
  assert.match(preview.text,/Additional sites omitted/);
});

function setup(t,files,allow=()=>true) {
  const home=scratch(),root=join(home,'workspace');
  const write=(name,data)=>{
    const path=join(root,name);
    mkdirSync(join(path,'..'),{recursive:true});
    writeFileSync(path,data);
  };
  for (const [file,data] of Object.entries(files)) write(file,data);
  const client=new IndexClient({root,home,binary,allow});
  t.after(()=>client.stop());
  return {root,home,client,write};
}
function query(files,symbol) {
  const hits=Object.entries(files).flatMap(([file,text])=>text.split('\n').map((source,i)=>({file,source,line:i+1})))
    .filter(h=>h.source.includes(symbol));
  return {kind:'search',symbol,hits,visible:hits.map(h=>h.file+':'+h.line),scoped:false};
}

for(const c of calls) {
  test('call preview for '+c.id+' matches only the verified expression and keeps metadata clean',async t=>{
    const {client}=setup(t,c.files);
    const q=query(c.files,c.pattern);
    assert(callerIntent(c.prompt)?.has(c.pattern));
    const normal=await client.ask(q);
    assert.equal(normal.expressions,undefined);
    const result=await client.ask({...q,withExpressions:true});
    assert.deepEqual(result.locations,[{file:c.file,line:c.line,name:c.alias}]);
    assert.deepEqual(result.locations,normal.locations);
    const key=c.file+':'+c.line;
    assert.deepEqual([...result.expressions],[[key,c.expression]]);
    assert.equal(c.files[c.file].split('\n')[c.line-1].includes(c.expression),true);
    assert(renderCallers(c.pattern,result.locations,result.expressions).text.endsWith(key+' via '+c.expression));
    const covered=await client.ask({...q,withExpressions:true,visible:[...q.visible,key]});
    assert.equal(covered.reason,'nothing-new');
    assert.equal(covered.expressions,undefined);
  });
}

test('a preview is a complete syntax node, even with shared lines, nested calls and line breaks',async t=>{
  const files={
    'api.ts':'export function issueReceipt(n:number){return n}',
    'desk.ts':'import {issueReceipt as bill} from "./api";\n'+
      'const unrelated = 998; verify(bill(round(cart.total) + 2)); other(4711); // skip me\n'+
      'bill(\r\n  invoice.tax +\r\n  fees\r\n);\n'+
      'bill?.(customer.limit);',
  };
  const {client}=setup(t,files);
  const r=await client.ask({...query(files,'issueReceipt'),withExpressions:true});
  assert.deepEqual([...r.expressions],[
    ['desk.ts:2','bill(round(cart.total) + 2)'],
    ['desk.ts:3','bill( invoice.tax + fees )'],
    ['desk.ts:7','bill?.(customer.limit)'],
  ]);
});

test('unsafe and oversized arguments fall back to the alias without spilling code',async t=>{
  const files={'origin.ts':'export function saveDraft(input:unknown){}'};
  const {client,write}=setup(t,files);
  const q={...query(files,'saveDraft'),withExpressions:true};
  for(const input of ['"DO_NOT_PRINT"',"'DO_NOT_PRINT'",'\x60DO_NOT_PRINT\x60',
    '/DO_NOT_PRINT/i','1 /* DO_NOT_PRINT */','1, // DO_NOT_PRINT\n2','() => doWork()',
    'x\u000b+ y','x'.repeat(170),'字'.repeat(55),'x'.repeat(530)]){
    write('entry.ts','import {saveDraft as save} from "./origin";\nsave('+input+');');
    const r=await client.ask(q);
    assert.equal(r.expressions?.size,0,input.slice(0,24));
    assert.deepEqual(r.locations,[{file:'entry.ts',line:2,name:'save'}]);
    assert.equal(renderCallers('saveDraft',r.locations,r.expressions).expressionCount,0);
  }
  // An unquoted bidi override here creates a parse error. The entire site
  // must be withheld when the compiler cannot establish a valid call.
  write('entry.ts','import {saveDraft as save} from "./origin";\nsave(x\u202ey);');
  const invalid=await client.ask(q);
  assert.deepEqual(invalid.locations,[]);
  assert.equal(invalid.expressions,undefined);
});

test('edits and read permission changes invalidate preview text in a warm service',async t=>{
  const c=calls[4];
  let denied=false;
  const {client,write}=setup(t,c.files,f=>!denied||f!==c.file);
  const q={...query(c.files,c.pattern),withExpressions:true};
  const key=c.file+':'+c.line;
  assert.equal((await client.ask(q)).expressions.get(key),c.expression);
  write(c.file,c.files[c.file].replace('173','427'));
  assert.equal((await client.ask(q)).expressions.get(key),'schedule(motor.id, 427)');
  denied=true;
  const r=await client.ask(q);
  assert.equal(r.expressions,undefined);
  assert.deepEqual(r.locations,[]);
});

for(const c of tasks) {
  test('worker resolves expected binding or abstains for '+c.id,async t=>{
    const {client}=setup(t,c.files);
    const q=query(c.files,c.pattern);
    const r=await client.ask(q);
    assert(!r.error,r.error);
    if (!c.site) {
      assert.equal(r.locations.length,0);
      if(c.id==='collision') assert.equal(r.reason,'ambiguous');
      return;
    }
    assert.equal(r.locations.length,1,JSON.stringify(r.locations));
    const site=r.locations[0];
    assert.equal(site.file+':'+site.line+' via '+site.name,c.site);
    const visible=[...q.visible,site.file+':'+site.line];
    assert.equal((await client.ask({...q,visible})).reason,'nothing-new');
    if(c.id==='renamed-export') {
      assert.equal((await client.ask({...q,scoped:true})).reason,'nothing-new');
      assert.equal((await client.ask({...q,hits:q.hits.filter(h=>h.file!=='pier.ts')})).reason,'definition-outside');
    }
  });
}

test('changed, restricted, deleted and ignored callers never survive via the warmed service',async t=>{
  let restricted=false;
  const files={
    'api.ts':'export function getParcelValue(){return 1}',
    'use.ts':'import {getParcelValue as cost} from "./api";\nexport const x=cost()',
    'test/mock.ts':'import {getParcelValue as call} from "../api";\ncall()',
    'private.ts':'import {getParcelValue as fake} from "./api";\nfake()',
    'report.ts':'import {getParcelValue as show} from "./api";\nconst ref = show;',
  };
  const {client,write,root,home}=setup(t,{...files,'.gitignore':'private.ts\n'},f=>!(restricted&&f==='use.ts'));
  const q=query({'api.ts':files['api.ts']},'getParcelValue');
  assert.deepEqual((await client.ask(q)).locations,[{file:'use.ts',line:2,name:'cost'}]);
  restricted=true;
  assert.deepEqual((await client.ask(q)).locations,[]);
  restricted=false;
  write('use.ts','import {getParcelValue as amount} from "./api";\n\namount()');
  assert.deepEqual((await client.ask(q)).locations,[{file:'use.ts',line:3,name:'amount'}]);
  write('api.ts','export function getParcelValue(){return 8}');
  assert.equal((await client.ask(q)).reason,'changed');
  write('api.ts',files['api.ts']);
  renameSync(join(root,'use.ts'),join(home,'gone.ts'));
  assert.deepEqual((await client.ask(q)).locations,[]);
});

test('a type, callback, comment, local shadow and unrelated method are never direct calls',async t=>{
  const files={
    'origin.ts':'export function sendParcel(){return 1}',
    'ref.ts':'import {sendParcel as go} from "./origin";\nexport const a=[go];\na[0]();\n// go()\nexport type Sig=typeof go;',
    'shadow.ts':'import {sendParcel as go} from "./origin";\nfunction inner(go:()=>void){go()}\nconst x={go:()=>5};x.go()',
    'case.spec.ts':'import {sendParcel as go} from "./origin";\ngo()',
  };
  const {client}=setup(t,files);
  assert.equal((await client.ask(query(files,'sendParcel'))).reason,'nothing-new');
});

test('a new full result with a different identifier cannot receive a late reply',async t=>{
  const c=tasks[0], {client}=setup(t,c.files);
  assert.equal((await client.ask(query(c.files,c.pattern),{timeout:1})).error,'timeout');
  const other=await client.ask(query(c.files,'currentWindow'));
  assert.equal(other.reason,'nothing-new');
  assert.deepEqual(other.locations,[]);
});

test('cancelling a search during read checks discards the result and permits a fresh search',async t=>{
  const c=tasks[1], stop=new AbortController();
  const {client}=setup(t,c.files,()=>{stop.abort();return true;});
  const q=query(c.files,c.pattern);
  const aborted=await client.ask(q,{signal:stop.signal});
  assert.equal(aborted.error,'cancelled');
  assert.equal(aborted.locations,undefined);
  const accepted=await client.ask(q);
  assert.deepEqual(accepted.locations,[{file:'checkout.ts',line:14,name:'net'}]);
});

test('a renamed export in a subdirectory respects scope and fresh intermediate bindings',async t=>{
  const files={
    'api/left.ts':'export function makeVoucher(){return 4}',
    'api/right.ts':'export function otherVoucher(){return 9}',
    'api/index.ts':'export {makeVoucher as voucher} from "./left";',
    'src/use.ts':'import {voucher as create} from "../api";\nexport const amount=create();',
  };
  const {client,write}=setup(t,files);
  const q=query(files,'makeVoucher');
  assert.deepEqual((await client.ask(q)).locations,[{file:'src/use.ts',line:2,name:'create'}]);
  assert.equal((await client.ask({...q,scoped:true})).reason,'nothing-new');
  files['api/index.ts']='export {otherVoucher as voucher} from "./right";';
  write('api/index.ts',files['api/index.ts']);
  assert.equal((await client.ask(query(files,'makeVoucher'))).reason,'nothing-new');
});
