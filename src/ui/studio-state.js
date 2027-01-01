import { sessionIndex, states } from './sessions.js';
import { scope } from './resume-chat.js';
import { remoteRoot } from './remote-path.js';

export const roomKey = 'qomposer-room';

// Only a plain launch belongs to Studio. Links and already-selected panels
// keep their own navigation, including on hosts mounted below the origin.
export function startsInRoom(page, panel) {
  const { pathname, search, hash } = page.location;
  return panel === null && pathname === remoteRoot(page.document) && !search && !hash;
}

// Numeric poses correspond to the four rigs in studio-art. Unknown is
// deliberately separate from idle so reconnects never look like completion.
export function appearance(state) {
  switch (state) {
    case 'running':
      return { pose: 0, label: 'Active' };
    case 'approval':
    case 'question':
    case 'plan-review':
      return { pose: 1, label: states[state] };
    case 'failed':
      return { pose: 3, label: 'Failed' };
    case 'complete':
    case 'idle':
      return { pose: 2, label: states[state] };
    default:
      return { pose: null, label: 'Status unavailable' };
  }
}

// Never retain another session or hydrate its history for a tooltip.
export function modelLabel(list, id) {
  const selection = list.projectionsBySession?.[id]?.values?.modelSelection
    ?? list.byId[id]?.projectionValues?.modelSelection;
  const model = selection?.lastUsed?.model ?? selection?.next?.model;
  if (typeof model !== 'string' || !model.trim() || /[\x00-\x1f\x7f]/.test(model)) return 'Model unavailable';
  const name = model.trim();
  const native = /^deepseek-(?:v([\d.]+)-)?(pro|flash)$/i.exec(name);
  if (!native) return name.length > 48 ? name.slice(0, 47) + '…' : name;
  return (native[1] ? 'V' + native[1] + ' ' : '') + (native[2].toLowerCase() === 'pro' ? 'Pro' : 'Flash');
}

export function activityFor(state) {
  if (appearance(state).pose === 1) return 'waiting';
  if (state === 'failed' || state === 'complete' || state === 'idle') return state;
  return 'unknown';
}

const tools = new Map([
  ...['read', 'glob', 'grep', 'web_fetch', 'web_search'].map((name) => [name, 'reading']),
  ...['edit', 'write', 'apply_patch', 'str_replace_editor'].map((name) => [name, 'typing']),
  ...['bash', 'pwsh'].map((name) => [name, 'shell']),
]);

// Subscribe only to already-attached, running sessions. Use the changed
// entries, never the lazy (potentially very large) full event window.
const liveActions = new WeakMap();
export function watchActivity(source, publish) {
  // Room and companion can swap during a tool call. Keep only action kinds
  // and outstanding call IDs while this binding is alive, never the events.
  if (!liveActions.has(source)) liveActions.set(source, { calls: new Map(), phase: 'unknown' });
  const cursor = liveActions.get(source);
  const { calls } = cursor;
  let previous = 'unknown';
  function changed() {
    const { change, revision } = source.getSnapshot();
    const fresh = revision !== cursor.revision;
    if (fresh && (change.kind === 'replace' || revision !== cursor.revision + 1)) {
      calls.clear();
      cursor.phase = 'unknown';
    }
    cursor.revision = revision;
    const events = fresh && change.kind !== 'prepend' ? change.entries ?? [] : [];
    for (let i = Math.max(0, events.length - 128); i < events.length; i++) {
      const { type, data } = events[i].event;
      if (type === 'request/header' || type === 'turn/start' || type === 'turn/end') {
        calls.clear();
        cursor.phase = type === 'turn/end' ? 'unknown' : 'thinking';
      } else if (type === 'assistant/live-chunk') {
        const chunk = data.chunk.type;
        if (chunk === 'reasoning-delta') cursor.phase = 'thinking';
        if (chunk === 'text-delta' || chunk === 'tool-call-delta') cursor.phase = 'typing';
      } else if (type === 'tool/call') {
        if (data.callId != null && calls.size < 64) calls.set(data.callId, tools.get(data.name) ?? 'unknown');
        cursor.phase = 'unknown';
      } else if (type === 'tool/result') {
        calls.delete(data.callId ?? data.message?.source?.callId);
        cursor.phase = 'unknown';
      }
    }
    const next = calls.values().next().value ?? cursor.phase;
    if (previous !== next) {
      previous = next;
      publish(next);
    }
  }
  const off = source.subscribe(changed);
  changed();
  return off;
}

export function alternateRoom(id = '') {
  let sum = 0;
  for (const char of id) sum += char.codePointAt(0);
  return (sum & 1) === 1;
}

export function inventory(list, spaces, statuses, online, named) {
  if (!online || list.phase !== 'ready' || spaces.phase !== 'ready') return null;
  return sessionIndex(list, spaces, statuses, named);
}

// Only a reference to the selected session crosses the panel boundary.
// Resolve both the workspace and any subagent address from fresh metadata.
export function projectOf(id, rows, spaces) {
  return spaces.items.find((p) => p.sessionIds.includes(id)) ??
    rows?.find((row) => row.id === id || row.minions?.some(child=>child.id===id))?.project;
}

