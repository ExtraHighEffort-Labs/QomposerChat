import { randomBytes } from 'node:crypto';
import { reviewDiff, undoHunks } from './review-diff.js';
import { reviewTask } from './review-task.js';

export function refuse(code) {
  throw Object.assign(Error(code),{code});
}

// Hunk ids identify a revision of a file, never a patch supplied by a client.
export function selectedEntries(changes,diff,ids) {
  const wanted=new Set(ids), entries=[];
  if (wanted.size!==ids.length || !ids.length) refuse('invalid');
  for (const change of changes) {
    const file=diff.files.find(f=>f.file===change.file);
    if (!file) refuse('stale');
    const selected=file.hunks.filter(h=>wanted.delete(h.id)).map(h=>h.id);
    if (!selected.length) continue;
    const entry={...change,before:undoHunks(change,selected)};
    // A partial undo does not reestablish the older checkpoint's identity.
    if (selected.length!==file.hunks.length) delete entry.beforeVersion;
    entries.push(entry);
  }
  if (wanted.size || !entries.length) refuse('stale');
  return entries;
}

export function undoPreview(entries) {
  return reviewDiff(entries.map(({file,before,after})=>({file,before:after,after:before})));
}

export function fixTask(diff,comments) {
  const task=reviewTask(diff,comments);
  if (task.length>4000) refuse('limit');
  return task;
}

// The native web host provides the same PeerScope for one browser login.
// Only the reviewed selection can be applied, once, within two minutes.
export function previewTickets(clock=Date.now) {
  const tickets=new Map();
  function key({sessionId,turn,revision,hunks}) {
    return JSON.stringify([sessionId,turn,revision,[...hunks].sort()]);
  }
  return {
    issue(peer,agent,request) {
      const now=clock();
      for (const [id,t] of tickets) if (now>=t.until || t.peer.signal?.aborted) tickets.delete(id);
      while (tickets.size>=64) tickets.delete(tickets.keys().next().value);
      const ticket=randomBytes(24).toString('hex');
      tickets.set(ticket,{peer,agent,key:key(request),until:now+120000});
      return ticket;
    },
    consume(peer,agent,request) {
      const item=tickets.get(request.ticket);
      if (!item || item.peer!==peer || item.agent!==agent || item.key!==key(request) ||
          item.until<=clock() || peer.signal?.aborted) refuse('expired');
      tickets.delete(request.ticket);
    },
  };
}
