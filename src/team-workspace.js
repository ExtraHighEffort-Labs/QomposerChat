import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentWorktree, checkAgentWorktree } from './agent-worktree.js';
import { collectReview, reviewablePath } from './agent-review.js';
import { isTeamFile } from './team-plan.js';

const fail = (code='worktree_failed')=>{throw Object.assign(Error(code),{code});};
const fold = part=>part.normalize('NFKC').toLowerCase().toUpperCase().normalize();

// Preflight before spending on the first model call. A missing suffix can
// only be created through the native guarded write path. Linked ancestors,
// aliases and a directory in place of a file are never valid assignments.
export function preflightTeamFiles(root,paths) {
  for (const file of paths) {
    if (!isTeamFile(file) || !reviewablePath(file)) fail();
    let dir=root;
    const parts=file.split('/');
    for (const [i,part] of parts.entries()) {
      let found=false;
      for (const name of readdirSync(dir)) {
        if (name===part) found=true;
        else if (fold(name)===fold(part)) fail();
      }
      dir=join(dir,part);
      const info=lstatSync(dir,{throwIfNoEntry:false});
      if (!info && !found) break;
      if (!info || !found || realpathSync.native(dir)!==dir ||
          (i===parts.length-1 ? !info.isFile() || info.nlink!==1 : !info.isDirectory())) fail();
    }
  }
}

// Inspect the barrier between two waves. A new or modified file must be
// attributable to a successful native write from exactly one of the roles
// in this wave. Index changes and foreign edits invalidate the entire pass.
export function confirmTeamDelta(previous,current,writes) {
  const left=previous.entriesByPath,right=current.entriesByPath;
  const changed=new Set();
  for (const file of new Set([...left.keys(),...right.keys(),...writes.keys()])) {
    const a=left.get(file),b=right.get(file);
    if (!b || a?.index!==b.index) fail();
    if (writes.has(file)) {
      if (!b.observed || b.observed!==writes.get(file)) fail();
      if (a?.hash!==b.hash) changed.add(file);
    } else if (!a || b.stamp!==a.stamp || b.hash!==a.hash) fail();
  }
  if (!writes.size && current.fingerprint!==previous.fingerprint) fail();
  return changed;
}

// One checkout for the whole plan. Dependencies see actual earlier writes.
// The base branch and parent checkout are never mutated after allocation.
export function teamWorkspace({root,pool,plan,current}) {
  const options={root,pool,id:plan.id};
  const assigned=new Set(plan.tasks.flatMap(task=>task.files));
  const writes=new Map();
  let work,previous,signal,repairFiles;
  function live() {
    signal?.throwIfAborted();
    if (!current()) fail('source_unavailable');
  }
  async function inventory(observeFile) {
    live();
    try {
      await checkAgentWorktree({...options,...work,signal});
      const snapshot=await collectReview({...work,signal,team:true,observeFile});
      if (snapshot.files.length!==snapshot.total || snapshot.files.some(f=>!assigned.has(f))) fail();
      live();
      return snapshot;
    } catch { signal.throwIfAborted();fail(); }
  }
  async function recheck(observeFile) {
    if (!previous) fail();
    confirmTeamDelta(previous,await inventory(observeFile),new Map());
  }
  return {
    get tree(){return work?.tree;},
    get fingerprint(){return previous?.fingerprint;},
    get files(){return previous?.files??[];},
    get reviewFiles(){return repairFiles??previous?.files??[];},
    async prepare(context) {
      signal=context.signal;
      live();
      try { work=await createAgentWorktree({...options,signal}); }
      catch(error) { fail(error?.code==='dirty_source'?'dirty_source':'worktree_failed'); }
      previous=await inventory();
      if (previous.total) fail();
      preflightTeamFiles(work.tree,assigned);
      return work;
    },
    recheck,
    async beforeWave(tasks,{observeFile}={}) {
      writes.clear();
      await recheck(observeFile);
      preflightTeamFiles(work.tree,tasks.flatMap(task=>task.files));
    },
    record(task,mutations,observations) {
      live();
      if ((task.role==='implementer' || task.id==='repair') && !mutations.size) fail('task_failed');
      for (const file of mutations) {
        if (!file || !task.files.includes(file) || writes.has(file) || !observations?.has(file))
          fail('permission_denied');
        writes.set(file,observations.get(file));
      }
    },
    async afterWave(tasks,{observeFile}={}) {
      const next=await inventory(observeFile);
      const changed=confirmTeamDelta(previous,next,writes);
      for (const task of tasks) {
        if ((task.role==='implementer' || task.id==='repair') && !task.files.some(file=>changed.has(file)))
          fail('task_failed');
        // A repair can put a file back to HEAD. The new reviewer still
        // needs to inspect the actual repair, even if Git now reports clean.
        if (task.id==='repair') repairFiles=task.files.filter(file=>changed.has(file));
      }
      previous=next;
      writes.clear();
    },
  };
}
