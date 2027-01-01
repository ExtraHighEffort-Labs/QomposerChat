import { remoteRoot } from './remote-path.js';

// Section ids are saved in the browser, so never rename one. Native sections
// that are missing here still appear in the menu under their own title.
export const items = [
  ['environment', 'Workspace'],
  ['tests', 'Project tests'],
  ['orbit.git', 'Git and changes'],
  ['orbit.progress', 'Goal, plan and tasks'],
  ['subagents', 'Subagents'],
  ['orbit.related', 'Lineage and peers'],
  ['background-jobs', 'Background jobs'],
  ['orbit.context', 'Context, usage and cache'],
  ['orbit.model', 'Model and speed'],
  ['orbit.controls', 'Controls'],
];
export const preferenceKey = 'orbit.threadDetails.v1';
const validItem = id => /^[\w.:/@-]{1,96}$/.test(id) && !(id in {});

function savedChoices(text) {
  const hidden = {};
  try {
    const saved = JSON.parse(text)?.items;
    for (const [id, visible] of Object.entries(saved ?? {}).slice(0, 64))
      if (visible === false && validItem(id)) hidden[id] = false;
  } catch { /* A damaged choice shows everything. */ }
  return hidden;
}

// Only hidden items are stored, so a section added later starts visible.
export function createPreferences(page) {
  const listeners = new Set();
  let state = {};
  const load = () => { state = savedChoices(page.localStorage.getItem(preferenceKey)); };
  try { load(); } catch { /* Storage is optional. */ }
  function update(next) {
    state = next;
    try { page.localStorage.setItem(preferenceKey, JSON.stringify({items:state})); } catch { /* Keep this tab's choice. */ }
    for (const listener of listeners) listener();
  }
  page.addEventListener('storage', event => {
    if (event.key !== preferenceKey && event.key !== null) return;
    state = event.key === null ? {} : savedChoices(event.newValue);
    for (const listener of listeners) listener();
  });
  return {
    getSnapshot:() => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    set(id, visible) {
      if (!validItem(id)) return;
      const next = {...state};
      if (visible) delete next[id]; else next[id] = false;
      update(next);
    },
    reset() { update({}); },
  };
}

// The panel and its rows are bundled into two native modules. They share one
// store on the page, so a checkbox changes both at once.
const shared = Symbol.for('orbit.threadDetails');
export function preferences(page = window) {
  return page[shared] ??= createPreferences(page);
}

// The group panel has its own pin, so closing one surface never closes the
// other. Both share the section choices above.
export const groupPanelKey = 'orbit.groupDetails.v1';
export const dockWidth = 1080;
export function createGroupPanel(page) {
  const listeners = new Set();
  const read = text => {
    let saved;
    try { saved = JSON.parse(text); } catch { /* Use the defaults. */ }
    return {pinned:saved?.pinned !== false, closed:saved?.closed !== false};
  };
  let state = read(null);
  try { state = read(page.localStorage.getItem(groupPanelKey)); } catch { /* Storage is optional. */ }
  return {
    getSnapshot:() => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    set(change) {
      state = {...state, ...change};
      try { page.localStorage.setItem(groupPanelKey, JSON.stringify(state)); } catch { /* Keep this tab's choice. */ }
      for (const listener of listeners) listener();
    },
  };
}
const sharedGroup = Symbol.for('orbit.groupDetails');
export function groupPanel(page = window) {
  return page[sharedGroup] ??= createGroupPanel(page);
}

// A pinned panel docks only where there is room. It never covers the chat by
// itself: without room it waits until it is asked for.
export function groupMode({pinned, closed}, fits, floating) {
  return pinned && !closed && fits ? 'docked' : floating ? 'overlay' : 'hidden';
}

export function visibleSections(sections, choices) {
  return sections.filter(({id}) => id === 'environment'
    ? choices.environment !== false || choices.tests !== false : choices[id] !== false);
}

export function menuItems(sections, tests) {
  const live = new Map(sections.map(section => [section.id, section.label]));
  const known = items.filter(([id]) => id === 'tests' ? tests : live.has(id));
  const names = new Set(items.map(([id]) => id));
  return [...known, ...[...live].filter(([id]) => !names.has(id))];
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const flag = value => typeof value === 'boolean' ? value : null;
function text(value, limit) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return null;
  return value.trim().slice(0, limit) || null;
}

