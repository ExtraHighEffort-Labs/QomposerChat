import { scope } from './resume-chat.js';

const key = 'orbit.branches.v1';
const limit = 128;
const validId = id => typeof id === 'string' && /^[\w.-]{1,128}$/.test(id) && !/^session-orbit-/i.test(id);

export function branchesEnabled(page) {
  return !('dshDesktop' in page) && !!page.document.head.querySelector('meta[name="orbit-compare"][content="on"]');
}

export function ordinaryChat(list, spaces, id) {
  const row = list.byId[id];
  return list.phase === 'ready' && spaces.phase === 'ready' && validId(id) && row?.id === id &&
    list.ids.includes(id) && !spaces.archivedSessionIds.includes(id) &&
    row.origin !== 'side' && row.origin !== 'subagent' && row.formatStatus !== 'migration-required';
}

// The outline has turn/start positions, which would cut off the answer. Use
// the same exact inclusive turn/end event as the native chat footer.
export function branchTurns(timeline, previews) {
  const choices = [];
  for (const item of previews) {
    const turn = timeline.turns.get(item.turn);
    const end = turn?.end;
    if (turn?.status !== 'closed' || end?.type !== 'turn/end' || end.data?.turn !== item.turn ||
        end.data.reason?.kind !== 'completed' || !Number.isSafeInteger(end.seq) || end.seq < 0 ||
        turn.data.get('turn-tail')?.branchUnavailable) continue;
    choices.push({turn:item.turn, seq:end.seq, prompt:item.prompt, response:item.response});
  }
  return choices;
}

// New native forks carry no source. Keep only child/parent IDs for this tab,
// scoped to the device login in remote mode. Names come from the live list.
function readLinks(page, login) {
  const links = new Map();
  if (!login) return links;
  try {
    const saved = JSON.parse(page.sessionStorage.getItem(key));
    if (saved?.login !== login || !Array.isArray(saved.links) || saved.links.length > limit) return links;
    for (const pair of saved.links) {
      if (Array.isArray(pair) && pair.length === 2 && validId(pair[0]) && validId(pair[1]) &&
          pair[0] !== pair[1]) links.set(pair[0], pair[1]);
    }
  } catch { /* Storage is optional. */ }
  return links;
}

export function branchTree(id, list, links, visible) {
  const children = new Map();
  for (const [child, parent] of links) {
    if (!visible(child) || !visible(parent)) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  let root = id;
  const seen = new Set();
  while (links.has(root) && visible(links.get(root))) {
    if (seen.has(root)) return {root:node(id), unavailable:true};
    seen.add(root);
    root = links.get(root);
  }
  function node(target) {
    const row = list.byId[target];
    return {id:target, title:row.title || row.displayTitle || 'Untitled chat', children:[]};
  }
  function build(target) {
    const item = node(target);
    item.children = (children.get(target) ?? []).map(build);
    return item;
  }
  return {root:build(root), parent:root === id ? undefined : links.get(id), unavailable:links.has(root)};
}

export function createBranches(ctx, navigation, page) {
  const login = page.document.querySelector('meta[name="orbit-remote"][content="on"]') ? scope(page.document) : 'local';
  const links = readLinks(page, login);
  const lifetime = new AbortController();
  const listeners = new Set();
  let state = {busy:false, stopped:false};
  function update(patch) {
    state = {...state, ...patch};
    for (const listener of listeners) listener();
  }
  function stop() {
    lifetime.abort();
    links.clear();
    update({stopped:true});
  }
  function signOut() {
    stop();
    try { page.sessionStorage.removeItem(key); } catch {}
  }
  page.addEventListener('orbit:signout', signOut);
  function remember(child, source) {
    links.set(child, source);
    if (links.size > limit) links.delete(links.keys().next().value);
    if (login) {
      try { page.sessionStorage.setItem(key, JSON.stringify({login, links:[...links]})); } catch {}
    }
  }
  const allowed = (id, action) => ctx.remoteAccess.source('session', id, action).getSnapshot();
  function visible(id) {
    return !state.stopped && branchesEnabled(page) &&
      ordinaryChat(ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot(), id) &&
      allowed(id, 'session/observeState');
  }
  function canFork(id) {
    if (!visible(id) || !allowed(id, 'session/fork') || !allowed(id, 'session/rename')) return false;
    const current = ctx.sessions.binding(id)?.session.getSnapshot();
    return current?.sessionId === id && !current.subagent && !current.blank && !current.removed && current.openState === 'open';
  }
  async function rename(child, title) {
    if (!allowed(child, 'session/rename')) return false;
    try {
      const result = await ctx.sessions.using(child, {source:'workspaceOperation',signal:lifetime.signal},
        reference => visible(child) && allowed(child,'session/rename') && reference.binding.session.rename(title));
      return result?.ok && visible(child);
    } catch { return false; }
  }
  async function fork(id, name, seq) {
    const title = name.trim();
    if (!title || title.length > 80 || /[\p{Cc}\p{Cf}]/u.test(title)) {
      return {error:'Use a visible name of up to 80 characters.'};
    }
    if (state.busy || !canFork(id) || (seq !== undefined && (!Number.isSafeInteger(seq) || seq < 0))) {
      return {error:'This chat is unavailable. Reopen it and try again.'};
    }
    const before = ctx.sessions.list.getSnapshot();
    update({busy:true});
    let child, ungrouped = false;
    try {
      // Use the native fork without an automatically numbered rename. A
      // workspace attachment failure can still publish a usable child.
      try {
        child = await ctx.sessions.fork({
          sessionId:id, allowMigration:false, ...(seq === undefined ? {} : {atSeq:seq}),
          onCreated:created => { child = created; },
        });
      } catch (error) {
        if (error?.rpcError?.code !== 'session/workspace-attach-failed' || !child) throw error;
        ungrouped = true;
      }
      if (!visible(child) || before.ids.includes(child)) return {error:'Check the session list before trying again.'};
      remember(child, id);
      const named = await rename(child, title);
      if (named && !ungrouped) return {child};
      const location = ungrouped ? 'Chat created under Ungrouped.' : 'Chat created.';
      return {child, error:named ? location : location+' Use its session menu to finish naming it.'};
    } catch (error) {
      return {error:error?.rpcError?.code === 'session/fork-unavailable'
        ? 'Choose a finished turn, or wait for the first reply.'
        : 'Could not confirm creation. Check the session list before trying again.'};
    } finally {
      update({busy:false});
    }
  }
  return {
    getSnapshot:() => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() {
      page.removeEventListener('orbit:signout', signOut);
      stop();
      listeners.clear();
    },
    tree:id => branchTree(id, ctx.sessions.list.getSnapshot(), links, visible),
    open(id) {
      if (!visible(id)) return false;
      navigation.openSession(id);
      return true;
    },
    fork,
  };
}
