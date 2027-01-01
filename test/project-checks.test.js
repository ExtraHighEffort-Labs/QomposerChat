import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { promisify } from 'node:util';
import { manifestCheck, projectCheckPlan, readProjectChecks, saveProjectChecks } from '../src/project-checks.js';

const windows = process.platform==='win32';
const commands = {
  off:'',
  'node-test':windows ? 'node.exe --test' : 'node --test',
  'npm-test':windows ? 'npm.cmd test' : 'npm test',
  pytest:(windows ? 'python.exe' : 'python3')+' -m pytest -p no:cacheprovider',
  'package-json':manifestCheck,
};
const allow = () => true;
const input = revision => ({preset:'node-test',include:['src/**/*.js','test/**/*.js'],timeoutMs:9000,revision});
const unavailable = {code:'unavailable'};

function fixture(t) {
  const previous = process.env.DSH_PRO_VERIFY_RULES;
  delete process.env.DSH_PRO_VERIFY_RULES;
  t.after(()=>{
    if (previous===undefined) delete process.env.DSH_PRO_VERIFY_RULES;
    else process.env.DSH_PRO_VERIFY_RULES=previous;
  });
  const base = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-checks-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const scope = {home:join(base,'home'),root:join(base,'workspace')};
  mkdirSync(scope.root);
  const dir = join(scope.home,'pro','project-checks');
  const path = () => join(dir,readdirSync(dir).find(name=>name.endsWith('.json')));
  const read = () => readProjectChecks(scope);
  const save = (value,guard=allow) => saveProjectChecks(scope,value,guard);
  const plan = (files=['src/a.js']) => projectCheckPlan(scope,files);
  return {base,scope,dir,path,read,save,plan};
}

test('defaults to off and ignores repository files, even if they look like settings',async t=>{
  const {scope,read,plan} = fixture(t);
  writeFileSync(join(scope.root,'project-checks.json'),JSON.stringify(input('a'.repeat(64))));
  writeFileSync(join(scope.root,'package.json'),'{"scripts":{"test":"neverprint"}}');
  const initial = await read();
  assert.equal(initial.preset,'off');
  assert.equal(initial.locked,false);
  assert.deepEqual(initial.include,['**']);
  assert.equal(initial.timeoutMs,15000);
  assert.match(initial.revision,/^[0-9a-f]{64}$/);
  assert.deepEqual(await read(),initial);
  assert.deepEqual(Object.fromEntries(initial.presets.map(({id,command})=>[id,command])),commands);
  assert.equal(await plan(),undefined);
  assert(!existsSync(scope.home));
});

test('previews exactly the fixed commands, matching only approved paths, and can disable again',async t=>{
  const {scope,path,read,save,plan} = fixture(t);
  let previous = await read();
  for (const preset of ['node-test','npm-test','pytest','package-json','off']) {
    const next = {...input(previous.revision),preset};
    const saved = await save(next);
    assert.notEqual(saved.revision,previous.revision);
    assert.match(saved.revision,/^[0-9a-f]{64}$/);
    assert.deepEqual(saved,{...previous,...next,revision:saved.revision});
    assert.deepEqual(await read(),saved);
    previous=saved;
    const raw = readFileSync(path(),'utf8');
    assert(!raw.includes('command') && !raw.includes('workspace') && !raw.includes('agent-heavy'));
    assert.equal(await plan(['SRC/a.js','docs/x.md']),undefined);
    if (preset==='off') {
      assert.equal(await plan(),undefined);
      continue;
    }
    const mutated = await read();
    mutated.presets.find(item=>item.id===preset).command='neverprint';
    const match = await plan(['src/lib/a.js','test/a";echo $PWD.js']);
    assert.equal(match.current(),true);
    assert.deepEqual(match.plan,[{command:commands[preset],timeoutMs:next.timeoutMs}]);
  }
  assert.deepEqual(readdirSync(scope.root),[]);
});

