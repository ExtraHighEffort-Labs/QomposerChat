import { remoteRoot } from './remote-path.js';
import { sessionIndex } from './sessions.js';

const busyText = 'This agent is still working. Stop it or answer its request first.';
const reasons = {
  busy: busyText, active: busyText, 'session-active': busyText, 'workspace/session-active': busyText,
  forbidden: 'This device can’t change that chat.',
  'session/not-found': 'That chat no longer exists.', 'not-found': 'That chat no longer exists.',
};

// A completed deletion hides its desks before the next host list arrives.
// Session IDs are never reused, so an entry can't hide a later chat.
let gone = new Set();
const listeners = new Set();
export const removed = {
  getSnapshot: () => gone,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  add(ids) {
    gone = new Set([...gone, ...ids]);
    for (const fn of listeners) fn();
  },
};

// Subagents live and die with their conversation. Only a root has its own
// archive flag and its own place in a project.
export const manageable = (row) => typeof row?.address === 'string';

export function family(list, id) {
  const ids = new Set([id]);
  for (const key of ids)
    for (const child of list.projectionsBySession?.[key]?.values?.subagentCatalog ?? []) ids.add(child.id);
  return ids;
}

export function isBusy(ctx, id) {
  const list = ctx.sessions.list.getSnapshot(), statuses = ctx.uiSession.sessionStatus.getSnapshot();
  return [...family(list, id)].some((key) => {
    const status = statuses.get(key);
    return !!status?.pendingInteraction || (status?.running ?? list.byId[key]?.running) === true;
  });
}

// Use the normal index with the archive flags inverted, so titles, subagent
// counts and project ownership follow the same rules in both tabs.
export function archivedRows(list, spaces, statuses, workspaceId, hidden = gone) {
  if (list.phase !== 'ready' || spaces.phase !== 'ready') return [];
  const archived = new Set(spaces.archivedSessionIds);
  const inverted = { ...spaces, archivedSessionIds: list.ids.filter((id) => !archived.has(id)) };
  return sessionIndex(list, inverted, statuses, true).filter((row) => manageable(row) && archived.has(row.id) &&
    !hidden.has(row.id) && row.project?.workspaceId === workspaceId);
}

export function failure(error) {
  const code = error?.rpcError?.code ?? error?.code;
  return Object.hasOwn(reasons, code ?? '') ? reasons[code] : error?.explanation;
}

export async function deleteSession(workspaceId, sessionId) {
  const response = await fetch(remoteRoot() + 'orbit/session-removal', {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    cache: 'no-store', referrerPolicy: 'origin',
    headers: { 'Content-Type': 'application/json', 'X-Orbit-Session': '1' },
    body: JSON.stringify({ action: 'delete', workspaceId, sessionId, confirm: sessionId }),
  });
  const result = await response.json().catch(() => null);
  if (response.ok && result?.ok === true && result.sessionId === sessionId) return;
  const error = typeof result?.error === 'string' ? result.error : undefined;
  throw Object.assign(Error('Session removal failed'), {
    code: response.status === 401 || response.status === 403 ? 'forbidden' : error,
    // The host may send a sentence. Never show an unknown bare code.
    explanation: error && error.length <= 240 && /\s/.test(error) ? error : undefined,
  });
}

const allowed = (ctx, id, action) => ctx.remoteAccess.source('session', id, action).getSnapshot();
export function capabilities(ctx, row) {
  const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(row.id);
  const may = manageable(row) && allowed(ctx, row.id, archived ? 'workspace/unarchiveSession' : 'workspace/archiveSession');
  return { archived, busy: isBusy(ctx, row.id), move: may, remove: may && !!row.project?.workspaceId };
}

// A deleted chat can still be mounted behind the room. Open a new chat in the
// same project, or fall back to the room if this device can't create one.
function leave(ctx, workspaceId) {
  const nav = ctx.get('uiWorkspace');
  // Creating a chat is a global grant, which the service answers by callback.
  let canCreate = false;
  ctx.remoteAccess.whenAccess('session/create', () => { canCreate = true; return () => {}; })();
  if (nav && canCreate) nav.startSession(workspaceId, { clearPreviousDraft: false });
  else ctx.layout.selectPanel('qomposer-room');
}

export async function setArchived(ctx, row, value) {
  if (value && isBusy(ctx, row.id)) throw Object.assign(Error('Busy'), { code: 'busy' });
  // Never pass stopActivity. The workspace service clears an archived main chat.
  const nav = ctx.get?.('uiWorkspace');
  if (value && nav?.archiveSession) await nav.archiveSession(row.id);
  else await (value ? ctx.workspaces.archiveSession(row.id) : ctx.workspaces.unarchiveSession(row.id));
  globalThis.window?.dispatchEvent?.(new Event('qc:roster-change'));
}

export async function removeForever(ctx, row) {
  if (isBusy(ctx, row.id)) throw Object.assign(Error('Busy'), { code: 'busy' });
  const list = ctx.sessions.list.getSnapshot();
  const ids = family(list, row.id);
  await deleteSession(row.project.workspaceId, row.id);
  const { byId } = ctx.sessions.list.getSnapshot();
  const open = [...ids].some((id) => (byId[id] ?? list.byId[id])?.retainedBy?.mainView > 0);
  removed.add(ids);
  globalThis.window?.dispatchEvent?.(new Event('qc:roster-change'));
  // The deletion already succeeded. Navigation or a list refresh can't undo it.
  try { if (open) leave(ctx, row.project.workspaceId); } catch { console.warn('Navigation after deletion failed'); }
  ctx.sessions.refresh?.().catch(() => {});
}
