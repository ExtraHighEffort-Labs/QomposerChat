import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IndexClient } from '../src/intelligence/client.js';
import { scratch } from '../bench/harness.js';
import { harness, runtime } from '../scripts/harness.js';

const { rgPath: binary } = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
const auto = text => ({ kind:'auto', text });
const describe = (symbol, options) => ({ kind:'symbol', symbol, ...options });
function fixture(t, files, allow = () => true) {
  const dir = scratch(), root = join(dir, 'workspace');
  mkdirSync(root);
  const write = (file, data) => {
    const path = join(root, file);
    mkdirSync(join(path, '..'), { recursive:true });
    writeFileSync(path, data);
  };
  for (const [file, text] of Object.entries(files)) write(file,text);
  const start = (cwd = root) => {
    const client = new IndexClient({ root: cwd, home:dir, binary, allow });
    t.after(() => client.stop());
    return client;
  };
  return { dir, root, write, start, client:start() };
}

test('resolves a renamed import through a barrel, separates unrelated names and finds tests', async t => {
  const { client } = fixture(t, {
    'calc.ts':'export function costForZone(q:number){ return round(q) }\nfunction round(n:number){return n}',
    'index.ts':'export {costForZone} from "./calc";',
    'invoice.ts':'import {costForZone as calc} from "./index";\nexport const amount=calc(5);',
    'tests/invoice.spec.ts':'import {costForZone} from "../calc";\ncostForZone(3);',
    'unrelated.ts':'export function costForZone(){return 0}',
    'other.ts':'import {costForZone} from "./unrelated";costForZone()',
  });
  const ambiguity = await client.ask(describe('costForZone'));
  assert.match(ambiguity.text,/Ambiguous/);
  assert.equal((await client.ask(auto('explain costForZone'))).text,'');
  const result = await client.ask(describe('costForZone',{ file:'calc.ts' }));
  assert.match(result.text,/callers — invoice.ts:2/);
  assert.match(result.text,/dependencies — round calc.ts:2/);
  assert.match(result.text,/tests — tests\/invoice.spec.ts:2/);
  assert.match(result.text,/types — .*q: number/);
  assert.doesNotMatch(result.text,/other.ts|unrelated/);
});

test('JS, JSX, TSX, classes, dynamic calls, UTF-16 positions and exact source spans', async t => {
  const {client} = fixture(t,{
    'view.tsx':'export function ParcelView() { return <div/> }',
    'button.jsx':'export const PayButton = () => <button/>',
    'archive.cjs':'function restoreArchive() { return 1 }',
    'client.js':'class Cart { computePrice(){return handlers[name]()} }',
    'unit.ts':'const a="🥝"; const blueLime = 21; const unrelated=30',
  });
  for (const name of ['ParcelView','PayButton','restoreArchive']) {
    const result = await client.ask(describe(name));
    assert.match(result.text, /Source \(untrusted\)/);
  }
  const dynamic = await client.ask(describe('computePrice'));
  assert.match(dynamic.text, /unresolved — \(dynamic\)/);
  const unicode = await client.ask(describe('blueLime'));
  assert.match(unicode.text,/blueLime = 21/);
  assert.doesNotMatch(unicode.text,/unrelated|🥝/);
});

test('refreshes external edits and references, reuses saved index, isolates workspaces and removes deleted files', async t => {
  const {client,dir,root,start,write} = fixture(t, {
    'rate.ts':'export function getParcelRate(){return 153968}',
    'beta.ts':'import {getParcelRate} from "./rate";getParcelRate()',
  });
  const initial = await client.ask(describe('getParcelRate'));
  assert.equal(initial.stats.parsed,2);
  assert.match(initial.text,/callers — beta.ts/);
  await client.stop();
  const resumed = start();
  const cached = await resumed.ask(auto('getParcelRate'));
  assert.equal(cached.stats.reused,2);
  write('beta.ts','export const changedCaller=true');
  const changed = await resumed.ask(describe('getParcelRate'));
  assert.doesNotMatch(changed.text,/beta.ts/);
  assert.equal(changed.stats.parsed,1);
  write('rate.ts','export function getNewRate(){return 392571}');
  assert.equal((await resumed.ask(auto('getParcelRate'))).text,'');
  renameSync(join(root,'rate.ts'),join(root,'moved.ts'));
  const moved = await resumed.ask(auto('getNewRate'));
  assert.match(moved.text,/moved.ts/);
  renameSync(join(root,'moved.ts'),join(dir,'removed.ts'));
  assert.equal((await resumed.ask(auto('getNewRate'))).text,'');
  const root2 = join(dir,'other-workspace');
  mkdirSync(root2);
  assert.equal((await start(root2).ask(auto('changedCaller'))).text,'');
  const dbDir = join(dir,'pro','index');
  for (const file of readdirSync(dbDir)) assert(!readFileSync(join(dbDir,file)).includes('153968'));
});

