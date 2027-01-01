import { parentPort, workerData } from 'node:worker_threads';
import { watch, realpathSync } from 'node:fs';
import { enableCompileCache } from 'node:module';
import { join } from 'node:path';
import { Catalog, inventory } from './catalog.js';
import { firstTarget } from './first.js';

const { root, home, binary, aliases, caching } = workerData;
const scan = () => inventory(root,binary,aliases);
try {
  const cache = join(import.meta.dirname,'.ts-cache');
  if (realpathSync.native(cache) === cache) enableCompileCache(cache);
} catch { /* Optional for a source checkout. */ }
let catalog, watcher, dirty = false, observed = new Set();
function openCatalog() {
  catalog = new Catalog(root, home);
  try {
    watcher = watch(root, { recursive: true, persistent: false }, (event, file) => {
      dirty = true;
      // Bound notifications between requests. Missing paths or overflow
      // mean we cannot attribute every write to the reported edit.
      if (typeof file !== 'string' || !file || observed?.size >= 64) observed = null;
      else observed?.add(file.replaceAll('\\','/'));
    });
    watcher.on('error', () => { watcher.close(); watcher = undefined; dirty = true; });
  } catch { /* Reconciliation on every query also works without a watcher. */ }
}

function bounded(text, budget) {
  if (Buffer.byteLength(text) <= budget) return text;
  const marker = '\n[truncated]';
  return Buffer.from(text).subarray(0, budget - Buffer.byteLength(marker)).toString('utf8').replace(/\uFFFD$/, '') + marker;
}

