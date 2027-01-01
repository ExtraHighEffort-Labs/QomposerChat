import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { failureAdvice } from '../src/failure-recovery.js';

const fail=(state,text,options={})=>failureAdvice(state,{text,exitCode:1,...options});
const assertion='AssertionError: invoice total differs';
const marker=/^\[Failure recovery\] /;

test('one advisory for a returning diagnostic across invocations, locations and durations',()=>{
  const state={};
  assert.equal(fail(state,'running tests\n\x1b[31m'+assertion+'\x1b[0m at a.js:4:1 (17ms)\n[exit code: 1]',
    {command:'npm test'}),undefined);
  assert.equal(fail(state,'AssertionError: other condition at a.js:4:1 (17ms)'),undefined);
  const hint=fail(state,assertion+' at a.js:110:27 (0.42s)\nnew stack',
    {command:'node --test a.js',exitCode:2});
  assert.match(hint,marker);
  assert.match(hint,/expected and actual/);
  for (let i=0;i<12;i++)
    assert.equal(fail(state,assertion+' at a.js:8:4 (7ms)'),undefined);
});

test('successful checks clear memory even with alarming output, inconclusive checks stay quiet',()=>{
  const state={};
  assert.equal(fail(state,assertion,{exitCode:null}),undefined);
  assert.equal(fail(state,assertion,{exitCode:undefined}),undefined);
  assert.equal(fail(state,assertion),undefined);
  assert.match(fail(state,assertion),marker);
  assert.equal(fail(state,assertion,{exitCode:0}),undefined);
  assert.equal(fail(state,assertion),undefined);
  assert.match(fail(state,assertion),marker);
  for (const text of ['',undefined,'(no output)\n[exit code: 1]','no diagnostic']) {
    assert.equal(fail(state,text),undefined);
    assert.equal(fail(state,text),undefined);
  }
});

test('each failure class has a fixed bounded strategy, independent of command or diagnostic contents',()=>{
  const privateText='C:\\private\\hidden.ts token=privatevalue';
  for (const [line,pattern,options] of [
    ['Error: permission denied',/blocked/],
    [assertion,/blocked/,{blocked:true,exitCode:0}],
    [assertion,/timed out/,{timedOut:true,exitCode:null}],
    ['bash: tool: command not found',/prerequisite/],
    ['The term xyz is not recognized as a name of a cmdlet',/prerequisite/],
    ["Error: Cannot find module 'test-kit'",/prerequisite/],
    ["Error: Cannot find module './local.js'",/working directory/],
    ["not ok 1 - boots\nError: Cannot find module 'test-kit'",/prerequisite/],
    ['ok 1 - handles permission denied\nAssertionError: wrong result',/assertion/],
    ['Error: ENOENT, no such file or directory',/working directory/],
    ['Get-Content: Cannot find path',/working directory/],
    ['not ok 4 - monthly subtotal',/assertion/],
    ['SyntaxError: Unexpected token',/parser/],
    ['file.ts(4,6): error TS1005: missing semicolon',/parser/],
    ['file.ts(4,6): error TS2345: argument mismatch',/declaration/],
    ['TypeError: x is undefined',/declaration/],
    ['Error: unknown input format',/different assumption/],
  ]) {
    const state={};
    const input={text:line+' '+privateText,command:privateText,exitCode:1,...options};
    assert.equal(failureAdvice(state,input),undefined);
    const hint=failureAdvice(state,input);
    assert.match(hint,marker);
    assert.match(hint,pattern);
    assert.ok(Buffer.byteLength(hint)<=180);
    assert.doesNotMatch(hint+' '+JSON.stringify(state),/private|hidden|token|invoice|xyz|test-kit|monthly|file\.ts/);
    assert.equal(failureAdvice(state,input),undefined);
  }
});

test('different tests, paths and compiler errors are distinct, with bounded history and input',()=>{
  const state={};
  for (const line of ['not ok 2 - first','not ok 3 - second','ENOENT missing a','ENOENT missing b',
    'file.ts(1,3): error TS2304: missing x','file.ts(1,3): error TS2305: missing x'])
    assert.equal(fail(state,line),undefined);
  assert.match(fail(state,'file.ts(102,29): error TS2304: missing x'),/type error/);
  assert.match(fail(state,'not ok 9 - first'),/assertion/);
  for (let i=0;i<100;i++) assert.equal(fail(state,'AssertionError: case '+i),undefined);
  assert.ok(JSON.stringify(state).length<1024);
  assert.equal(fail(state,'not ok 2 - first'),undefined);
  const long='x'.repeat(100_000)+'\n'+assertion;
  assert.equal(fail(state,long),undefined);
  assert.match(fail(state,long),marker);
});

// The source checkout has no native DSH packages at its root. Substitute just
// the sandbox identity and read policy here so the actual hook can run offline.
const sandbox='data:text/javascript,export default class Sandbox {}';
const hooks=registerHooks({
  resolve(specifier,context,next) {
    if (context.parentURL===new URL('../src/recovery.js',import.meta.url).href) {
      if (specifier==='@deepseek-ai/dsh-fs-sandbox') return {url:sandbox,shortCircuit:true};
      if (specifier==='./intelligence/permissions.js')
        return {url:'data:text/javascript,export function readPolicy(){throw Error()}',shortCircuit:true};
    }
    return next(specifier,context);
  },
});
const {installRecovery}=await import('../src/recovery.js').finally(()=>hooks.deregister());
const {default:Sandbox}=await import(sandbox);

