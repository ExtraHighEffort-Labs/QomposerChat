import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';
import { Catalog } from '../src/intelligence/catalog.js';
import { IndexClient } from '../src/intelligence/client.js';
import { compareDiagnostics } from '../src/intelligence/diagnostics.js';
import { prepare } from '../src/intelligence/semantic.js';

const before = 'export function price(n:number) { return n }';
const after = before.replace('number','string');
const caller = 'import {price as cost} from "@api";\ncost(123);';
const config = module => JSON.stringify({compilerOptions:{paths:{'@api':[module]}}});
const files = {'one.ts':before,'two.ts':before,'use.ts':caller,'tsconfig.json':config('one')};

function workspace() {
  const home = mkdtempSync(join(tmpdir(),'reindex-')), root = join(home,'project');
  mkdirSync(root);
  const put = (file,text) => writeFileSync(join(root,file),text);
  for (const [file,text] of Object.entries(files)) put(file,text);
  return {root,home,put,cleanup:()=>rmSync(home,{recursive:true,force:true,maxRetries:3})};
}

function fixture(t) {
  const dir = workspace(), {root,home} = dir;
  const catalog = new Catalog(root,home), reads = [];
  const read = catalog.text.bind(catalog);
  catalog.text = file => {
    reads.push(file);
    assert(catalog.files.has(file));
    return read(file);
  };
  t.after(() => {
    catalog.semantic?.dispose();
    catalog.db.close();
    dir.cleanup();
  });
  const refresh = (edits=[], paths=Object.keys(files), allowed=paths, observed) => {
    catalog.db.exec('BEGIN IMMEDIATE');
    try {
      catalog.refresh(allowed,paths,new Set(edits),observed);
      catalog.db.exec('COMMIT');
    } catch (error) {
      catalog.db.exec('ROLLBACK');
      throw error;
    }
    reads.length = 0;
  };
  refresh();
  prepare(catalog);
  return {...dir,catalog,reads,refresh};
}

test('same-length edits, caller edits, reverts and lost exports update only the edited snapshots', t => {
  const {catalog,reads,refresh,put} = fixture(t);
  const warm = catalog.semantic;
  const edit = (file,prior,next) => {
    put(file,next);
    refresh([file]);
    assert.equal(catalog.semantic,warm);
    const result = compareDiagnostics(catalog,[{file,before:prior,after:next}]);
    assert.deepEqual(reads,[file]);
    const program = warm.getProgram();
    assert.equal(program.getSourceFile('/workspace/'+file).text,next);
    assert.deepEqual(program.getSourceFiles().map(s=>s.fileName).sort(),
      ['/workspace/one.ts','/workspace/two.ts','/workspace/use.ts']);
    return result.locations.map(l=>[l.file,l.line,l.code]);
  };
  assert.equal(before.length,after.length);
  assert.deepEqual(edit('one.ts',before,after),[['use.ts',2,2345]]);
  const fixed = caller.replace('123','"x"');
  assert.deepEqual(edit('use.ts',caller,fixed),[]);
  assert.deepEqual(edit('use.ts',fixed,caller),[['use.ts',2,2345]]);
  assert.deepEqual(edit('one.ts',after,before),[]);
  assert.deepEqual(edit('one.ts',before,before.slice(7)),[['use.ts',1,2306]]);
});

function freezeStamp(t,root,file) {
  const stamp = fs.lstatSync(join(root,file),{bigint:true});
  // Model one filesystem clock tick for this inode. Keep writes, reads,
  // file identity, size, SQLite and the TypeScript service real.
  const mocks = ['lstatSync','fstatSync'].map(name => {
    const stat = fs[name];
    return t.mock.method(fs,name,(...args)=>{
      const info = stat(...args);
      if (info?.dev === stamp.dev && info.ino === stamp.ino) {
        info.mtimeNs = stamp.mtimeNs;
        info.ctimeNs = stamp.ctimeNs;
      }
      return info;
    });
  });
  syncBuiltinESMExports();
  t.after(() => {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  });
}

test('reported edits refresh the same file even when the filesystem stamp repeats', t => {
  const {root,catalog,put,refresh,reads} = fixture(t);
  const file = 'one.ts', warm = catalog.semantic, initial = catalog.files.get(file);
  freezeStamp(t,root,file);
  const renamed = before.replace('price','total');
  let prior = before;
  for (const [next,codes] of [[after,[2345]],[before,[]],[renamed,[2305]],[before,[]]]) {
    assert.equal(next.length,prior.length);
    put(file,next);
    refresh([file]);
    assert.equal(catalog.files.get(file).stamp,initial.stamp);
    assert.equal(catalog.semantic,warm);
    const result = compareDiagnostics(catalog,[{file,before:prior,after:next}]);
    assert.deepEqual(reads,[file]);
    assert.deepEqual(result.locations.map(l=>l.code),codes);
    assert.equal(catalog.stats.parsed,1);
    assert.equal(catalog.matches('price',file).length,next===renamed?0:1);
    assert.equal(warm.getProgram().getSourceFile('/workspace/'+file).text,next);
    prior = next;
  }
});