test('accepts only the four input fields and bounded globs, revision and timeout',async t=>{
  const {scope,read,save} = fixture(t);
  const good = input((await read()).revision);
  for (const bad of [
    undefined,null,[],{},Object.create(good),{...good,command:'neverprint'},{...good,root:scope.root},
    {...good,workdir:scope.root},{...good,locked:false},{...good,rules:[]},
    ...[[],null,'node','__proto__','constructor','node-test;neverprint',1].map(preset=>({...good,preset})),
    ...[null,'1000',0,1.2,NaN,-1,120001,Infinity].map(timeoutMs=>({...good,timeoutMs})),
    ...['',null,'ABC','A'.repeat(64),'0'.repeat(63),'0'.repeat(65)].map(revision=>({...good,revision})),
    ...[null,'**',[],['*','*'],[null],[''],['  '],[' **'],['src/../a'],['../foo'],['C:/a'],
      ['a\\b'],['src//a'],['a**'],['a?'],['/a'],['{a,b}'],['[ab]'],['x\n'],['a\u202eb'],['\udfff'],
      ['x'.repeat(257)],Array.from({length:17},(_,n)=>String(n))].map(include=>({...good,include})),
  ]) await assert.rejects(save(bad),{code:'invalid',message:'invalid'});
  assert(!existsSync(scope.home));
  const include = Array.from({length:16},(_,n)=>String(n).padStart(256,'x'));
  assert.deepEqual((await save({...good,include,timeoutMs:120000})).include,include);
});

test('any explicitly set launcher rules lock the profile without revealing their contents',async t=>{
  const {scope,read,save,plan} = fixture(t);
  const saved = await save(input((await read()).revision));
  const pending = await plan();
  for (const raw of ['', '{neverprint', JSON.stringify({root:scope.root,rules:[{include:['**'],command:'neverprint'}]})]) {
    process.env.DSH_PRO_VERIFY_RULES=raw;
    const value = await read();
    assert.equal(value.locked,true);
    assert(!JSON.stringify(value).includes('neverprint'));
    assert.equal(pending.current(),false);
    assert.equal(await plan(),undefined);
    await assert.rejects(save(input(saved.revision)),{code:'locked'});
  }
  delete process.env.DSH_PRO_VERIFY_RULES;
  assert.deepEqual(await read(),saved);
});

test('competing updates conflict, repeated edits invalidate old revisions and pending plans',async t=>{
  const {dir,path,read,save,plan} = fixture(t);
  const good = input((await read()).revision);
  const results = await Promise.allSettled([save(good),save({...good,preset:'pytest'})]);
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.equal(results.find(item=>item.status==='rejected').reason.code,'conflict');
  const saved = await read();
  const pending = await plan();
  await assert.rejects(save(good),{code:'conflict'});
  const off = await save({...input(saved.revision),preset:'off'});
  assert(!pending.current());
  const again = await save({...input(off.revision),preset:saved.preset});
  assert.notEqual(again.revision,saved.revision);
  await assert.rejects(save(input(saved.revision)),{code:'conflict'});
  assert.deepEqual(await read(),again);
  assert.equal(readdirSync(dir).length,1);
  const lock = path().replace(/\.json$/,'.lock');
  writeFileSync(lock,'unfinished',{mode:0o600});
  await assert.rejects(save(input(again.revision)),{code:'conflict'});
  assert.equal(readFileSync(lock,'utf8'),'unfinished');
  assert.deepEqual(await read(),again);
});

test('requires synchronous authorization up to publication and never echoes guard failures',async t=>{
  const {scope,dir,read,save} = fixture(t);
  const good = input((await read()).revision);
  for (const guard of [undefined,()=>false,()=>1,async()=>true])
    await assert.rejects(saveProjectChecks(scope,good,guard),{code:'forbidden'});
  assert(!existsSync(scope.home));
  const saved = await save(good);
  const before = readdirSync(dir);
  const staged = () => readdirSync(dir).some(name=>name.endsWith('.lock') && statSync(join(dir,name)).size>0);
  await assert.rejects(save(input(saved.revision),()=>!staged()),{code:'forbidden'});
  await assert.rejects(save(input(saved.revision),()=>{throw Error('neverprint');}),{message:'unavailable'});
  await assert.rejects(save(input(saved.revision),()=>{
    if (staged()) process.env.DSH_PRO_VERIFY_RULES='neverprint';
    return true;
  }),{code:'locked'});
  delete process.env.DSH_PRO_VERIFY_RULES;
  assert.deepEqual(readdirSync(dir),before);
  assert.deepEqual(await read(),saved);
});

test('both the canonical path and workspace identity scope reads, writes and approval',async t=>{
  const {base,scope,read,save,plan} = fixture(t);
  const initial = await read();
  const saved = await save(input(initial.revision));
  const pending = await plan();
  const moved = join(base,'moved');
  renameSync(scope.root,moved);
  mkdirSync(scope.root);
  assert(!pending.current());
  assert.equal((await readProjectChecks({...scope,root:moved})).preset,'off');
  assert.equal((await read()).preset,'off');
  assert.notEqual((await read()).revision,initial.revision);
  await assert.rejects(save(input(initial.revision)),{code:'conflict'});
  await assert.rejects(save(input(saved.revision)),{code:'conflict'});
  assert.equal(await plan(),undefined);
  renameSync(scope.root,join(base,'new'));
  renameSync(moved,scope.root);
  assert.deepEqual(await read(),saved);
});