export function roomRows(rows, project, previous = []) {
  if (!rows) return [];
  const available = rows.filter((r) => r.project?.workspaceId === project?.workspaceId);
  const byId = new Map(available.map((row) => [row.id, row]));
  const desks = new Map(available.filter(row=>typeof row.address==='string').map(row=>[row.id,row]));
  const hosts = new Map();
  for (const row of available) {
    if (!row.address || typeof row.address!=='object') continue;
    // Keep the real direct-parent address for navigation. Nested helpers
    // share the nearest visible desk even if rows arrive out of order.
    const path = new Set();
    let id=row.id;
    while (byId.has(id) && !desks.has(id) && !hosts.has(id) && !path.has(id)) {
      path.add(id);
      id=byId.get(id).address?.parentSessionId;
    }
    const root=hosts.get(id) ?? id;
    for (const key of path) hosts.set(key,root);
    const parent=desks.get(root);
    if (!parent) continue; // Archived, filtered, cyclic or cross-project parent.
    if (!parent.minions) desks.set(root,{...parent,minions:[]});
    desks.get(root).minions.push({...row,deskId:root,
      deskLabel:parent.handle ? '@'+parent.handle : parent.title});
  }
  const result = [];
  for (const id of previous) if (desks.has(id)) {
    result.push(desks.get(id));
    desks.delete(id);
  }
  return result.concat([...desks.values()]);
}

export function canEnter(row, latest) {
  const fresh = latest?.find((candidate) => candidate.id === row.id);
  if (!fresh?.canOpen || fresh.project?.workspaceId !== row.project?.workspaceId) return false;
  return (
    !!row.address && !!fresh.address && typeof row.address === typeof fresh.address &&
    row.address.childSessionId === fresh.address.childSessionId &&
    row.address.parentSessionId === fresh.address.parentSessionId &&
    row.address.mode === fresh.address.mode
  );
}

export const scenes = ['Sunroom', 'Skyline', 'Clay', 'Dusk'];
const styleKey = 'qc.studio.styles.v1';
const validProject = (id) => typeof id === 'string' && /^[\w.-]{1,128}$/.test(id);
const valid = (id, value) =>
  validProject(id) &&
  Number.isInteger(value) &&
  value >= 0 &&
  value < scenes.length;

// Session storage only contains opaque workspace IDs and palette numbers.
// Like the native draft adapter, discard a prior device login's preferences.
export function roomStyles(page) {
  const login = page.document.querySelector('meta[name="orbit-remote"][content="on"]')
    ? scope(page.document)
    : 'local';
  const styles = new Map();
  let project, dock = 'strip';
  try {
    const data = JSON.parse(page.sessionStorage.getItem(styleKey));
    if (login && data?.login === login && Array.isArray(data.styles) && data.styles.length <= 128) {
      if (validProject(data.project)) project = data.project;
      if (['strip','expanded','hidden'].includes(data.dock)) dock = data.dock;
      for (const pair of data.styles)
        if (Array.isArray(pair) && valid(pair[0], pair[1])) styles.set(pair[0], pair[1]);
    }
  } catch {
    /* Browsers may block storage. */
  }
  function save() {
    try {
      if (login) page.sessionStorage.setItem(styleKey, JSON.stringify({ login, project, dock, styles: [...styles] }));
    } catch {
      /* In-memory preferences still work. */
    }
  }
  return {
    get project() { return project; },
    get dock() { return dock; },
    setDock(mode) {
      if (!['strip','expanded','hidden'].includes(mode) || mode===dock) return;
      dock=mode;
      save();
    },
    select(id) {
      if (!validProject(id) || id === project) return;
      project = id;
      save();
    },
    get: (id) => styles.get(id) ?? Number(alternateRoom(id)),
    set(id, value) {
      if (!valid(id, value)) return;
      styles.delete(id);
      styles.set(id, value);
      if (styles.size > 128) styles.delete(styles.keys().next().value);
      save();
    },
    clear() {
      project = undefined;
      dock = 'strip';
      styles.clear();
      try {
        page.sessionStorage.removeItem(styleKey);
      } catch {}
    },
  };
}

export function projectStats(rows) {
  const counts = new Map();
  for (const row of rows ?? []) {
    const key = row.project?.workspaceId;
    let item = counts.get(key);
    if (!item) counts.set(key, (item = { total: 0, active: 0, waiting: 0 }));
    if (typeof row.address==='object') {
      item.minions = (item.minions ?? 0) + 1;
      if (row.state==='running') item.activeMinions = (item.activeMinions ?? 0) + 1;
      continue;
    }
    item.total++;
    if (row.state === 'running') item.active++;
    if (row.pending) item.waiting++;
  }
  return counts;
}

export function validFolder(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 128 &&
    name.trim() === name &&
    !/[<>:"/\\|?*\u0000-\u001f]|\.$/.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  );
}

// A successful mkdir is never repeated if adopting the folder subsequently
// fails. Only paths supplied by the directory service cross this boundary.
export async function addProject({ parent, name, created }, { allowed, mkdir, adopt, onCreated }) {
  if (!parent || !allowed() || (name !== undefined && !validFolder(name))) throw Error('Unavailable');
  let path = created || parent;
  if (name !== undefined && !created) {
    path = await mkdir(parent, name);
    if (typeof path !== 'string' || !path) throw Error('Folder unavailable');
    onCreated(path);
  }
  if (!allowed()) throw Error('Unavailable');
  return adopt({ path });
}
