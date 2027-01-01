// DSH_PRO_OFFLINE=1 node bench/edit-reindex.js [--unkeyed] [128 1024]
// Run the same script against each source revision. Uses the offline runtime's
// ripgrep and synthetic policy callbacks. No SDK, network or model requests.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';
import { Catalog } from '../src/intelligence/catalog.js';
import { IndexClient } from '../src/intelligence/client.js';
import { compareDiagnostics } from '../src/intelligence/diagnostics.js';
import { editDeadline } from '../src/intelligence/edit-check.js';
import { prepare } from '../src/intelligence/semantic.js';

assert.equal(process.env.DSH_PRO_OFFLINE, '1');
const { rgPath: binary } = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
const unkeyed = process.argv.includes('--unkeyed');
const sizes = process.argv.slice(2).filter(arg=>arg!=='--unkeyed').map(Number);
const rounds = 7;
const name = i => 'src/domain' + Math.floor(i / 32) + '/pricing' + i + '.ts';
const source = (i, bad = false) =>
  (i % 2 ? 'import { rate' + (i-1) + ' } from "./pricing' + (i-1) + '";\n' : '') +
  'export interface Line' + i + ' { quantity:number; cost:number; discount?:number }\n' +
  'export const rate' + i + ': number = ' + (bad ? '"invalid"' : '0.08') + ';\n' +
  'export function invoiceTotal' + i + '(line:Line' + i + '): number {\n' +
  '  const subtotal = line.quantity * line.cost;\n' +
  '  return subtotal * (1 + rate' + (i % 2 ? i-1 : i) + ') - (line.discount ?? 0);\n}\n';

function fixture(base, size) {
  const root = join(base, 'workspace'), home = join(base, 'home'), allowed = new Set();
  function put(file, text) {
    const path = join(root, file);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, text);
    allowed.add(file);
  }
  for (let i = 0; i < size; i++) put(name(i), source(i));
  put('tsconfig.json', '{"compilerOptions":{"baseUrl":"."}}');
  return {root, home, allowed, edit(i) {
    const change = {file:name(i), before:source(i), after:source(i,true)};
    put(change.file, change.after);
    return [change];
  }};
}

const round = ms => +ms.toFixed(2);
function medians(rows) {
  return Object.fromEntries(Object.keys(rows[0]).map(key => {
    const sorted = rows.map(r => r[key]).sort((a,b) => a-b);
    return [key, sorted[sorted.length >> 1]];
  }));
}
function check(result, changes) {
  assert.deepEqual(result.locations?.map(({file,code}) => [file,code]), [[changes[0].file,2322]]);
}

function direct({root,home,allowed,edit}) {
  const catalog = new Catalog(root,home);
  const files = [...allowed].sort(), rows = [];
  let reads = 0, readMs = 0;
  const read = catalog.text.bind(catalog);
  catalog.text = file => {
    const start = performance.now();
    const text = read(file);
    reads++;
    readMs += performance.now() - start;
    return text;
  };
  function refresh(changes) {
    catalog.db.exec('BEGIN IMMEDIATE');
    catalog.refresh(files,files,changes && new Set(changes.map(c=>c.file)));
    catalog.db.exec('COMMIT');
  }
  try {
    const start = performance.now();
    refresh();
    const indexed = performance.now();
    prepare(catalog);
    const cold = {indexMs:round(indexed-start), prepareMs:round(performance.now()-indexed), reads};
    for (let i = 0; i < rounds; i++) {
      const changes = edit(i*2);
      const start = performance.now();
      refresh(changes);
      const ready = performance.now();
      assert.equal(catalog.stats.parsed,1);
      reads = readMs = 0;
      const result = compareDiagnostics(catalog, changes);
      const done = performance.now();
      check(result, changes);
      const row = {indexMs:round(ready-start), diagnosticMs:round(done-ready), totalMs:round(done-start),
        reads, readMs:round(readMs)};
      reads = 0;
      const repeat = performance.now();
      const same = compareDiagnostics(catalog, changes);
      row.repeatMs = round(performance.now()-repeat);
      assert.deepEqual(same,result);
      assert.equal(reads,0);
      rows.push(row);
    }
    return {cold, median:medians(rows), rows};
  } finally {
    catalog.semantic?.dispose();
    catalog.db.close();
  }
}

async function worker({root,home,allowed,edit}) {
  const policy = unkeyed ? undefined : {}, deadline = [], control = [];
  let approvals = 0;
  const index = new IndexClient({root,home,binary,aliases:true,policyKey:()=>policy,
    guard:file=>allowed.has(file), allow:async file=>{ approvals++; return allowed.has(file); }});
  // Wait for the actual terminal message even on a timeout, so that a late
  // result cannot overlap the next edit or bias its measured duration.
  async function sample(query, timeout) {
    approvals = 0;
    const start = performance.now();
    const drained = new Promise((resolve,reject) => {
      const exit = () => reject(Error('worker exited'));
      function receive(message) {
        if (!message.result && !message.error) return;
        index.worker.off('message',receive);
        index.worker.off('exit',exit);
        resolve();
      }
      index.worker.on('message',receive);
      index.worker.once('exit',exit);
    });
    const [result] = await Promise.all([index.ask(query,{timeout}),drained]);
    return {result, row:{ms:round(result.ms), drainedMs:round(performance.now()-start)}};
  }
  try {
    const warm = await sample({kind:'warm'},1500);
    if (warm.result.error) assert.equal(warm.result.error,'timeout');
    for (let i = 0; i < rounds*2; i++) {
      const changes = edit(i*2);
      await delay(25); // Let the real watcher observe the write before discovery.
      const capped = i % 2 === 0;
      const {result,row} = await sample({kind:'edit',changes}, capped ? editDeadline : undefined);
      if (capped && result.error === 'timeout') row.timeouts = 1;
      else {
        check(result, changes);
        assert.equal(result.stats.parsed,1);
        assert(result.stats.verifyMs >= 0);
        if (unkeyed) assert.equal(approvals,2*allowed.size);
        row.timeouts = 0;
      }
      (capped ? deadline : control).push(row);
    }
    const summarize = rows => ({...medians(rows),timeouts:rows.reduce((n,r)=>n+r.timeouts,0),rows});
    return {warm:{...warm.row,timeout:warm.result.error === 'timeout'},
      deadline:summarize(deadline), control:summarize(control)};
  } finally { await index.stop(); }
}

for (const size of sizes.length ? sizes : [128,1024]) {
  assert(Number.isInteger(size) && size >= rounds*4 && size <= 2048);
  const dir = mkdtempSync(join(tmpdir(),'edit-index-'));
  try {
    const component = direct(fixture(join(dir,'direct'),size));
    const client = await worker(fixture(join(dir,'worker'),size));
    console.log(JSON.stringify({node:process.version,size,rounds,unkeyed,editDeadline,component,client}));
  } finally { rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
}
