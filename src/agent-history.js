import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';

// The host owns durability and isolation just as it does for native workspace
// membership. The job journal contains no prompt, output, path or command.
const count = z.number().int().nonnegative();
const status = z.enum(['queued','preparing','running','reviewing','completed','failed','cancelled','blocked','interrupted']);
const evidence = z.object({
  status:z.enum(['unknown','passed','failed','blocked','timeout','skipped']),
  edits:count.optional(), failures:count.optional(), checks:count.optional(),
  passed:count.optional(), failed:count.optional(), stale:z.boolean().optional(),
});
const record = z.object({
  id:z.string().regex(/^[a-f0-9]{32}$/), sourceId:z.string().min(1).max(256),
  status, review:z.boolean(), requests:count, requestLimit:count.max(50), minutes:count.max(60),
  preset:z.enum(['read','research','edit','write']).optional(),
  updatedAt:count, createdAt:count, startedAt:count.optional(), finishedAt:count.optional(),
  code:z.string().regex(/^[a-z_]{1,32}$/).optional(),
  workerId:z.string().optional(), reviewerId:z.string().optional(),
  worktreeId:z.string().regex(/^[a-f0-9]{32}$/).optional(),
  total:count.optional(), evidence:evidence.optional(),
}).refine(r=>(!r.workerId || r.workerId==='session-orbit-'+r.id+'-worker') &&
  (!r.reviewerId || r.reviewerId==='session-orbit-'+r.id+'-review') &&
  (!r.worktreeId || (r.worktreeId!==r.id && r.review && r.requestLimit>=3)));
const spec = defineDomain({
  name:'orbit_agents',version:1,tables:{},
  global:{schema:z.object({runs:z.array(record).max(100)}),initial:{runs:[]}},
});
const pending = new Set(['queued','preparing','running','reviewing']);

export async function agentHistory(storage) {
  const domain = await storage.open(spec);
  const previous = domain.global.get().runs.map(run=>({
    ...run, status:pending.has(run.status)?'interrupted':run.status,
    ...(run.workerId && !['read','research'].includes(run.preset) &&
      {branch:'orbit/'+(run.worktreeId??run.id)}), historical:true,
  }));
  let next,writing,unavailable=false;
  async function publish() {
    try {
      while (next) {
        const value = next;
        next = undefined;
        await domain.global.set(value);
      }
    } catch { unavailable=true; }
    finally { writing=undefined; }
  }
  return {
    has:id=>previous.some(row=>row.id===id),
    list:runs=>runs.concat(previous).slice(0,100),
    get unavailable(){return unavailable;},
    save(runs) {
      if (unavailable) return;
      const parsed = spec.global.schema.safeParse({runs});
      if (!parsed.success) { unavailable=true; return; }
      next = parsed.data;
      writing ??= publish();
    },
    async close() { await writing; await domain.close(); },
  };
}