test('a simultaneous caller repair with the same timestamp cannot leave stale diagnostics', t => {
  const {root,catalog,put,refresh} = fixture(t);
  freezeStamp(t,root,'use.ts');
  const original = catalog.files.get('use.ts');
  put('one.ts',after);
  put('use.ts',caller.replace('123','"x"'));
  refresh(['one.ts'],undefined,undefined,new Set(['one.ts','use.ts']));
  assert.equal(catalog.files.get('use.ts').stamp,original.stamp);
  assert.notEqual(catalog.files.get('use.ts').hash,original.hash);
  assert.equal(catalog.semantic,undefined);
  assert.equal(compareDiagnostics(catalog,[{file:'one.ts',before,after}]).reason,'nothing-new');
  assert.ok(catalog.semantic);
  refresh([],undefined,undefined,null);
  assert.equal(catalog.semantic,undefined);
});

test('a coordinated change updates both snapshots and redirects subsequent diagnostics', t => {
  const {catalog,put,refresh,reads} = fixture(t);
  const redirected = caller.replace('@api','./two');
  put('one.ts',after);
  put('use.ts',redirected);
  refresh(['one.ts','use.ts']);
  const clean = compareDiagnostics(catalog,[
    {file:'one.ts',before,after}, {file:'use.ts',before:caller,after:redirected},
  ]);
  assert.equal(clean.reason,'nothing-new');
  assert.deepEqual(reads.sort(),['one.ts','use.ts']);
  put('two.ts',after);
  refresh(['two.ts']);
  const result = compareDiagnostics(catalog,[{file:'two.ts',before,after}]);
  assert.deepEqual(result.locations,[{file:'use.ts',line:2,column:6,code:2345}]);
  assert.deepEqual(reads,['two.ts']);
});

test('aliases, config permission, file membership and unreported version changes invalidate the service', t => {
  const {catalog,reads,put,refresh} = fixture(t);
  put('one.ts',after);
  put('tsconfig.json',config('two'));
  refresh(['one.ts']);
  assert.equal(catalog.semantic,undefined);
  assert.equal(compareDiagnostics(catalog,[{file:'one.ts',before,after}]).reason,'nothing-new');
  assert.equal(reads.length,3);
  put('two.ts',after);
  refresh(['two.ts']);
  assert.deepEqual(compareDiagnostics(catalog,[{file:'two.ts',before,after}]).locations.map(l=>l.code),[2345]);
  assert.deepEqual(reads,['two.ts']);
  put('use.ts',caller.replace('123','"x"'));
  put('one.ts',before);
  refresh(['one.ts']);
  assert.equal(catalog.semantic,undefined);
  prepare(catalog);
  put('new.ts',caller);
  const paths = Object.keys(files).filter(f=>f!=='use.ts').concat('new.ts');
  refresh(['new.ts'],paths);
  assert.equal(catalog.semantic,undefined);
  prepare(catalog);
  assert(!catalog.semantic.getProgram().getSourceFile('/workspace/use.ts'));
  refresh([],paths,paths.filter(f=>f!=='new.ts'));
  assert.equal(catalog.semantic,undefined);
  prepare(catalog);
  assert(!catalog.semantic.getProgram().getSourceFile('/workspace/new.ts'));
  assert.throws(()=>refresh([],paths,paths.filter(f=>f!=='tsconfig.json')),/restricted/);
  assert.equal(catalog.semantic,undefined);
});

test('a replacement root, skipped files and a peer refresh cannot supply stale snapshots', t => {
  const {root,home,catalog,put,refresh,reads} = fixture(t);
  const peer = new Catalog(root,home);
  put('one.ts',after);
  try { peer.refresh(Object.keys(files)); } finally { peer.db.close(); }
  refresh(['one.ts']);
  assert.equal(catalog.stats.parsed,0);
  assert.equal(compareDiagnostics(catalog,[{file:'one.ts',before,after}]).locations[0].code,2345);
  assert.deepEqual(reads,['one.ts']);
  const prior = join(home,'prior');
  renameSync(root,prior);
  mkdirSync(root);
  for (const file of Object.keys(files)) renameSync(join(prior,file),join(root,file));
  refresh(Object.keys(files));
  assert.equal(catalog.semantic,undefined);
  prepare(catalog);
  put('new.ts','\0');
  refresh([],Object.keys(files).concat('new.ts'));
  assert.equal(catalog.stats.skipped,1);
  assert.equal(catalog.semantic,undefined);
});