test('refuses redirects, workspace storage and noncanonical roots',async t=>{
  const {base,scope,dir,read,save,plan} = fixture(t);
  const alias = join(base,'alias');
  symlinkSync(scope.root,alias,windows?'junction':'dir');
  mkdirSync(join(scope.root,'sub'));
  const good = input((await read()).revision);
  for (const options of [{root:'.'},{root:alias},{root:join(alias,'sub')},{home:'.'},{root:parse(scope.root).root},
    {home:scope.root},{home:join(scope.root,'data')},{home:join(alias,'data')},{root:join(base,'absent')}]) {
    await assert.rejects(readProjectChecks({...scope,...options}),unavailable);
    await assert.rejects(saveProjectChecks({...scope,...options},good,allow),unavailable);
  }
  assert(!existsSync(scope.home) && !existsSync(join(scope.root,'data')));
  const saved = await save(good);
  const moved = join(base,'moved');
  renameSync(dir,moved);
  symlinkSync(moved,dir,windows?'junction':'dir');
  assert.equal(await plan(),undefined);
  await assert.rejects(read(),unavailable);
  await assert.rejects(save(input(saved.revision)),unavailable);
});

test('corruption, unknown versions, duplicate keys, copied files and hardlinks cannot enable a check',async t=>{
  const {base,path,read,save,plan} = fixture(t);
  const saved = await save(input((await read()).revision));
  const file = path(), extra = join(base,'extra');
  const data = readFileSync(file,'utf8');
  const blocked = async()=>{
    await assert.rejects(read(),unavailable);
    await assert.rejects(save(input(saved.revision)));
    assert.equal(await plan(),undefined);
  };
  linkSync(file,extra);
  await blocked();
  unlinkSync(extra);
  const {revision,...record} = JSON.parse(data);
  const encoded = value=>JSON.stringify({...value,revision:createHash('sha256').update(JSON.stringify(value)).digest('hex')});
  for (const bad of ['{neverprint','a'.repeat(16385),data.replace('node-test','npm-test'),
    data.replace('{','{"preset":"off",'),encoded({...record,version:2}),encoded({...record,command:'neverprint'}),
    encoded({...record,preset:'neverprint'}),encoded({...record,include:['../file']})]) {
    writeFileSync(file,bad);
    await blocked();
    assert.equal(readFileSync(file,'utf8'),bad);
  }
  writeFileSync(file,data);
  assert.deepEqual(await read(),saved);
  renameSync(file,extra);
  copyFileSync(extra,file);
  await blocked();
});

test('wider file or directory grants disable reads, updates and checks',async t=>{
  const {dir,path,read,save,plan} = fixture(t);
  const widen = async(target,mode)=>{
    if (windows) await promisify(execFile)(join(process.env.SystemRoot,'System32','icacls.exe'),
      [target,'/grant','*S-1-1-0:R','/Q'],{windowsHide:true});
    else chmodSync(target,mode);
  };
  const saved = await save(input((await read()).revision));
  const file = path();
  if (!windows) {
    assert.equal(statSync(file).mode & 0o777,0o600);
    assert.equal(statSync(dir).mode & 0o777,0o700);
  }
  await widen(file,0o644);
  await assert.rejects(read(),unavailable);
  await assert.rejects(save(input(saved.revision)),unavailable);
  assert.equal(await plan(),undefined);
  unlinkSync(file);
  await widen(dir,0o755);
  await assert.rejects(read(),unavailable);
  await assert.rejects(save(input(saved.revision)),unavailable);
});

// Exercise installVerification directly without a built runtime or child
// shell. Only the two native executors and profile resolver are synthetic.
const sandbox = 'data:text/javascript,export default class SyntheticShell {}';
const homePaths = 'data:text/javascript,let home; export function use(path){home=path} export function resolveDshHome(){return home}';
const hooks = registerHooks({
  resolve(specifier,context,next) {
    if (context.parentURL===new URL('../src/verification.js',import.meta.url).href) {
      if (specifier==='@deepseek-ai/dsh-home-paths') return {url:homePaths,shortCircuit:true};
      if (['@deepseek-ai/dsh-pwsh-sandbox','@deepseek-ai/dsh-bash-sandbox'].includes(specifier))
        return {url:sandbox,shortCircuit:true};
    }
    return next(specifier,context);
  },
});
const {installVerification} = await import('../src/verification.js').finally(()=>hooks.deregister());
const {default:Shell} = await import(sandbox);
const {use} = await import(homePaths);
const enabled = {DSH_PRO_TEST_SETUP:'on',DSH_PRO_VERIFY:'on'};