let candidates, scanMs, pending, lastInventory;
function review(id,result,locations,pattern,prepare) {
  pending = {id,result,locations,prepare,reviewStart:performance.now()};
  parentPort.postMessage({id,verify:true,pattern,files:locations.map(row=>row.file)});
}
// Both direct and reauthorized maps can be followed by a semantic search.
// Publish first, then prepare the same snapshot outside the transaction.
async function publish(id,result,names) {
  parentPort.postMessage({id,result});
  if (!names || catalog.semantic || !catalog.files.size) return;
  const snapshot = catalog.files;
  try {
    if (![...names].slice(0,32).some(name=>catalog.matches(name).length)) return;
    const {prepare} = await import('./semantic.js');
    if (catalog.files === snapshot && !dirty) prepare(catalog);
  } catch { catalog.semantic = undefined; }
}
parentPort.on('message', async ({ id, query, allowed, sameKey, confirmed }) => {
  try {
    if (realpathSync.native(root) !== root) throw Error('boundary');
    if (confirmed !== undefined) {
      const current = pending;
      pending = undefined;
      if (id !== current?.id || !confirmed) throw Error('restricted');
      const checkStart = performance.now();
      current.result.stats.reviewMs = checkStart - current.reviewStart;
      delete current.reviewStart;
      // Authorization ran asynchronously. Check additions, deletions, ignore
      // changes and every file in the binding graph before releasing code.
      const paths = scan();
      if (dirty) throw Error('changed');
      catalog.verifySnapshot(paths,current.locations);
      current.result.stats.verifyMs = performance.now() - checkStart;
      current.result.stats.heapBytes = process.memoryUsage().heapUsed;
      return publish(id,current.result,current.prepare);
    }
    if (!allowed) {
      const start = performance.now();
      candidates = scan();
      scanMs = performance.now() - start;
      const invalidate = !watcher || dirty || candidates.length !== lastInventory?.length ||
        candidates.some((file,i)=>file!==lastInventory[i]);
      lastInventory = candidates;
      parentPort.postMessage({ id, candidates, invalidate });
      return;
    }
    const files = new Set(candidates);
    candidates = undefined;
    if (allowed.some(p => !files.has(p))) throw Error('boundary');
    if (!catalog) openCatalog();
    // Grant invalidation is independent of snapshot reuse. An unkeyed
    // request reaches here only after fresh checks on every candidate.
    const edits = query.kind === 'edit'
      ? new Set(query.changes.map(c=>c.file)) : undefined;
    const writes = watcher ? observed : null;
    observed = new Set();
    const wasDirty = dirty, revision = catalog.changes;
    dirty = false;
    const details = ['search','symbol'].includes(query.kind) ? await import('./semantic.js') : undefined;
    const budget = query.kind === 'auto' ? 800 : Math.max(128, Math.min(4000, query.budget ?? 1500));
    let result, target;
    const sources = new Set();
    const start = performance.now();
    catalog.db.exec('BEGIN IMMEDIATE');
    try {
      catalog.refresh(allowed,lastInventory,edits,writes);
      if ((caching && !sameKey) || (wasDirty && revision === catalog.changes) ||
          query.kind === 'edit' && query.changes.some(c=>typeof c.before !== 'string')) catalog.semantic = undefined;
      catalog.stats.scanMs = scanMs;
      catalog.stats.refreshMs = performance.now() - start;
      if (query.kind === 'edit' || query.kind === 'warm') result = { text:'', locations:[] };
      else if (query.kind === 'search') result = details.searchCallers(catalog,query);
      else if (details) result = details.describe(catalog, { ...query, budget }, sources);
      else if (query.kind === 'stats') result = { text: '', locations: [] };
      else result = catalog.map(query.text, query.kind === 'auto', budget);
      if (query.kind === 'auto' && query.first) {
        target = firstTarget(catalog,query.first,result,files.size!==allowed.length);
      }
      catalog.verify(result.locations);
      catalog.stats.queryMs = performance.now() - start - catalog.stats.refreshMs;
      catalog.db.exec('COMMIT');
    } catch (error) {
      catalog.db.exec('ROLLBACK');
      throw error;
    }
    result = { ...result, text: bounded(result.text, budget),
      stats: { ...catalog.stats, watcher: !!watcher, heapBytes: process.memoryUsage().heapUsed } };
    if (query.kind === 'warm') {
      if (catalog.files.size <= 2048 && catalog.stats.bytes <= 8 << 20) {
        const {prepare} = await import('./semantic.js');
        prepare(catalog);
      }
    }
    if (query.kind === 'edit') {
      if (files.size!==allowed.length || catalog.stats.skipped || dirty) throw Error('restricted');
      for (const change of query.changes) {
        if (!catalog.files.has(change.file) ||
            catalog.text(change.file).replaceAll('\r\n','\n') !== change.after.replaceAll('\r\n','\n')) throw Error('changed');
      }
      const {compareDiagnostics} = await import('./diagnostics.js');
      const delta = compareDiagnostics(catalog,query.changes);
      if (delta.text) {
        const emitted = [...delta.locations,...query.changes];
        return review(id,{...result,...delta},emitted);
      }
      result.reason = delta.reason ?? 'clean';
    }
    if (target?.row) {
      // The ordinary map must qualify within its original deadline. Binding a
      // cold project can take longer, outside the SQLite transaction.
      parentPort.postMessage({id,fallback:caching ? {text:'',locations:[]} : result,cold:!catalog.semantic});
      const loadStart = performance.now();
      try {
        const { firstEvidence } = await import('./semantic.js');
        const boundStart = performance.now();
        result.stats.compilerMs = boundStart - loadStart;
        result.first = firstEvidence(catalog,query.first.kind,target.row);
        result.stats.evidenceMs = performance.now() - boundStart;
      } catch {
        catalog.semantic = undefined;
        result.first = {reason:'unavailable'};
      }
      if (result.first.text) {
        return review(id,result,result.first.locations,target.row.name);
      }
    } else if (target) result.first = target;
    if ((caching || aliases) && result.locations.length) {
      // A denied or skipped input cannot pass full-snapshot verification.
      // Distinguish policy exclusions from a file changing during review.
      if (files.size!==allowed.length || catalog.stats.skipped) throw Error('restricted');
      // Symbol answers can embed indirect locations and type information.
      const locations = [...result.locations,...(query.hits ?? []),...[...sources].map(file=>({file}))];
      return review(id,result,locations,query.kind==='search'?query.symbol:undefined,query.prepare);
    }
    return publish(id,result,query.prepare);
  } catch (error) {
    pending = undefined;
    if (catalog) catalog.semantic = undefined;
    parentPort.postMessage({ id, error: error.code || (['boundary','changed','inventory','restricted'].includes(error.message)
      ? error.message : error.name) });
  }
});