test('index omits links, private, denied, oversized, ignored and generated content, including after a policy change', async t => {
  let denied = false;
  const {client,dir,root} = fixture(t, {
    'ok.ts':'export const eligibleName=true;',
    '.gitignore':'ignored.ts\n',
    'dist/build.ts':'function leakDist(){}',
    'node_modules/pkg/index.js':'function leakPackage(){}',
    'credentials.ts':'function leakSecret(){}',
    'ignored.ts':'function leakIgnored(){}',
    '.private/file.ts':'function leakHidden(){}',
    'huge.ts':'function leakBig(){}'+' '.repeat(524289),
    'denied.ts':'function leakPrivate(){}',
  }, file => !(denied && file === 'denied.ts'));
  const outside=join(dir,'private');
  mkdirSync(outside);
  writeFileSync(join(outside,'external.ts'),'function leakLink(){}');
  linkSync(join(outside,'external.ts'),join(root,'hardlink.ts'));
  symlinkSync(outside,join(root,'junction'),process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => unlinkSync(join(root,'junction')));
  assert.match((await client.ask(auto('leakPrivate'))).text,/denied.ts/);
  denied = true;
  const current = await client.ask({kind:'explore', text:'leak'});
  assert.equal(current.stats.files,1);
  assert.equal(current.locations.length,0);
  assert.doesNotMatch((await client.ask(describe('leakPrivate'))).text,/function leak/);
});

test('caps bytes and locations, refuses ambiguous hints, handles cancellation and slow replies', async t => {
  const {client} = fixture(t, Object.fromEntries(Array.from({length:14}, (_,i)=>[
    'part'+i+'.ts', Array.from({length:6},(_,j)=>'function computeBlueParcel'+i+'_'+j+'(){return "零".repeat(3)}').join('\n'),
  ])));
  const aborted = new AbortController();
  aborted.abort();
  assert((await client.ask(auto('parcel'),{signal:aborted.signal})).error);
  assert.equal((await client.ask(auto('blue parcel'),{timeout:1})).error,'timeout');
  const map=await client.ask(auto('blue parcel'));
  assert(map.locations.length > 0 && map.locations.length <= 12);
  assert(new Set(map.locations.map(l=>l.file)).size<=5);
  assert(Buffer.byteLength(map.text)<=800);
  const result=await client.ask(describe('computeBlueParcel1_0',{budget:128}));
  assert(Buffer.byteLength(result.text)<=128);
  assert.doesNotMatch(result.text,/�/);
  assert.equal((await client.ask(auto('hello'))).text,'');
  assert.equal((await client.ask(auto('unmatched input'))).text,'');
});

test('working tree switches, syntax errors and ignore file changes invalidate old matches', async t => {
  const { root, dir, client, write }=fixture(t,{'unit.ts':'export const approvedBranch = 47;'});
  const git=(...args)=>execFileSync('git',['-c','user.email=fixture@example.invalid','-c','user.name=Fixture',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+join(dir,'no-hooks'),...args],
    {cwd:root,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
      HOME:dir,USERPROFILE:dir,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(dir,'unused')}});
  git('init','--quiet','-b','first');
  // This newly created synthetic repository would otherwise retain the entire scratch run.
  t.after(() => rmSync(join(root,'.git'), {recursive:true,force:true}));
  git('add','unit.ts');
  git('commit','--quiet','-m','synthetic');
  git('switch','-q','-c','second');
  write('unit.ts','export const neighborBranch = 20;\nfunction broken( {');
  git('commit','-qam','synthetic second');
  assert.match((await client.ask(auto('neighborBranch'))).text,/unit.ts/);
  git('switch','-q','first');
  assert.equal((await client.ask(auto('neighborBranch'))).text,'');
  assert.match((await client.ask(auto('approvedBranch'))).text,/unit.ts/);
  write('cache.ts','export const heldBackName=true');
  assert.match((await client.ask(auto('heldBackName'))).text,/cache.ts/);
  write('.gitignore','cache.ts\n');
  assert.equal((await client.ask(auto('heldBackName'))).text,'');
});