function verifier({home,root},features=enabled) {
  use(home);
  const shell = new Shell(), agent = {session:{}}, calls = [], logs = [];
  const state = {turn:1,controller:new AbortController(),log:(...args)=>logs.push(args)};
  const content = [{type:'text',text:'# tests 1\n# pass 1\n# fail 0'}];
  const definition = {output:{render:()=>content}};
  const exec = {agent,signal:new AbortController().signal,toolStep:{declares:tool=>tool===definition}};
  const policy = {mode:'workspace-write',workspaceRoot:root};
  let guard,verification;
  const ctx = {
    workingDirectory:{host:()=>undefined,get:()=>root},
    get:name=>name==='shell' ? shell : {resolve:()=>policy},
    provide(name,service) { assert.equal(name,'orbitVerification'); verification=service; },
    tools:{
      get:()=>definition,guard(fn){guard=fn;},
      async execute({calls:[call]}) {
        const args = JSON.parse(call.arguments);
        const pending = {agent,definition,callId:call.id,arguments:args};
        await ctx.beforeGuard?.(pending);
        if (guard(pending) || !verification.matches(pending)) return {results:[]};
        calls.push(args);
        return {results:[{result:{content,value:{kind:'foreground',exitCode:0,cwd:root,stdout:{},stderr:{},
          sandbox:{mode:ctx.mode,enforcement:'full'}}}}]};
      },
    },
    mode:'read-only',
  };
  const verify = installVerification(ctx,new Map([[agent,state]]),features);
  return {ctx,calls,logs,state,check:()=>verify?.(exec,state,root,['src/a.js'])};
}

test('both switches gate saved checks and launcher rules always take precedence',async t=>{
  const {scope,read,save} = fixture(t);
  await save(input((await read()).revision));
  for (const features of [{},{DSH_PRO_VERIFY:'on'},{DSH_PRO_TEST_SETUP:'on'},{...enabled,DSH_PRO_TEST_SETUP:'off'}])
    assert.equal(await verifier(scope,features).check(),undefined);
  for (const rules of ['', '{', JSON.stringify({root:scope.root,rules:[]})]) {
    process.env.DSH_PRO_VERIFY_RULES=rules;
    assert.equal(await verifier(scope).check(),undefined);
  }
  process.env.DSH_PRO_VERIFY_RULES=JSON.stringify({root:scope.root,rules:[{include:['**'],command:'launcher-only'}]});
  const {calls,check,logs} = verifier(scope);
  const result = await check();
  assert.equal(result.outcome.status,'passed');
  assert.deepEqual(calls.map(call=>call.command),['launcher-only']);
  assert(!JSON.stringify([result,logs]).includes('launcher-only'));
});

test('saved checks share the native read-only outcome checks, mutation arguments and turn budget',async t=>{
  const {scope,read,save} = fixture(t);
  const saved = await save(input((await read()).revision));
  const {ctx,check,calls,state,logs} = verifier(scope);
  ctx.mode='workspace-write';
  assert.equal((await check()).outcome.status,'blocked');
  ctx.mode='read-only';
  for (let i=1;i<6;i++) assert.equal((await check()).message,'[Auto-check] 1 test passed.');
  assert.equal((await check()).outcome.status,'skipped');
  assert.equal(calls.length,6);
  assert.deepEqual(calls[0],{command:commands['node-test'],workdir:scope.root,timeoutMs:saved.timeoutMs,
    description:'Verify the affected workspace files'});
  state.turn++;
  assert.equal((await check()).outcome.status,'passed');
  assert.equal(calls.length,7);
  assert(!JSON.stringify(logs).includes('node --test'));
});

test('native guard stops a changed command or revoked preset before execution',async t=>{
  const {scope,read,save} = fixture(t);
  const saved = await save(input((await read()).revision));
  const {ctx,check,calls} = verifier(scope);
  ctx.beforeGuard = e=>{ e.arguments.command='neverprint'; };
  assert.equal((await check()).outcome.status,'blocked');
  ctx.beforeGuard = ()=>save({...input(saved.revision),preset:'off'});
  assert.equal((await check()).outcome.status,'blocked');
  assert.equal(await check(),undefined);
  assert.deepEqual(calls,[]);
});