test('authorization past the edit deadline cannot confirm a partial result', async t => {
  let now = 0;
  t.mock.method(performance,'now',()=>now);
  const sent = [], checks = [];
  const index = Object.assign(Object.create(IndexClient.prototype), {
    sequence:0, queue:[], worker:{postMessage:m=>sent.push(m)},
    allow:file=>{ checks.push(file); now += 160; return true; },
  });
  const result = index.ask({kind:'edit'},{timeout:300});
  index.current.allowed = ['one.ts','two.ts','use.ts'];
  await index.receive({id:1,verify:true,files:['use.ts']});
  assert.equal((await result).error,'timeout');
  assert.deepEqual(checks,['one.ts','two.ts']);
  assert.deepEqual(sent.at(-1),{id:1,confirmed:false});
});

test('worker rechecks emitted files, policy and the whole graph before releasing diagnostics', async () => {
  const {rgPath:binary} = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
  const {root,home,put,cleanup} = workspace();
  put('two.ts','export const unrelated = 3;');
  let policy = {}, denied, reviewing = false, duringReview;
  const checks = [], guards = [], cold = [];
  const permit = file => Object.hasOwn(files,file) && file !== denied;
  const index = new IndexClient({root,home,binary,aliases:true,policyKey:()=>policy,
    guard:file => { if (reviewing) guards.push(file); return permit(file); },
    allow:file => { if (reviewing) checks.push(file); return permit(file); }});
  index.worker.prependListener('message', m => {
    if (m.fallback) cold.push(m.cold);
    reviewing = !!m.verify;
    if (reviewing) duringReview?.();
  });
  const edit = () => index.ask({kind:'edit',changes:[{file:'one.ts',before,after}]});
  try {
    assert.equal((await index.ask({kind:'warm'})).stats.files,3);
    put('one.ts',after);
    const result = await edit();
    assert.deepEqual(result.locations,[{file:'use.ts',line:2,column:6,code:2345}]);
    assert.deepEqual(checks.sort(),['one.ts','tsconfig.json','use.ts']);
    assert.deepEqual(guards,['two.ts']);
    assert(result.stats.verifyMs >= 0);
    const lookup = {kind:'auto',text:'Show the definition of price',first:{kind:'definition',names:['price']}};
    assert.match((await index.ask(lookup)).first.text,/price\(n:string\)/);
    policy = {};
    assert.equal((await index.ask(lookup)).stats.permissionHits,0);
    assert.deepEqual(cold,[false,true]);
    denied = 'use.ts';
    assert.equal((await edit()).error,'restricted');
    denied = undefined;
    put('.gitignore','use.ts\n');
    assert.equal((await edit()).reason,'nothing-new');
    put('.gitignore','');
    assert.deepEqual((await edit()).locations,result.locations);
    duringReview = () => { denied = 'use.ts'; };
    assert.equal((await edit()).error,'restricted');
    denied = undefined;
    duringReview = () => { policy = {}; };
    assert.equal((await edit()).error,'restricted');
    duringReview = () => put('two.ts',after);
    assert.equal((await edit()).error,'changed');
    duringReview = undefined;
    put('one.ts',before);
    assert.equal((await edit()).error,'changed');
  } finally {
    await index.stop();
    cleanup();
  }
});

test('unkeyed lookups keep verified source but obtain fresh permissions on both passes', async () => {
  const {rgPath:binary} = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
  const {root,home,put,cleanup} = workspace();
  put('two.ts','export const unrelated = 3;');
  const paths = Object.keys(files).sort(), checked = [], cold = [];
  let key, reviewing, revoke, changeKey;
  const index = new IndexClient({root,home,binary,aliases:true,policyKey:()=>key,
    guard:()=>assert.fail('unkeyed grants must never be cached'),
    allow:file=>{
      checked.push(file);
      if (reviewing && changeKey) key = {};
      return paths.includes(file) && !(reviewing && file===revoke);
    }});
  index.worker.prependListener('message',m=>{
    reviewing = !!m.verify;
    if (m.fallback) cold.push(m.cold);
  });
  const lookup = {kind:'auto',text:'Show the definition of price',first:{kind:'definition',names:['price']}};
  const edit = {kind:'edit',changes:[{file:'one.ts',before,after}]};
  try {
    await index.ask({kind:'warm'});
    checked.length = 0;
    assert.match((await index.ask(lookup)).first.text,/price\(n:number\)/);
    assert.deepEqual(cold,[false]);
    assert.deepEqual(checked,[...paths,...paths]);
    checked.length = 0;
    put('one.ts',after);
    const result = await index.ask(edit);
    assert.deepEqual(result.locations,[{file:'use.ts',line:2,column:6,code:2345}]);
    assert.equal(result.stats.permissionHits,0);
    assert.deepEqual(checked,[...paths,...paths]);
    revoke = 'two.ts';
    assert.equal((await index.ask(edit)).error,'restricted');
    revoke = undefined;
    changeKey = true;
    assert.equal((await index.ask(edit)).error,'restricted');
  } finally {
    await index.stop();
    cleanup();
  }
});