test('parallel clients with different permissions cannot share restricted results', async t => {
  const {root,dir,client}=fixture(t,{
    'protected.ts':'export const limitedEvidence=3285;',
    'open.ts':'export const publicEvidence=5489;',
  });
  const peer=new IndexClient({root,home:dir,binary,allow:p=>p==='open.ts'});
  t.after(()=>peer.stop());
  await client.ask(auto('limitedEvidence'));
  for(let n=0;n<4;n++){
    const [all,one]=await Promise.all([client.ask(auto('limitedEvidence')),peer.ask(auto('limitedEvidence'))]);
    assert.match(all.text,/protected.ts/);
    assert.equal(one.text,'');
    assert.equal(one.stats.files,1);
  }
  const signal=new AbortController();
  const pending=peer.ask(describe('publicEvidence'),{signal:signal.signal});
  signal.abort();
  assert.equal((await pending).error,'cancelled');
  assert.match((await peer.ask(auto('publicEvidence'))).text,/open.ts/);
  await peer.stop();
  assert.equal((await peer.ask(auto('publicEvidence'))).error,'unavailable');
});

test('explicit files work across path separators and a precise name excludes lexical neighbors', async t => {
  const {client}=fixture(t,{
    'src/sub/alpha.ts':'export function canChargeCard(){return true}',
    'bg/alpha.ts':'export function canChargeCash(){return false}',
    'views/unused.tsx':'export const Preview=()=> <div/>',
  });
  for(const query of ['Inspect src/sub/alpha.ts:1', 'Inspect src\\sub\\alpha.ts', 'Explain canChargeCard']) {
    const r = await client.ask(auto(query));
    assert.deepEqual(r.locations.map(x=>x.name),['canChargeCard']);
  }
  assert.equal((await client.ask(auto('Where is alpha.ts?'))).locations.length,2);
  assert.equal((await client.ask(auto('What does nonalpha.ts do?'))).locations.length,0);
});

test('no permission decision, missing rg and malformed source never yield stale evidence', async t => {
  const {root,dir,client,write}=fixture(t,{'gate.ts':'function checkLocalAccess(){return true}'});
  assert.match((await client.ask(auto('checkLocalAccess'))).text,/gate.ts/);
  for (const [bin,allow] of [[binary,()=>{throw Error('policy unavailable')}],[join(dir,'missing'),()=>true]]) {
    const broken = new IndexClient({root,home:dir,binary:bin,allow});
    t.after(()=>broken.stop());
    const result = await broken.ask(auto('checkLocalAccess'));
    assert(result.error);
    assert(!result.text);
  }
  write('gate.ts','\0function checkLocalAccess(){}\0');
  assert.equal((await client.ask(auto('checkLocalAccess'))).text,'');
});

test('the real QomposerChat previewLine example resolves exactly three direct callers', async t => {
  const root=join(runtime,'node_modules/@deepseek-ai/dsh-tool-fs-search/src');
  const client=new IndexClient({root,home:scratch(),binary,allow:()=>true});
  t.after(()=>client.stop());
  const actual=await client.ask(describe('previewLine',{include:['callers','references']}));
  const callers=actual.text.split('\n').find(line=>line.startsWith('callers — '));
  const expected=['context.ts','grep.ts','search-core.ts'].map(file=>{
    const lines=readFileSync(join(root,file),'utf8').split('\n');
    const line=lines.findIndex(s=>/\bpreviewLine\(/.test(s) && !s.includes('function previewLine'));
    assert(line>=0);
    return file+':'+(line+1);
  });
  assert.equal(callers,'callers — '+expected.join(', '));
  assert.match(actual.text,/^search-core\.ts:\d+ function_declaration previewLine/);
});
