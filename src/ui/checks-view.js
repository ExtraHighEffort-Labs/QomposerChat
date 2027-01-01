const presetIds = ['off','node-test','npm-test','pytest','package-json'];
const text = value => typeof value==='string' && !!value.trim() &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(value);
const timeout = ms => Number.isInteger(ms) && ms>=1 && ms<=120000;

// Match the launcher's slash-separated glob language. These are triggers,
// never arguments to the command or a way to choose its working directory.
export function patternError(include) {
  if (!Array.isArray(include) || !include.length || include.length>16)
    return 'Enter 1–16 file patterns, one per line.';
  if (new Set(include).size!==include.length) return 'Remove duplicate patterns.';
  for (const glob of include) {
    if (!text(glob) || glob.trim()!==glob || glob.length>256)
      return 'Use 1–256 characters per pattern, without surrounding spaces or hidden characters.';
    if (/[\\:?[\]{}]/.test(glob) || glob.split('/').some(part=>
      !part || part==='.' || part==='..' || (part!=='**' && part.includes('**'))))
      return 'Use relative paths with / and * only. Use ** as a whole path segment.';
  }
  return '';
}

function settings(data) {
  const {preset,include,timeoutMs,revision,locked,presets} = data;
  if (!presetIds.includes(preset) || patternError(include) || !timeout(timeoutMs) ||
      !text(revision) || typeof locked!=='boolean' || !Array.isArray(presets) ||
      presets.length!==presetIds.length) throw Error();
  const options = presetIds.map(id=>{
    const item = presets.find(option=>option.id===id);
    if (!text(item?.label) || !(id==='off' ? item.command==='' : text(item.command))) throw Error();
    return {id,label:item.label,command:item.command};
  });
  return {preset,include,timeoutMs,revision,locked,presets:options};
}

function projects(rows,{sources}) {
  if (!Array.isArray(sources)) throw Error();
  const roots = new Map();
  for (const {sessionId,root} of sources) {
    if (!text(sessionId) || !text(root) || roots.has(sessionId)) throw Error();
    roots.set(sessionId,root);
  }
  const labels = new Map(), choices = [];
  for (const row of rows) {
    if (!row.canOpen || row.parent || !roots.has(row.id)) continue;
    const root = roots.get(row.id);
    const label = [row.project?.title,row.title,root].filter(Boolean).join(' · ');
    labels.set(label,(labels.get(label)??0)+1);
    choices.push({sessionId:row.id,root,workspaceId:row.project?.workspaceId,label});
  }
  for (const item of choices) if (labels.get(item.label)>1) item.label += ' · '+item.sessionId;
  return choices;
}

export function currentProjects(sources,rows) {
  if (!sources?.length) return sources;
  const available = new Map(rows.filter(row=>row.canOpen && !row.parent).map(row=>[row.id,row]));
  return sources.filter(item=>available.has(item.sessionId) &&
    available.get(item.sessionId).project?.workspaceId===item.workspaceId);
}

function failure(action,code) {
  if (code==='conflict') return 'Settings changed. Refresh and review the latest version before saving.';
  if (code==='locked') return 'Launcher rules now control project tests. Refresh to check the current settings.';
  if (code==='forbidden') return 'Access unavailable. Check your session and permissions.';
  return action==='save' ? 'Couldn’t confirm the save. Refresh to check the current settings.' :
    'Couldn’t load project tests. Refresh to try again.';
}

// Only the latest request in this dialog may publish a view. Replace the
// whole selection on failure, even if the server might have saved a change.
export function checksView(send,render) {
  let active, view = {};
  function show(next) {
    view = next;
    render(next);
  }
  function cancel() {
    active?.abort();
    active = null;
  }
  function clear(error) {
    cancel();
    show(error ? {error} : {});
  }
  async function load(body,rows) {
    if (view.pending==='save') return;
    cancel();
    const controller = new AbortController();
    active = controller;
    const {action,sessionId} = body;
    const selection = sessionId ? {sources:view.sources,sessionId} : {};
    show({...selection,pending:action});
    try {
      const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
      const data = await send(body,signal);
      if (active!==controller) return;
      signal.throwIfAborted();
      if (action==='projects') show({sources:projects(rows,data)});
      else {
        const result = settings(data);
        const saved = action==='save';
        if (saved && (result.locked || result.preset!==body.preset || result.timeoutMs!==body.timeoutMs ||
            result.include.length!==body.include.length || result.include.some((glob,i)=>glob!==body.include[i]))) throw Error();
        show({...selection,settings:result,saved});
      }
    } catch (error) {
      if (active===controller) show({error:failure(action,error?.code)});
    } finally {
      if (active===controller) active = null;
    }
  }
  return {
    clear,cancel,
    refresh:rows=>load({action:'projects'},rows),
    select(sessionId) {
      if (view.sources?.some(item=>item.sessionId===sessionId)) return load({action:'settings',sessionId});
    },
    save(sessionId,{preset,include,timeoutMs,confirmed}) {
      const current = view.settings;
      if (!current || current.locked || sessionId!==view.sessionId || !presetIds.includes(preset) ||
          confirmed!==true || patternError(include) || !timeout(timeoutMs)) return;
      return load({action:'save',sessionId,revision:current.revision,preset,include,timeoutMs});
    },
  };
}