function fixture(features={DSH_PRO_RECOVERY:'on'}) {
  const handlers={}, states=new Map(), logs=[], definition={};
  const ctx={on:(event,fn)=>{handlers[event]=fn;},fs:new Sandbox(),
    workingDirectory:{host:()=>undefined},tools:{get:()=>definition}};
  installRecovery(ctx,states,features);
  const createAgent=()=>{
    const agent={model:{current:()=>({provider:'deepseek-account'})}};
    states.set(agent,{turn:1,log:(...args)=>logs.push(args)});
    return agent;
  };
  const agent=createAgent();
  const output=assertion+'\n[exit code: 1]';
  async function post({exec={},value={},result={},decision={kind:'accept'},beforeReturn}={}) {
    const call={agent,name:'pwsh',arguments:{command:'private invocation'},definition,
      signal:new AbortController().signal,...exec};
    const original={content:[{type:'text',text:output}],isError:false,
      value:{kind:'foreground',exitCode:1,...value},...result};
    const saved=structuredClone(original);
    const returned=await handlers['tools/post-execute'](call,original,async()=>{
      await beforeReturn?.();
      return decision;
    });
    assert.deepEqual(original,saved);
    if (returned===decision) return;
    assert.equal(returned.kind,'accept');
    return returned.content[0].text;
  }
  return {post,states,agent,createAgent,ctx,logs,output};
}

test('native hooks preserve canonical results, carry failures across edits and isolate agents and turns',async()=>{
  const {post,states,agent,createAgent,logs,output}=fixture();
  const other=createAgent();
  assert.equal(await post(),undefined);
  assert.equal(await post({exec:{agent:other}}),undefined);
  for (const name of ['read','edit','write','apply_patch'])
    assert.equal(await post({exec:{name},value:{kind:'commit'}}),undefined);
  const text=await post({exec:{name:'bash',arguments:{command:'other invocation'}}});
  assert.match(text,marker);
  assert.ok(text.endsWith('\n'+output));
  assert.equal(logs.length,1);
  assert.doesNotMatch(JSON.stringify(logs),/invoice|invocation|private/);
  assert.match(await post({exec:{agent:other}}),marker);
  assert.equal(await post({value:{exitCode:0}}),undefined);
  assert.equal(await post(),undefined);
  states.get(agent).turn++;
  assert.equal(await post(),undefined);
  assert.match(await post(),marker);
});

test('guarded, cancelled and stale results cannot seed a hint',async()=>{
  const {post,states,agent,ctx}=fixture();
  for (const input of [
    {exec:{parent:{}}},{exec:{host:{}}},{exec:{definition:{}}},{exec:{signal:AbortSignal.abort()}},
    {value:{kind:'background'}},{value:{stopped:'user'}},{value:{aborted:true}},
    ...['ABORTED','ABORTED_BEFORE_DISPATCH','APPROVAL_CANCELLED'].map(code=>
      ({result:{isError:true,value:undefined,error:{info:{code}}}})),
    {decision:{kind:'block'}},{decision:{kind:'accept',content:[]}},{decision:{kind:'accept',value:undefined}},
    {result:{content:[]}},{result:{content:[{type:'image'}]}},
    {beforeReturn:()=>{states.get(agent).turn++;}},
  ]) assert.equal(await post(input),undefined);
  ctx.workingDirectory.host=()=>true;
  assert.equal(await post(),undefined);
  ctx.workingDirectory.host=()=>undefined;
  const local=agent.model.current;
  agent.model.current=()=>({provider:'elsewhere'});
  assert.equal(await post(),undefined);
  agent.model.current=local;
  assert.equal(await post(),undefined);
  assert.match(await post(),marker);
});

test('native sandbox denial takes priority and a failed tool body can carry a diagnostic',async()=>{
  const {post}=fixture();
  for (const [input,expected] of [
    [{value:{sandbox:{denied:true},exitCode:0}},/blocked/],
    [{value:{timedOut:true,exitCode:null}},/timed out/],
    [{result:{isError:true,value:undefined}},/assertion/],
  ]) {
    assert.equal(await post(input),undefined);
    assert.match(await post(input),expected);
  }
  const rejected={result:{isError:true,value:undefined,error:{info:{name:'ApprovalError',code:'APPROVAL_REJECTED'}}}};
  assert.equal(await post({value:{exitCode:0}}),undefined);
  assert.equal(await post(rejected),undefined);
  assert.match(await post(rejected),/blocked/);
});

test('recovery and legacy third-failure reminders switch independently',async()=>{
  for (const recovery of [false,true]) for (const loops of [false,true]) {
    const {post}=fixture({DSH_PRO_RECOVERY:recovery,DSH_PRO_LOOPS:loops});
    assert.equal(await post(),undefined);
    assert.equal(marker.test(await post()),recovery);
    assert.equal(/^\[Repeated failure\]/.test(await post()),loops);
  }
});
