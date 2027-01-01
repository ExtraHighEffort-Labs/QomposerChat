// These two functions run inside the pinned Session Controller factory. Keep
// its projection store, sequence rules, notifications and full rebuild intact.
function orbitUpdateList(manager) {
  const { listSnapshotCache: before, summaries, projectionStores } = manager;
  const last = manager.orbitList;
  const next = manager.orbitList = { summaries, size: projectionStores.size };
  // Every list mutation and successful list pull replaces summaries. A store
  // can also be added without an event when a Session is first retained.
  if (!before || manager.disposed || summaries !== last.summaries || next.size !== last.size ||
      before.phase !== manager.listPhase || before.state !== manager.listState ||
      before.error !== manager.listError || !before.items.with) return;

  // Read the actual frozen values, including history writes whose subscribeAny
  // microtask hasn't run yet. Never infer changes from the last wire frame.
  let changed;
  for (const [id, store] of projectionStores) {
    const prior = before.projectionsBySession[id];
    const load = manager.projectionLoads.get(id);
    if (!prior || prior.state !== (load?.state ?? 'idle') || prior.error !== (load?.error ?? null)) return;
    const values = store.values();
    if (prior.values === values) continue;
    if (changed || prior.values.title !== values.title ||
        prior.values.sessionListMetadata !== values.sessionListMetadata ||
        prior.values.subagentCatalog !== values.subagentCatalog) return;
    changed = { id, values };
  }
  if (!changed) return;
  const { id, values } = changed;
  const index = before.items.findIndex(entry => entry.sessionId === id);
  if (index < 0) return;
  const entry = { ...before.items[index], projectionValues: values };
  const items = before.items.with(index, entry);
  const projectionsBySession = {
    ...before.projectionsBySession, [id]: { ...before.projectionsBySession[id], values },
  };
  manager.entryCache.set(id, entry);
  manager.itemsCache = items;
  // A synchronous read can get ahead of the service's subscription. Match
  // only the exact previous publication, without retaining old snapshots.
  next.change = new WeakMap([[before.projectionsBySession, id]]);
  return { ...before, items, projectionsBySession };
}

function orbitPublishList(service) {
  const { manager, list, scopes } = service;
  const { projectionsBySession } = manager.getListSnapshot();
  const state = list.getSnapshot();
  const id = manager.orbitList.change?.get(state.projectionsBySession);
  if (id === undefined) return false;
  // Catalog-only and retained fallback rows also depend on live scope state.
  for (const key of scopes.keys()) if (!manager.entryCache.has(key)) return false;
  for (const [key, record] of scopes) record.session.handleDirectory(state.byId[key].cwd);
  const row = { ...state.byId[id], projectionValues: projectionsBySession[id].values };
  list.set({ ...state, byId: { ...state.byId, [id]: row }, projectionsBySession });
  return true;
}

export function patchSessionList(source) {
  function edit(anchor, replacement) {
    const index = source.indexOf(anchor);
    if (index < 0 || source.indexOf(anchor, index + anchor.length) !== -1)
      throw Error('Unexpected session list bundle around ' + anchor);
    source = source.slice(0, index) + replacement + source.slice(index + anchor.length);
  }
  const helpers = [orbitUpdateList, orbitPublishList].join('\n').replaceAll('\r\n', '\n');
  edit('var SessionManager=class', helpers + '\nvar SessionManager=class');
  edit('buildListSnapshot(){const items=flattenLineage(',
    'buildListSnapshot(){const updated=orbitUpdateList(this);if(updated)return updated;const items=flattenLineage(');
  edit('this.manager.subscribe(()=>{this.projectList()})',
    'this.manager.subscribe(()=>{if(!orbitPublishList(this))this.projectList()})');
  return source;
}