// Unknown, missing and malformed facts are null. The panel leaves them out.
export function parseDetails(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const peers = [], seen = new Set();
  for (const peer of Array.isArray(value.peers) ? value.peers.slice(0, 32) : []) {
    const id = peer?.sessionId, handle = text(peer?.handle, 80);
    if (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id) || !handle || seen.has(id)) continue;
    seen.add(id);
    peers.push({sessionId:id, handle:handle.replace(/^@/, '')});
  }
  return {
    branch:text(value.branch, 256), changed:count(value.changed), checkpoints:count(value.checkpoints),
    tests:text(value.tests, 120),
    testsState:['passed','failed','running'].includes(value.testsState) ? value.testsState : null,
    worktree:flag(value.worktree), review:flag(value.review), peers,
  };
}

export async function requestDetails(sessionId, workspaceId, signal) {
  const response = await fetch(remoteRoot()+'orbit/thread-details', {
    method:'POST', mode:'same-origin', credentials:'same-origin', redirect:'error',
    cache:'no-store', referrerPolicy:'origin', signal,
    headers:{'content-type':'application/json', 'x-orbit-details':'1'},
    body:JSON.stringify({action:'read', sessionId, workspaceId:workspaceId ?? null}),
  });
  if (!response.ok) throw Object.assign(Error('Details unavailable'), {status:response.status});
  return response.json();
}

// One read per session at a time, only while a panel shows it. Rows share it.
export function createDetails(request, {now=Date.now, wait=setTimeout, stop=clearTimeout, gap=5000, limit=15000} = {}) {
  const entries = new Map();
  let absent = false;
  function publish(entry, value) {
    entry.value = value;
    for (const listener of entry.listeners) listener();
  }
  async function load(id, entry) {
    stop(entry.timer);
    entry.timer = undefined;
    entry.again = false;
    entry.last = now();
    const active = entry.active = new AbortController();
    const timeout = wait(() => active.abort(), limit);
    let value = null;
    try {
      value = parseDetails(await request(id, entry.workspaceId, active.signal));
    } catch (error) {
      if (error?.status === 404) absent = true;
    }
    stop(timeout);
    if (entries.get(id) !== entry || entry.active !== active) return;
    entry.active = undefined;
    publish(entry, value);
    if (entry.again) refresh(id);
  }
  function refresh(id) {
    const entry = entries.get(id);
    if (!entry || absent) return;
    if (entry.active) { entry.again = true; return; }
    if (entry.timer !== undefined) return;
    const delay = entry.last + gap - now();
    if (delay <= 0) void load(id, entry);
    else entry.timer = wait(() => { entry.timer = undefined; void load(id, entry); }, delay);
  }
  return {
    refresh,
    getSnapshot:id => entries.get(id)?.value ?? null,
    watch(id, workspaceId, listener) {
      let entry = entries.get(id);
      const first = !entry;
      if (first) entries.set(id, entry = {value:null, listeners:new Set(), last:-Infinity});
      const moved = !first && entry.workspaceId !== workspaceId;
      entry.workspaceId = workspaceId;
      entry.listeners.add(listener);
      if (first || moved) refresh(id);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size || entries.get(id) !== entry) return;
        entries.delete(id);
        stop(entry.timer);
        entry.active?.abort();
      };
    },
  };
}

export function pathParts(path) {
  const trimmed = path.replace(/[\\/]+$/, '');
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (at < 0) return {name:trimmed || path, parent:''};
  const parent = trimmed.slice(0, at);
  return {name:trimmed.slice(at + 1) || path, parent:/^(?:[a-z]:)?$/i.test(parent) ? trimmed.slice(0, at + 1) : parent};
}

export function shortPath(path, home) {
  const inside = home && path.toLowerCase().startsWith(home.toLowerCase()) && /^[\\/]?$/.test(path.charAt(home.length));
  return inside ? '~'+path.slice(home.length) : path;
}

// One row for the project, its checkout and its folder. The folder name is
// repeated only when it says something the project title does not.
export function workspaceLabel({title, path, home, worktree}) {
  const {name, parent} = pathParts(path);
  const project = title === 'default-workspace' ? 'Default workspace' : title;
  const same = !project || project.toLowerCase() === name.toLowerCase();
  const place = worktree ? 'Worktree' : worktree === false ? 'Local checkout' : null;
  const shown = shortPath(same ? parent : path, home);
  return {title:project || name, detail:[place, shown].filter(Boolean).join(' · '), full:path};
}

export function tokens(value) {
  const scaled = n => n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
  if (value < 1000) return String(Math.round(value));
  if (value < 999_500) return scaled(value / 1000)+'K';
  return scaled(value / 1_000_000)+'M';
}

