import { ProjectChecks } from './project-checks.jsx';
import { remoteRoot } from './remote-path.js';
import { ReviewPanel } from './review-panel.jsx';
import { sessionIndex, states } from './sessions.js';
import { contextUse, createDetails, modelUse, pathParts, pickEditor, preferences, progress,
  relatedChats, requestDetails, shortPath, tokens, tokenUse, workspaceLabel } from './thread-details.js';

const paths = {
  folder:'M3 7V5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
  branch:'M6 8v8M6 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 13a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 0c0 6-12 2-12 8',
  open:'M14 4h6v6m0-6-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  edit:'m4 20 1-4L16 5l3 3L8 19l-4 1Z',
  files:'M7 3h8l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm2 9h6m-6 4h6',
  test:'M9 3h6m-5 0v6L4 19a1.4 1.4 0 0 0 1.2 2h13.6a1.4 1.4 0 0 0 1.2-2L14 9V3M8 14h8',
  goal:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-5 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  plan:'M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1',
  job:'M4 5h16v14H4zM7 10l3 2.5L7 15m6 0h4', model:'M7 7h10v10H7zM10 3v4m4-4v4m-4 10v4m4-4v4M3 10h4m-4 4h4m10-4h4m-4 4h4',
  parent:'M12 20V5m-6 6 6-6 6 6', peer:'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm9 0a2.5 2.5 0 1 0 0-5M2 19c0-7 12-7 12 0m3-5c3 0 5 2 5 5',
};
export function Icon({name}) {
  return <span data-row-part="icon" aria-hidden="true">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
  </span>;
}

export function useStore(store) {
  return React.useSyncExternalStore(React.useCallback(listener => store.subscribe(listener), [store]), () => store.getSnapshot());
}
function useShown(id) { return useStore(preferences())[id] !== false; }
function useProject(hooks) {
  return hooks.useWorkspaces(spaces => spaces.items.find(item => item.sessionIds.includes(hooks.sessionId)));
}

