const limit = 60;

export function quickSwitchCommands({rows, spaces, ready, canCreate, query, api}) {
  // Same title + hint search as sessions.matches, but tokenize once per query.
  const tokens = query.toLowerCase().trim().split(/\s+/);
  let lastHint, hintText;
  function matches(title, hint) {
    if (!tokens[0]) return true;
    // A token cannot cross the space between fields. Adjacent children often
    // share a project, so reuse its lowercase name within this search.
    const text = String(title).toLowerCase();
    if (hint!==lastHint) {
      lastHint = hint;
      hintText = String(hint).toLowerCase();
    }
    for (const token of tokens) if (!text.includes(token) && !hintText.includes(token)) return false;
    return true;
  }

  const commands = [
    {icon:'agents',title:'Agents',hint:'Monitor sessions',run:api.board},
    ...(ready && canCreate ? [{icon:'plus',title:'New session',hint:'Current workspace',run:api.create}] : []),
  ].filter(item=>matches(item.title,item.hint));
  // Archive flags arrive in the first workspace snapshot. Until then, keep
  // only the global actions allowed by the session list and permissions.
  if (!ready || spaces.phase==='pending') return commands;

  // Read-only projects need an openable root. Resume the same scan for each
  // matching folder, remembering every project encountered along the way.
  const available = new Set();
  let next = 0;
  function hasRoot(project) {
    if (available.has(project)) return true;
    while (next<rows.length) {
      const row = rows[next++];
      if (!row.canOpen || row.parent) continue;
      available.add(row.project);
      if (row.project===project) return true;
    }
    return false;
  }
  for (const project of spaces.items) {
    if (!matches(project.title,'Project') || (!canCreate && !hasRoot(project))) continue;
    commands.push({icon:'folder',title:project.title,hint:'Project',run:()=>{
      const recent = rows.find(r=>r.project?.workspaceId===project.workspaceId && !r.parent && r.canOpen);
      if (recent) api.open(recent);
      else if (canCreate) api.createIn(project.workspaceId);
    }});
    if (commands.length===limit) return commands;
  }

  // Keep index order within both groups. A late pin can displace an ordinary
  // result, so hold only the unpinned rows that could still fit.
  const unpinned = [];
  const noPins = spaces.pinnedSessionIds?.length===0;
  function addSession(row) {
    commands.push({icon:row.pinned?'pin':row.parent?'branch':'chat',title:row.title,
      hint:row.project?.title ?? 'Session',run:()=>api.open(row),row});
  }
  for (const row of rows) {
    if (!row.canOpen || (!row.pinned && commands.length+unpinned.length>=limit)) continue;
    if (!matches(row.title,row.project?.title ?? 'Session')) continue;
    if (row.pinned || noPins) {
      addSession(row);
      if (commands.length===limit) return commands;
    } else unpinned.push(row);
  }
  for (const row of unpinned) {
    addSession(row);
    if (commands.length===limit) break;
  }
  return commands;
}
