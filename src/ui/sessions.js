// Read only host list metadata, never retain a session or open its history for a row.
export const states = {
  approval: 'Needs approval', question: 'Needs input', 'plan-review': 'Review plan',
  running: 'Running', failed: 'Failed', complete: 'Completed', idle: 'Idle', unknown: 'Unknown',
};

// The focused bot and the room use the same priority as the Agents board.
// This also lets the header subscribe to a single status without rebuilding
// the project index while a different session is streaming.
export function sessionState(ready, status, session, child=false) {
  if (!ready) return 'unknown';
  const pending = status?.pendingInteraction?.kind;
  if (pending) return pending === 'approval' || pending === 'plan-review' ? pending : 'question';
  const running = status?.running ?? (child ? undefined : session?.running);
  if (running === true) return 'running';
  if (status?.orbitLast === 'failed' || status?.completionFailed) return 'failed';
  if (status?.orbitLast === 'complete' || session?.projectionValues?.subagentTiming?.lastTurnCompleted) return 'complete';
  return running === false ? 'idle' : 'unknown';
}

export function sessionIndex(list, workspaces, statuses, includeBlank=false) {
  const owners = new Map();
  for (const project of workspaces.items)
    for (const id of project.sessionIds) owners.set(id, project);
  const hidden = new Set(workspaces.archivedSessionIds);
  const pinned = new Set(workspaces.pinnedSessionIds);
  const seen = new Set(), rows = [];
  const ready = list.phase === 'ready';
  const roots = list.ids.map(id => list.byId[id]).filter(row =>
    row && (!row.blank || includeBlank===true || includeBlank?.has?.(row.id)) &&
      !hidden.has(row.id) && row.origin !== 'side' && row.origin !== 'subagent');
  roots.sort((a,b) => b.updatedAt - a.updatedAt);
  function append(id, parent, child) {
    if (seen.has(id) || hidden.has(id)) return;
    seen.add(id);
    const session = list.byId[id];
    const status = statuses.get(id);
    const project = owners.get(id) ?? parent?.project;
    const pending = status?.pendingInteraction?.kind;
    const state = sessionState(ready,status,session,!!child);
    const row = {
      id, project, state, pending: ready && !!pending, parent: parent?.title,
      title: child?.label || session?.title || child?.name || session?.displayTitle || 'Untitled agent',
      pinned: pinned.has(id), updated: session?.updatedAt ?? child?.createdAt ?? 0,
      address: child ? {parentSessionId:parent.id,childSessionId:id,mode:child.mode} : id,
      canOpen: ready && child?.mode !== 'external' && session?.formatStatus !== 'migration-required',
    };
    rows.push(row);
    for (const entry of list.projectionsBySession[id]?.values?.subagentCatalog ?? [])
      append(entry.id, row, entry);
  }
  for (const root of roots) append(root.id);
  return rows;
}

export function matches(text, query) {
  const haystack = text.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(token => haystack.includes(token));
}

export function showActivity(row) {
  return row.pending || row.state === 'running' || row.state === 'failed';
}

const monthDay = { month:'short', day:'numeric' };
const maxDateMs = 8_640_000_000_000_000; // Date's upper limit of 100 million days.

export function timeLabel(value, now, formats) {
  if (!Number.isFinite(value) || value <= 0) return '';
  const minutes = Math.max(0, Math.floor((now-value)/60000));
  if (minutes < 1) return 'Now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes/60) + 'h';
  // Preserve the one-off path and its "Invalid Date" result outside the supported range.
  if (!formats || value > maxDateMs) return new Date(value).toLocaleDateString(undefined, monthDay);
  formats.monthDay ??= new Intl.DateTimeFormat(undefined, monthDay).format;
  return formats.monthDay(value);
}
