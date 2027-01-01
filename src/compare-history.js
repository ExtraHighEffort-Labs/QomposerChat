import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';
import { minimumRequests } from './compare-plan.js';

// Project every level of the snapshot onto a small storage schema. No plan
// text, check commands, paths, findings, handoffs or judge reasons survive.
const maxRows=32, maxRetired=4096;
const id=z.string().regex(/^[a-f0-9]{32}$/);
const variantId=z.enum(['a','b','c','d']);
const count=z.number().int().nonnegative();
const requests=count.max(100);
const metric=count.nullable().optional();
const status=z.enum(['waiting','running','passed','failed','cancelled','interrupted']);
const code=z.enum([
  'blocked','source_unavailable','worktree_failed','dirty_source','permission_denied','request_limit',
  'timeout','cancelled','interrupted','worker_failed','execution_failed','review_failed','review_incomplete',
  'tests_failed','task_failed','invalid_session','history_unavailable','stale',
]).optional().catch(undefined);
const evidence=z.object({
  status:z.enum(['unknown','passed','failed','blocked','timeout','skipped']),
  passed:count.optional(), failed:count.optional(), checks:count.optional(), stale:z.boolean().optional(),
});
const stage=z.object({
  role:z.enum(['architect','editor','tester','reviewer','judge']),status,requests,
  sessionId:z.string().regex(/^session-orbit-[a-f0-9]{32}-(?:worker|review)$/).optional().catch(undefined),
  inputTokens:metric,outputTokens:metric,
}).refine(s=>!s.sessionId || s.sessionId.endsWith('-review')===(s.role==='reviewer'));
const total=items=>items.reduce((n,item)=>n+item.requests,0);
const variant=z.object({
  id:variantId,mode:z.enum(['flash','architect']),status,code,requests,
  startedAt:count.optional(),finishedAt:count.optional(),added:metric,removed:metric,
  evidence:evidence.optional(),stages:z.array(stage).max(4),
}).refine(v=>v.requests===total(v.stages) && v.stages.every(s=>s.role!=='judge') &&
  new Set(v.stages.map(s=>s.role)).size===v.stages.length &&
  (v.status!=='passed' || (v.evidence?.status==='passed' && v.evidence.passed>0 &&
    v.evidence.failed===0 && !v.evidence.stale && (v.evidence.checks===undefined || v.evidence.checks===1))));
const comparison=z.object({
  id,sourceId:z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/).catch(''),
  status:z.enum(['preparing','running','completed','failed','cancelled','interrupted']),
  code,review:z.boolean(),revision:count,requestLimit:requests,requests,
  minutes:count.min(1).max(60),concurrency:count.min(1).max(4),
  createdAt:count,updatedAt:count,deadline:count,finishedAt:count.optional(),
  variants:z.array(variant).min(2).max(4),judge:stage.optional(),
  recommended:variantId.optional(),winner:variantId.optional(),
}).refine(row=>{
  const passed=row.variants.filter(v=>v.status==='passed').map(v=>v.id);
  return row.requests<=row.requestLimit && row.requestLimit>=minimumRequests(row) &&
    row.requests===total(row.variants)+(row.judge?.requests??0) &&
    (!row.judge || (row.review && row.judge.role==='judge')) &&
    row.concurrency<=row.variants.length && row.variants.every((v,i)=>v.id==='abcd'[i]) &&
    (row.status!=='completed' || passed.length>0) &&
    (!row.winner || (row.status==='completed' && passed.includes(row.winner))) &&
    (!row.recommended || (row.judge?.status==='passed' && passed.length>=2 && passed.includes(row.recommended)));
});
const summaries=z.array(comparison).max(maxRows+maxRetired);
const schema=z.object({
  comparisons:z.array(comparison).max(maxRows),retired:z.array(id).max(maxRetired),
}).refine(({comparisons,retired})=>
  new Set([...comparisons.map(row=>row.id),...retired]).size===comparisons.length+retired.length);
const spec=defineDomain({
  name:'orbit_comparisons',version:1,tables:{},
  global:{schema,initial:{comparisons:[],retired:[]}},
});

const active=row=>row.status==='preparing' || row.status==='running';
// A failed recheck can invalidate the last eligible choice. Allow only
// that terminal transition, with no new work and no prior owner choice.
function invalidated(row,update) {
  return row.status==='completed' && update.status==='failed' && update.code==='stale' &&
    update.requests===row.requests && !update.recommended && update.variants.length===row.variants.length &&
    update.variants.every((v,i)=>row.variants[i].status==='passed'
      ? v.status==='failed' && v.code==='stale' && v.evidence?.stale===true
      : v.status===row.variants[i].status);
}
function interrupt(item) {
  if (item.status==='waiting' || item.status==='running') item.status='interrupted';
}
function restore(row) {
  if (active(row)) row.status='interrupted';
  for (const variant of row.variants) {
    interrupt(variant);
    variant.stages.forEach(interrupt);
  }
  if (row.judge) interrupt(row.judge);
  return row;
}

export async function compareHistory(storage) {
  let domain,rows=[],retired=[],unavailable=false;
  let writing=Promise.resolve(true),closing;
  try {
    domain=await storage.open(spec);
    const saved=schema.parse(domain.global.get());
    rows=saved.comparisons.map(restore);
    retired=saved.retired;
  } catch { unavailable=true; }

  // Startup and retired IDs are never writable. Reserve new IDs before
  // yielding, but publish a snapshot only once its own write succeeds.
  const locked=new Set([...retired,...rows.map(row=>row.id)]);
  let published=rows;
  async function save(comparisons) {
    if (unavailable || closing) return false;
    try {
      const updates=summaries.parse(comparisons.filter(row=>!row?.historical));
      if (!updates.length) return false;
      const merged=new Map();
      for (const row of updates) {
        if (locked.has(row.id) || merged.has(row.id)) return false;
        merged.set(row.id,row);
      }
      for (const row of rows) {
        const update=merged.get(row.id);
        if (!update) merged.set(row.id,row);
        else if (update.revision<=row.revision || update.requests<row.requests ||
            (!active(row) && row.status!==update.status && !invalidated(row,update)) || row.winner ||
            (update.winner && (row.status!=='completed' ||
              !row.variants.some(v=>v.id===update.winner && v.status==='passed')))) return false;
      }
      // Keep replay protection even after the full summary ages out.
      if (merged.size+retired.length>maxRows+maxRetired) return false;
      const ordered=[...merged.values()].sort((a,b)=>Number(active(b))-Number(active(a)) || b.updatedAt-a.updatedAt);
      const expired=ordered.slice(maxRows).map(row=>row.id);
      for (const id of expired) locked.add(id);
      if (expired.length) retired=retired.concat(expired);
      rows=ordered.slice(0,maxRows);
      const value={comparisons:rows,retired};
      writing=writing.then(async ok=>{
        if (!ok || unavailable) return false;
        await domain.global.set(value);
        published=value.comparisons;
        return true;
      }).catch(()=>{ unavailable=true; return false; });
      return writing;
    } catch {
      unavailable=true;
      return false;
    }
  }

  return {
    has:id=>locked.has(id) || rows.some(row=>row.id===id),
    list:()=>structuredClone(published).map(row=>({...row,historical:true})),
    get unavailable(){return unavailable;},
    get full(){return rows.length+retired.length>=maxRows+maxRetired;},
    save,
    close() {
      closing??=writing.then(()=>domain?.close()).catch(()=>{ unavailable=true; });
      return closing;
    },
  };
}