function useDetails(details, hooks) {
  const {sessionId} = hooks;
  const workspaceId = useProject(hooks)?.workspaceId;
  const steps = hooks.useProjection('sessionStats')?.steps ?? 0;
  const running = hooks.useSession(session => session.running);
  const value = React.useSyncExternalStore(
    React.useCallback(listener => details.watch(sessionId, workspaceId, listener), [details, sessionId, workspaceId]),
    () => details.getSnapshot(sessionId));
  const seen = React.useRef();
  React.useEffect(() => {
    const mark = steps+':'+running;
    if (seen.current !== undefined && seen.current !== mark) details.refresh(sessionId);
    seen.current = mark;
  }, [details, sessionId, steps, running]);
  React.useEffect(() => {
    const focus = () => details.refresh(sessionId);
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [details, sessionId]);
  return value;
}

function useRows(ctx) {
  const list = useStore(ctx.sessions.list), spaces = useStore(ctx.workspaces.list), statuses = useStore(ctx.uiSession.sessionStatus);
  return React.useMemo(() => sessionIndex(list, spaces, statuses,
    new Set(list.ids.filter(id=>list.byId[id]?.blank && list.byId[id].title))), [list, spaces, statuses]);
}

// One read of the native catalog per page. An unavailable host shows no button.
let catalog;
function useEditor() {
  const [apps, setApps] = React.useState(null);
  React.useEffect(() => {
    let current = true;
    catalog ??= fetch(remoteRoot()+'open-in-app/apps', {headers:{accept:'application/json'}})
      .then(response => response.ok ? response.json() : null).then(value => value?.apps ?? [], () => { catalog = undefined; return []; });
    catalog.then(value => { if (current) setApps(value); });
    return () => { current = false; };
  }, []);
  let choice;
  try { choice = JSON.parse(window.localStorage.getItem('dsh.open-in-app.choice')); } catch { /* Use the first editor. */ }
  return pickEditor(apps, choice);
}

export function OpenEditor({ctx, path}) {
  const editor = useEditor(), [busy, setBusy] = React.useState(false);
  if (!editor) return null;
  async function open() {
    setBusy(true);
    try {
      const response = await fetch(remoteRoot()+'open-in-app/open', {method:'POST',
        headers:{'content-type':'application/json'}, body:JSON.stringify({app:editor.id, path})});
      if (!response.ok) throw Error('Open failed');
    } catch {
      ctx.get('contextMenus')?.notify('Couldn’t open '+editor.name+'.');
    } finally { setBusy(false); }
  }
  const label = 'Open in '+editor.name;
  return <button type="button" aria-label={label} title={label} disabled={busy} onClick={open}><Icon name="open"/></button>;
}

function EditProject({ctx, hooks, workspaceId}) {
  const allowed = hooks.useWorkspaceAccess(workspaceId, 'workspace/rename');
  const navigation = ctx.get('uiWorkspace');
  return allowed && navigation?.editProject ? <button type="button" aria-label="Edit workspace" title="Edit workspace"
    onClick={() => navigation.editProject(workspaceId)}><Icon name="edit"/></button> : null;
}

export const noStore = {getSnapshot:() => undefined, subscribe:() => () => {}};
function Folder({hooks, path, home, unavailable}) {
  const target = {kind:'directory', value:{sessionId:hooks.sessionId, path}};
  const {name, parent} = pathParts(path);
  return <div {...hooks.useContextMenu().getTriggerProps(target)} data-session-panel-row="" className="td-folder" title={path}>
    <span data-row-part="body"><Icon name="folder"/>
      <span data-row-part="content">{name} <small>{unavailable ? 'Unavailable' : shortPath(parent, home)}</small></span>
    </span>
    <span data-row-part="menu">{hooks.renderFactorySlot('contextMenu.button', {target, label:'Folder actions: '+name})}</span>
  </div>;
}

function Workspace({ctx, details, hooks}) {
  const {sessionId} = hooks;
  const [open, setOpen] = React.useState(null);
  const shown = useShown('environment'), facts = useDetails(details, hooks), project = useProject(hooks);
  const created = hooks.useSessions(list => list.byId[sessionId]?.cwd);
  const record = hooks.useSessions(list => list.byId[sessionId]?.projectionValues?.sessionWorktree);
  const directory = hooks.useProjection('workingDirectory'), remote = hooks.useProjection('workingDirectoryHost');
  const environments = useStore(ctx.workspaces.environments ?? noStore), missing = useStore(ctx.workspaces.unavailableDirectories ?? noStore);
  const check = hooks.useRemoteAccess('workspace/checkResources');
  const path = directory ?? created ?? project?.path;
  const environment = environments?.find(item => item.environmentId === project?.defaultEnvironmentId);
  const others = React.useMemo(() => (environment?.resources ?? [])
    .filter(item => item.path && item.path !== path && item.path !== created), [environment, path, created]);
  React.useEffect(() => {
    if (!shown || !check || !path || remote || !ctx.workspaces.checkResources) return;
    const run = () => { void ctx.workspaces.checkResources([{kind:'dir', path}, ...others]); };
    run();
    window.addEventListener('focus', run);
    return () => window.removeEventListener('focus', run);
  }, [ctx, shown, check, path, remote, others]);
  const {getTriggerProps} = hooks.useContextMenu();
  if (!shown || !path) return null;
  const home = ctx.get('remote')?.$host?.home, gone = missing?.has(path), lost = others.some(item => missing?.has(item.path));
  const worktree = record && record.path === path ? true : facts?.worktree;
  const label = workspaceLabel({title:project?.title, path, home, worktree});
  const target = {kind:'directory', value:{sessionId, path}};
  const expanded = open ?? lost;
  return <>
    <div {...getTriggerProps(target)} data-session-panel-row="" className="td-workspace" title={label.full}>
      <span data-row-part="body"><Icon name={worktree ? 'branch' : 'folder'}/>
        <span data-row-part="lines"><span data-row-part="content">{label.title}</span>
          <span data-row-part="detail" data-warn={!!gone}>{gone ? 'Folder unavailable · ' : ''}{label.detail}</span></span>
      </span>
      <span className="td-actions">
        {others.length > 0 && <button type="button" className="td-more" data-warn={lost} aria-expanded={expanded}
          aria-label={others.length+' more '+(others.length === 1 ? 'folder' : 'folders')+(lost ? ', some unavailable' : '')}
          onClick={() => setOpen(!expanded)}>+{others.length}</button>}
        {!remote && !gone && <OpenEditor ctx={ctx} path={path}/>}
        {project && <EditProject ctx={ctx} hooks={hooks} workspaceId={project.workspaceId}/>}
        {hooks.renderFactorySlot('contextMenu.button', {target, label:'Folder actions'})}
      </span>
    </div>
    {expanded && others.map(item => <Folder key={item.path} hooks={hooks} path={item.path} home={home} unavailable={missing?.has(item.path)}/>)}
  </>;
}

function Tests({ctx, api, details, hooks}) {
  const shown = useShown('tests'), facts = useDetails(details, hooks), rows = useRows(ctx);
  const own = React.useMemo(() => rows.filter(row => row.id === hooks.sessionId), [rows, hooks.sessionId]);
  if (!shown || (!api.checks && !facts?.tests)) return null;
  return <div data-session-panel-row="" className="td-launch td-tests" title={facts?.tests ?? undefined}>
    {api.checks ? <ProjectChecks rows={own}/> : <span data-row-part="body"><Icon name="test"/><span data-row-part="content">Project tests</span></span>}
    {facts?.tests && <span className="td-value" data-test-outcome={facts.testsState ?? undefined}>{facts.tests}</span>}
  </div>;
}

export const plural = (value, name) => value+' '+name+(value === 1 ? '' : 's');
function Git({ctx, api, details, hooks}) {
  const facts = useDetails(details, hooks), rows = useRows(ctx);
  const own = React.useMemo(() => rows.filter(row => row.id === hooks.sessionId), [rows, hooks.sessionId]);
  const review = api.review && own.length > 0 && facts?.review !== false;
  const summary = [facts?.changed == null ? null : facts.changed ? plural(facts.changed, 'file') : 'No changes',
    facts?.checkpoints ? plural(facts.checkpoints, 'checkpoint') : null].filter(Boolean).join(' · ');
  if (!facts?.branch && !review && !summary) return null;
  return <div className="td-section">
    {facts?.branch && <div data-session-panel-row="" title={'Branch: '+facts.branch}>
      <span data-row-part="body"><Icon name="branch"/><span data-row-part="content"><bdi>{facts.branch}</bdi></span></span>
    </div>}
    {(review || summary) && <div data-session-panel-row="" className="td-launch td-review" title={summary || undefined}>
      {review ? <ReviewPanel rows={own} sessionId={hooks.sessionId}/> :
        <span data-row-part="body"><Icon name="files"/><span data-row-part="content">Changes</span></span>}
      {summary && <span className="td-value">{summary}</span>}
    </div>}
  </div>;
}

export const phases = {active:'Active', paused:'Paused', blocked:'Blocked', complete:'Complete'};
const todoStates = {in_progress:'In progress', pending:'Pending', completed:'Done'};
function Progress({hooks}) {
  const [all, setAll] = React.useState(false);
  const view = progress({goal:hooks.useProjection('goal'), plan:hooks.useProjection('plan'), todos:hooks.useProjection('todos')});
  if (!view) return null;
  // Hiding a single row would only swap it for the button.
  const fold = view.todos.length > 6, shown = fold && !all ? view.todos.slice(0, 5) : view.todos;
  return <div className="td-section">
    {view.goal && <div data-session-panel-row="" title={view.goal.text}>
      <span data-row-part="body"><Icon name="goal"/><span data-row-part="lines">
        <span data-row-part="content">{view.goal.text}</span>
        <span data-row-part="detail">Goal · {phases[view.goal.phase] ?? 'Unknown'}{view.goal.reason ? ' · '+view.goal.reason : ''}</span>
      </span></span>
    </div>}
    {view.plan && <div data-session-panel-row=""><span data-row-part="body"><Icon name="plan"/><span data-row-part="content">{view.plan}</span></span></div>}
    {view.todos.length > 0 && <>
      <div className="td-meter-label"><span>Tasks</span><span>{view.done} of {view.todos.length} done</span></div>
      <ul className="td-todos">{shown.map(todo => <li key={todo.index} data-status={todo.status} title={todo.content}>
        <i role="img" aria-label={todoStates[todo.status]}/><span>{todo.content}</span></li>)}</ul>
      {fold && <button type="button" className="td-fold" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? 'Show fewer' : 'Show '+(view.todos.length - 5)+' more'}</button>}
    </>}
  </div>;
}

