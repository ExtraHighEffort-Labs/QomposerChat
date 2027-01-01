import { advanceTask, renderTask, startsNewTask } from './task-state.js';

// The host owns the conversation log. Keep only a bounded view per loaded
// session and rebuild it from the original projections on a real resume.
export function taskBoundary(session,source) {
  return {cut:source==='resume'?session.firstLiveSeq:0,reason:'resume'};
}

export function observeBoundary(state,event) {
  const {type,data}=event;
  if (type==='compaction/end' && !Object.hasOwn(data,'error')) {
    state.cut=event.seq+1;
    state.reason='compact';
    state.compactionId=data.compactionId;
    state.cached=undefined;
    state.anchor=undefined;
  }
  if (type==='workspace-root/change' || type==='environment/change' ||
      (type==='user/message' && state.cut && startsNewTask(data))) {
    state.cut=0;
    state.cached=undefined;
    state.anchor=undefined;
  }
  if (type==='user/message' && state.cut && event.seq>=state.cut &&
      ['user','retry'].includes(data.source?.kind) && event.surfaceOp==='append') state.anchor??=data.id;
}

// Walk only actual compact replacements backwards. This can cross several
// summaries without treating their generated prose as a user instruction.
// Retractions and other surface replacements do not restore shadowed text.
function admitted(session,events,boundary) {
  const visible=new Set(session.surface.nodes);
  const closed=new Set();
  let checkpoint,barrier=-1;
  for (let i=events.length-1;i>=0;i--) {
    const {seq,type,data,surfaceOp}=events[i];
    if (type==='compaction/end' && !Object.hasOwn(data,'error')) closed.add(data.compactionId);
    if (!visible.has(seq) || type!=='user/message' || surfaceOp?.op!=='replace' ||
        data.source?.kind!=='compact-checkpoint') continue;
    const id=data.source.compactionId;
    const summary=events[i-1];
    if (!closed.has(id) || summary?.type!=='compaction/summary' || summary.seq!==seq-1 ||
        summary.data.compactionId!==id || !Array.isArray(summary.data.shadowedSeqs)) continue;
    if (id===boundary.compactionId) checkpoint=data.id;
    const omitted=new Set(summary.data.omittedSeqs);
    for (const index of summary.data.shadowedSeqs) {
      if (!Number.isSafeInteger(index) || index<0 || index>=seq) continue;
      if (omitted.has(index)) {
        // A hidden human correction or reset can invalidate every prior
        // objective. Discard the earlier state without reading that text.
        const hidden=events[index];
        if (hidden?.type==='user/message' && ['user','compact-checkpoint'].includes(hidden.data.source?.kind))
          barrier=Math.max(barrier,index);
      } else visible.add(index);
    }
  }
  return {visible,checkpoint,barrier};
}

const tracked=new Set(['turn/start','turn/end','tool/call','tool/result','user/message',
  'workspace-root/change','environment/change','todo/write','team/task']);

export async function taskSnapshot(session,boundary,signal) {
  const {cut,reason}=boundary;
  if (!cut || cut>session.seq || cut>65536 || signal.aborted) return;
  const generation=session.surface.contentGeneration;
  if (boundary.cached?.generation===generation && boundary.cached.cut===cut) return boundary.cached;
  const events=await session.readEvents(0,cut);
  if (signal.aborted || cut!==boundary.cut || generation!==session.surface.contentGeneration) return;
  const {visible,checkpoint,barrier}=admitted(session,events,boundary);
  if (reason==='compact' && !checkpoint) return;
  let state;
  for (const event of events) {
    const {seq,type,data}=event;
    if (seq<=barrier || !tracked.has(type) || !session.isOwnSeq(seq)) continue;
    if (type==='user/message' || type==='tool/result') {
      if (!visible.has(seq)) continue;
      const message=session.deriveEventMessage(event);
      if (!message) continue;
      if (type==='user/message') {
        if (message.source?.kind==='user') state=advanceTask(state,{...event,data:message});
      } else state=advanceTask(state,{...event,data:{...data,message}});
    } else state=advanceTask(state,event);
  }
  const text=renderTask(state);
  boundary.cached={cut,generation,reason,text,checkpoint};
  return boundary.cached;
}