export function contextUse(pressure) {
  const used = pressure?.projectedTokens ?? pressure?.pressureTokens, size = pressure?.contextWindow;
  if (!Number.isFinite(used) || !(size > 0)) return null;
  return {percent:Math.min(100, Math.round(used / size * 100)), used, size};
}

export function tokenUse(usage) {
  if (!usage) return null;
  const {uncachedInputTokens:input=0, outputTokens:output=0, cacheReadTokens:cached=0, cacheWriteTokens:written=0} = usage;
  const prompt = input + cached + written;
  if (!prompt && !output) return null;
  const percent = Math.round(cached / prompt * 100);
  // A partial hit never reads as a full one.
  return {input, output, cached, written, hit:!prompt ? null : percent === 100 && cached < prompt ? '>99%' : percent+'%'};
}

export function modelUse(selection, stats) {
  const current = selection?.next ?? selection?.lastUsed;
  const id = text(current?.model, 96);
  const native = id && /^deepseek-(?:v([\d.]+)-)?(pro|flash)$/i.exec(id);
  const effort = text(current?.reasoningEffort, 32);
  const rate = stats?.decodeMs > 0 && stats.decodeTokens > 0 ? stats.decodeTokens / (stats.decodeMs / 1000) : null;
  if (!id && rate === null) return null;
  return {
    id, model:native ? (native[1] ? 'V'+native[1]+' ' : '')+(native[2].toLowerCase() === 'pro' ? 'Pro' : 'Flash') : id,
    effort:!id ? null : effort ? effort[0].toUpperCase()+effort.slice(1) : 'Default',
    speed:rate === null ? null : (rate >= 10 ? Math.round(rate) : Math.round(rate * 10) / 10)+' tok/s',
  };
}

const order = {in_progress:0, pending:1, completed:2};
export function progress({goal, plan, todos}) {
  const list = (Array.isArray(todos) ? todos : []).filter(todo => todo?.content && Object.hasOwn(order, todo.status));
  const target = goal?.goal;
  const planned = plan && (plan.pending ? (plan.active ? 'Leaving plan mode' : 'Entering plan mode') : plan.active ? 'Plan mode on' : null);
  if (!list.length && !target?.objective && !planned) return null;
  return {
    goal:target?.objective ? {text:target.objective, phase:target.phase, reason:target.blockedReason?.message ?? null} : null,
    plan:planned || null,
    todos:list.map((todo, index) => ({...todo, index})).sort((a, b) => order[a.status] - order[b.status] || a.index - b.index),
    done:list.filter(todo => todo.status === 'completed').length,
  };
}

export function relatedChats({sessionId, parentId, tree, peers, rows}) {
  const byId = new Map(rows.map(row => [row.id, row])), seen = new Set([sessionId]), found = [];
  function add(id, relation, fallback) {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const row = byId.get(id);
    const title = fallback ?? row?.title;
    if (title) found.push({id, relation, title, row:row?.canOpen ? row : null, state:row?.state ?? null,
      full:row && row.title !== title ? title+' · '+row.title : title});
  }
  add(parentId, 'Parent');
  function visit(node) {
    add(node.id, node.id === tree.parent ? 'Branched from' : 'Branch', node.title);
    for (const child of node.children) visit(child);
  }
  if (tree?.root) visit(tree.root);
  for (const peer of peers ?? []) add(peer.sessionId, 'Peer', '@'+peer.handle);
  return found;
}

const label = row => row.handle ? '@'+row.handle : row.title;

// Everyone at a desk, then their helpers. Each conversation counts once.
export function groupPeople(items) {
  const people = [], seen = new Set();
  const add = (row, parent) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    people.push({row, name:label(row), parent:parent && label(parent)});
  };
  for (const row of items) add(row);
  for (const row of items) for (const child of row.minions ?? []) add(child, row);
  return people;
}

// The list holds saved totals for every chat. An open chat can know more.
export function sessionFacts(list, id) {
  return {...list.byId?.[id]?.projectionValues, ...list.projectionsBySession?.[id]?.values};
}

const urgency = {approval:0, question:0, 'plan-review':0, running:1, failed:2};
export function groupMinions(people) {
  return people.filter(person => person.parent)
    .map((person, index) => ({...person, index, rank:urgency[person.row.state] ?? 3}))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
}