function Related({ctx, api, details, hooks}) {
  const {sessionId} = hooks, facts = useDetails(details, hooks), rows = useRows(ctx);
  const parentId = hooks.useSession(session => session.subagent?.address.parentSessionId);
  useStore(api.branches ?? noStore);
  const listed = hooks.useSessions(list => !!list.byId[sessionId]);
  const tree = api.branches && listed ? api.branches.tree(sessionId) : null;
  const chats = relatedChats({sessionId, parentId, tree, peers:facts?.peers, rows});
  if (!chats.length) return null;
  return <ul className="td-section td-related">{chats.map(chat => {
    const body = <><Icon name={chat.relation === 'Parent' ? 'parent' : chat.relation === 'Peer' ? 'peer' : 'branch'}/>
      <span data-row-part="content"><bdi>{chat.title}</bdi></span></>;
    const active = chat.state && !['idle','unknown','complete'].includes(chat.state);
    return <li key={chat.id} data-session-panel-row="" title={chat.full}>
      {chat.row ? <button type="button" data-row-part="body" onClick={() => api.open(chat.row)}>{body}</button> : <span data-row-part="body">{body}</span>}
      <span className="td-value" data-state={active ? chat.state : undefined}>{chat.relation}{active ? ' · '+states[chat.state] : ''}</span>
    </li>;
  })}</ul>;
}

