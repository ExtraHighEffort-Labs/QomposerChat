import { remoteRoot } from './remote-path.js';

// A single tab, authenticated device login and origin. Keep the last selection
// and at most eight plain drafts. Never serialize a shell, URL, file, or path.
const key = 'orbit.resume.v1';
const maxDrafts = 8;
const validId = id => typeof id === 'string' && /^[\w.-]{1,128}$/.test(id);

export function scope(doc = globalThis.document) {
  if (!doc?.querySelector('meta[name="orbit-remote"][content="on"]')) return;
  const value = doc.querySelector('meta[name="orbit-scope"]')?.content;
  if (/^[a-f0-9]{32}$/.test(value)) return value;
}

function plainText(text) {
  if (typeof text !== 'string' || text.length > 16384 || !text.trim()) return;
  // Exclude commands, common credential formats and credential-bearing links.
  if (/^\s*\/|^\s*(?:(?:dsh|qomposerchat|orbit-code|gh|npm|docker)\s+)?(?:auth\s+)?(?:login|sign[- ]?in)\b/im.test(text)) return;
  if (/password|passwd|secret|api[_ -]?key|authorization|bearer\s|private key|(?:access|refresh)[_-]?token|(?:token|cookie)["']?\s*[:=]|:\/\/[^\s/]*@/i.test(text)) return;
  if (/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ[\w-]+\.)|[a-z0-9_+-]{32,}/i.test(text)) return;
  return text;
}

function volatileInput(shell) {
  const draft = shell.draftSnapshot;
  return !!(shell.snapshot.draft || draft?.command || draft?.references.length || draft?.quotes?.length);
}

function load(page, login) {
  try {
    const value = JSON.parse(page.sessionStorage.getItem(key));
    if (value?.scope === login && Array.isArray(value.entries) && value.entries.length <= maxDrafts + 1) {
      const entries = new Map();
      for (const entry of value.entries) {
        if (!validId(entry?.sessionId) || !validId(entry.workspaceId)) continue;
        const {sessionId, workspaceId} = entry;
        entries.set(sessionId, {sessionId, workspaceId, text:plainText(entry.text)});
      }
      return {entries, active:entries.has(value.active) ? value.active : undefined};
    }
  } catch { /* Browser storage may be unavailable or corrupt. */ }
  return {entries:new Map()};
}

export function createResume(ctx, page = window) {
  const login = scope(page.document);
  if (!login) return;
  const {entries, active:initial} = load(page, login);
  const sessions = ctx.sessions.list, spaces = ctx.workspaces.list;
  let active = initial, pending, stopped = false;
  const watches = new Map();
  // Track presence only for excluded input. Background editors can still
  // contain unsent attachments, commands or rich content.
  const dirty = new Set();
  const access = (id, action) => ctx.remoteAccess.source('session', id, action);
  const ready = () => sessions.getSnapshot().phase === 'ready' && spaces.getSnapshot().phase === 'ready';

  function project(id) {
    const list = sessions.getSnapshot(), workspaces = spaces.getSnapshot();
    const row = list.byId[id];
    if (stopped || !validId(id) || row?.id !== id || !list.ids.includes(id) ||
        row.origin === 'side' || row.origin === 'subagent' || row.formatStatus === 'migration-required' ||
        workspaces.archivedSessionIds.includes(id) || !access(id, 'session/observeState').getSnapshot()) return;
    const owner = workspaces.items.find(item => item.sessionIds.includes(id));
    if (validId(owner?.workspaceId)) return owner.workspaceId;
  }

  function save() {
    try {
      if (!entries.size) page.sessionStorage.removeItem(key);
      else page.sessionStorage.setItem(key, JSON.stringify({scope:login, active, entries:[...entries.values()]}));
    } catch {
      // A failed replacement must not leave an older, possibly submitted draft.
      try { page.sessionStorage.removeItem(key); } catch {}
    }
  }

  function forget(id) {
    watches.get(id)?.();
    watches.delete(id);
    entries.delete(id);
    if (id === active) active = undefined;
  }

  function reconcile() {
    if (stopped || !ready()) return;
    let changed = false;
    // A create response can precede the workspace membership notification.
    if (pending) {
      const workspaceId = project(pending);
      if (workspaceId) {
        active = pending;
        pending = undefined;
        if (!entries.has(active)) entries.set(active, {sessionId:active, workspaceId});
        changed = true;
      }
    }
    for (const [id, entry] of entries) {
      if (entry.workspaceId !== project(id) || (!entry.text && id !== active)) {
        forget(id);
        changed = true;
        continue;
      }
      const prompt = access(id, 'session/prompt');
      if (entry.text && !prompt.getSnapshot()) {
        entry.text = undefined;
        changed = true;
      }
      if (!watches.has(id)) {
        // The upstream access sources share a Set of callback identities.
        const read = access(id, 'session/observeState').subscribe(() => reconcile());
        const write = prompt.subscribe(() => reconcile());
        watches.set(id, () => { read(); write(); });
      }
    }
    if (changed) save();
  }

  function signOut() {
    stopped = true;
    dirty.clear();
    for (const id of entries.keys()) forget(id);
    save();
  }

  ctx.effect(() => {
    const a = sessions.subscribe(reconcile), b = spaces.subscribe(reconcile);
    page.addEventListener('orbit:signout', signOut);
    reconcile();
    save(); // Drop malformed data or an earlier login's tab record.
    return () => {
      stopped = true;
      a(); b();
      for (const off of watches.values()) off();
      page.removeEventListener('orbit:signout', signOut);
    };
  }, 'QomposerChat tab recovery');

  return {
    hasInput:()=>dirty.size>0 || [...entries.values()].some(entry=>entry.text),
    // The native draft hold keeps an existing editor resident even when
    // its blank session leaves recent views. It has no event connection.
    keep:shell=>!stopped && volatileInput(shell),
    // Native watchNavigation waits for both lists and yields to a choice the
    // user already made. Supply only a validated id, never a navigation action.
    restore() {
      const {pathname, search, hash} = page.location;
      if (stopped || !ready() || pathname !== remoteRoot(page.document) || search || hash) return {};
      reconcile();
      return active ? {sessionId:active} : {};
    },
    select(id) {
      if (stopped) return;
      pending = id;
      active = undefined;
      reconcile();
      save();
    },
    bind(binding, shell) {
      const id = binding.sessionId;
      const entry = entries.get(id);
      if (entry?.text && ready() && entry.workspaceId === project(id) && access(id, 'session/prompt').getSnapshot()
          && !shell.snapshot.draft && !shell.snapshot.attachmentIds.length && shell.snapshot.phase === 'plain')
        shell.setDraft(entry.text);

      // Subscribe to the native submit plane too. A send can freeze the
      // editor without changing its document. Remove the draft immediately,
      // including across a disconnect before the host acknowledges receipt.
      function track() {
        const current = shell.snapshot;
        if (volatileInput(shell) || current.attachmentIds.length || current.phase !== 'plain') dirty.add(id);
        else dirty.delete(id);
      }
      track();
      let phase = shell.snapshot.phase;
      let revision = shell.snapshot.draftRev;
      binding.ctx.effect(() => shell.state.subscribe(() => {
        if (stopped) return;
        const input = shell.snapshot, draft = shell.draftSnapshot;
        track();
        // The native machine clears a committed draft before publishing
        // plain mode. A refused submit keeps the existing editable revision.
        if (phase === 'plain' && input.phase === 'plain' && input.draftRev === revision) return;
        phase = input.phase;
        revision = input.draftRev;
        const text = input.phase === 'plain' &&
          !draft.command && !draft.references.length && !draft.quotes?.length &&
          access(id, 'session/prompt').getSnapshot() ? plainText(draft.text) : undefined;
        const previous = entries.get(id);
        if (previous?.text === text) return;
        // Membership and permissions are also watched between keystrokes.
        const workspaceId = previous?.workspaceId ?? (ready() && project(id));
        if (!workspaceId) return;
        entries.delete(id);
        if (text || active === id) entries.set(id, {sessionId:id, workspaceId, text});
        else forget(id);
        if (entries.size > maxDrafts) {
          const drafts = [...entries.values()].filter(item => item.text);
          if (drafts.length > maxDrafts) forget(drafts.find(item => item.sessionId !== active).sessionId);
        }
        if (!previous) reconcile();
        save();
      }), 'QomposerChat plain draft');
    },
  };
}