// Add up recorded totals only. Say how many chats have none.
export function groupUsage(people, facts) {
  const sum = {uncachedInputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0};
  let known = 0, fullest = null;
  for (const {row, name} of people) {
    const values = facts(row.id);
    if (tokenUse(values.tokenUsage)) {
      known++;
      for (const key in sum) sum[key] += count(values.tokenUsage[key]) ?? 0;
    }
    const context = contextUse(values.contextPressure);
    if (context && (!fullest || context.percent > fullest.percent)) fullest = {...context, name};
  }
  const total = tokenUse(sum);
  return total || fullest ? {total, fullest, known, chats:people.length} : null;
}

// Open work only. Finished goals and lists leave the panel.
export function groupTasks(people, facts) {
  const found = [];
  for (const {row, name, parent} of people) {
    const {goal, plan, todos} = facts(row.id), view = progress({goal, plan, todos});
    if (!view) continue;
    const next = view.todos.find(todo => todo.status !== 'completed');
    const target = view.goal?.phase === 'complete' ? null : view.goal;
    if (!target && !next && !view.plan) continue;
    found.push({row, name, parent, phase:target?.phase ?? null, title:target?.text ?? next?.content ?? view.plan,
      step:target && next ? next.content : null, done:view.done, total:view.todos.length});
  }
  return found;
}

const live = job => job.status === 'running' || job.status === 'stopping';
// Each roster also lists jobs without an owner. Those can belong to another
// project, so only the jobs of these chats are shown.
export function groupJobs(rows, people, settled = 3) {
  const names = new Map(people.map(person => [person.row.id, person])), seen = new Set(), jobs = [];
  for (const list of Object.values(rows ?? {})) for (const job of list) {
    const person = names.get(job.owner);
    if (!person || seen.has(job.id)) continue;
    seen.add(job.id);
    const failed = job.status === 'failed' || (job.status === 'completed' && !!job.exitCode);
    jobs.push({id:job.id, owner:job.owner, person, live:live(job), stopping:job.status === 'stopping', failed,
      title:job.description || job.label, command:job.label, note:job.progress ?? null,
      startedAt:job.startedAt, endedAt:job.finishedAt ?? job.startedAt,
      result:live(job) ? null : job.status === 'killed' ? 'Stopped' : failed ? 'Failed' : 'Done'});
  }
  const running = jobs.filter(job => job.live).sort((a, b) => a.startedAt - b.startedAt);
  return [...running, ...jobs.filter(job => !job.live).sort((a, b) => b.endedAt - a.endedAt).slice(0, settled)];
}

export function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24)+'d '+hours % 24+'h';
  if (hours) return hours+'h '+minutes % 60+'m';
  return minutes ? minutes+'m '+seconds % 60+'s' : seconds+'s';
}

// One row per model and effort, with how many agents use it.
export function groupModels(people, facts) {
  const found = new Map();
  for (const {row, name, parent} of people) {
    const model = parent ? null : modelUse(facts(row.id).modelSelection);
    if (!model?.id) continue;
    const key = JSON.stringify([model.id, model.effort]);
    if (!found.has(key)) found.set(key, {...model, key, names:[]});
    found.get(key).names.push(name);
  }
  return [...found.values()].sort((a, b) => b.names.length - a.names.length);
}

// Branches recorded in this tab, each listed once under its parent.
export function groupLineage(people, tree) {
  const byId = new Map(people.map(person => [person.row.id, person])), seen = new Set(), found = [];
  function visit(node, parent) {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    const person = byId.get(node.id);
    if (parent) found.push({id:node.id, row:person?.row ?? null, title:person?.name ?? node.title, from:parent});
    for (const child of node.children) visit(child, person?.name ?? node.title);
  }
  for (const {row, parent} of people) {
    const view = parent ? null : tree(row.id);
    if (view?.root) visit(view.root, null);
  }
  return found;
}

// The native opener owns the catalog, the saved choice and the launch route.
const editors = {cursor:'Cursor', vscode:'VS Code', vscodeinsiders:'VS Code Insiders', windsurf:'Windsurf', zed:'Zed',
  sublimetext:'Sublime Text', xcode:'Xcode', androidstudio:'Android Studio', intellij:'IntelliJ IDEA', pycharm:'PyCharm',
  webstorm:'WebStorm', phpstorm:'PhpStorm', goland:'GoLand', rider:'Rider', rustrover:'RustRover'};
export function pickEditor(apps, choice) {
  const found = (Array.isArray(apps) ? apps : []).filter(id => typeof id === 'string' && Object.hasOwn(editors, id));
  const id = found.includes(choice) ? choice : found[0];
  return id ? {id, name:editors[id]} : null;
}