function Context({hooks}) {
  const context = contextUse(hooks.useProjection('contextPressure')), usage = tokenUse(hooks.useProjection('tokenUsage'));
  if (!context && !usage) return null;
  const numbers = usage && [['Input', usage.input], ['Output', usage.output], ['Cached', usage.cached],
    ...(usage.written ? [['Cache write', usage.written]] : [])];
  return <div className="td-section td-context">
    {context && <>
      <div className="td-meter-label"><strong>{context.percent}% used</strong><span>~{tokens(context.used)} of {tokens(context.size)}</span></div>
      <div className="td-meter" role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={context.percent}
        data-level={context.percent >= 90 ? 'high' : context.percent >= 75 ? 'warm' : undefined}><i style={{width:context.percent+'%'}}/></div>
    </>}
    {usage && <dl>{numbers.map(([name, value]) => <div key={name} title={name+': '+value.toLocaleString()+' tokens in this thread'}><dt>{name}</dt><dd>{tokens(value)}</dd></div>)}
      {usage.hit && <div title="Share of prompt tokens read from cache in this thread"><dt>Cache hit</dt><dd>{usage.hit}</dd></div>}</dl>}
  </div>;
}

function Model({hooks}) {
  const model = modelUse(hooks.useProjection('modelSelection'), hooks.useProjection('sessionStats'));
  if (!model) return null;
  return <div className="td-section td-context"><dl>
    {model.id && <div title={model.id}><dt>Model</dt><dd>{model.model}</dd></div>}
    {model.effort && <div title={model.effort === 'Default' ? 'The provider’s default effort' : undefined}><dt>Effort</dt><dd>{model.effort}</dd></div>}
    {model.speed && <div title="Average output speed in this thread"><dt>Speed</dt><dd>{model.speed}</dd></div>}
  </dl></div>;
}

// The native card stops at 200 characters. Show the whole command.
function JobCommand({jobs, hooks}) {
  const command = useStore(jobs.state).rows[hooks.sessionId]?.find(job => String(job.id) === hooks.itemId)?.label;
  return command ? <code className="td-command">{command}</code> : null;
}

export function registerThreadDetails(ctx, api) {
  const details = createDetails(requestDetails);
  // Shadow the two native rows. The first already names the same project.
  const row = 'conversation.session.panel.environment.row';
  ctx.slots.inject(row, function* () {
    yield ctx.slots.register({name:row, id:'environment', order:-10, priority:-1}, () => null);
    yield ctx.slots.register({name:row, id:'project', order:0, priority:-1}, hooks => <Workspace ctx={ctx} details={details} hooks={hooks}/>);
    yield ctx.slots.register({name:row, id:'orbit.tests', order:40}, hooks => <Tests ctx={ctx} api={api} details={details} hooks={hooks}/>);
  });
  const section = 'conversation.session.panel.section';
  ctx.slots.inject(section, function* () {
    for (const [id, order, label, View] of [
      ['orbit.git', 50, 'Git & changes', Git], ['orbit.progress', 60, 'Tasks', Progress], ['orbit.related', 210, 'Lineage', Related],
      ['orbit.context', 500, 'Context & usage', Context], ['orbit.model', 510, 'Model', Model],
    ]) yield ctx.slots.register({name:section, id, order, label:() => label},
      hooks => <View ctx={ctx} api={api} details={details} hooks={hooks}/>);
  });
  const card = 'conversation.session.panel.activity.item.details';
  ctx.inject(['jobs'], scope => scope.slots.inject(card, () => scope.slots.register({name:card, key:'background-jobs', priority:-1},
    hooks => <JobCommand jobs={scope.jobs} hooks={hooks}/>)));
}
