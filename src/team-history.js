import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';
import { teamRoles } from './team-plan.js';

// Only these fields cross the storage boundary. In particular there is no
// task brief, title, path, command, output, handoff or owner-authored message.
const maxTeams = 32;
const maxRetired = 4096;
const id = z.string().regex(/^[a-f0-9]{32}$/);
const count = z.number().int().nonnegative();
const round = count.max(1);
const code = z.enum([
  'blocked','source_unavailable','worktree_failed','dirty_source','permission_denied','request_limit',
  'timeout','cancelled','interrupted','worker_failed','execution_failed','review_failed','review_incomplete',
  'tests_failed','task_failed','invalid_session','history_unavailable',
]).optional().catch(undefined);
const evidence = z.object({
  status:z.enum(['unknown','passed','failed','blocked','timeout','skipped']),
  passed:count.optional(), failed:count.optional(), checks:count.optional(), stale:z.boolean().optional(),
});
const task = z.object({
  id:z.string().regex(/^(?:t[1-8]|repair)$/), role:z.enum(teamRoles),
  status:z.enum(['waiting','running','approval','passed','failed','blocked','cancelled','interrupted']),
  code, round, requests:count.max(100), evidence:evidence.optional(),
  sessionId:z.string().regex(/^session-orbit-[a-f0-9]{32}-(?:worker|review)$/).optional().catch(undefined),
});
const team = z.object({
  id, sourceId:z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/).catch(''),
  status:z.enum(['preparing','running','waiting','completed','failed','cancelled','interrupted']),
  code, round, revision:count, requestLimit:count.min(4).max(100), requests:count.max(100),
  minutes:count.min(1).max(60), concurrency:count.min(1).max(4),
  createdAt:count, updatedAt:count, deadline:count, finishedAt:count.optional(),
  tasks:z.array(task).min(2).max(9),
}).refine(row=>row.requests<=row.requestLimit && new Set(row.tasks.map(t=>t.id)).size===row.tasks.length);
const summaries = z.array(team).max(maxTeams+maxRetired);
const schema = z.object({
  teams:z.array(team).max(maxTeams), retired:z.array(id).max(maxRetired),
}).refine(({teams,retired})=>new Set([...teams.map(t=>t.id),...retired]).size===teams.length+retired.length);
const spec = defineDomain({
  name:'orbit_teams',version:1,tables:{},
  global:{schema,initial:{teams:[],retired:[]}},
});

const active = row=>['preparing','running','waiting'].includes(row.status);
function restore(row) {
  if (active(row)) row.status='interrupted';
  for (const task of row.tasks) {
    if (['waiting','running','approval'].includes(task.status)) task.status='interrupted';
  }
  return row;
}

export async function teamHistory(storage) {
  let domain, rows=[], retired=[], unavailable=false;
  let writing=Promise.resolve(true), closing;
  try {
    domain=await storage.open(spec);
    const saved=schema.parse(domain.global.get());
    rows=saved.teams.map(restore);
    retired=saved.retired;
  } catch { unavailable=true; }

  // Reserving an ID is immediate. Only acknowledged records appear in list().
  let published=rows;
  // Startup records and evicted IDs are never writable runs in this process.
  const locked=new Set([...retired,...rows.map(row=>row.id)]);
  async function save(teams) {
    if (unavailable || closing) return false;
    try {
      const updates=summaries.parse(teams.filter(row=>!row?.historical));
      const merged=new Map();
      for (const row of updates) {
        if (locked.has(row.id) || merged.has(row.id)) return false;
        merged.set(row.id,row);
      }
      for (const row of rows) {
        const update=merged.get(row.id);
        if (update && (update.revision<row.revision || (!active(row) && active(update)))) return false;
        if (!update) merged.set(row.id,row);
      }
      // Stop admitting new IDs at capacity. Dropping the oldest ID would
      // allow a delayed retry to dispatch a previously executed plan.
      if (merged.size+retired.length>maxTeams+maxRetired) return false;
      const ordered=[...merged.values()].sort((a,b)=>Number(active(b))-Number(active(a)) || b.updatedAt-a.updatedAt);
      const expired=ordered.slice(maxTeams).map(row=>row.id);
      for (const id of expired) locked.add(id);
      if (expired.length) retired=retired.concat(expired);
      rows=ordered.slice(0,maxTeams);

      // Reserve synchronously above. A launch may proceed only after its
      // own snapshot is durable, even if earlier updates are still queued.
      const value={teams:rows,retired};
      writing=writing.then(async ok=>{
        if (!ok || unavailable) return false;
        await domain.global.set(value);
        published=value.teams;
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
    list:()=>structuredClone(published).map(row=>({...row,historical:true,canRepair:false})),
    get unavailable(){return unavailable;},
    get full(){return rows.length+retired.length>=maxTeams+maxRetired;},
    save,
    close() {
      closing??=writing.then(()=>domain?.close()).catch(()=>{ unavailable=true; });
      return closing;
    },
  };
}
