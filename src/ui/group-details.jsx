import { groupProblem } from './group-view.js';
import { ProjectChecks } from './project-checks.jsx';
import { ReviewPanel } from './review-panel.jsx';
import { states } from './sessions.js';
import { Icon, noStore, OpenEditor, phases, plural, useStore } from './thread-details.jsx';
import { Header, useMenu, useVisible } from './thread-details-panel.jsx';
import { createDetails, dockWidth, duration, groupJobs, groupLineage, groupMinions, groupMode, groupModels, groupPanel,
  groupPeople, groupTasks, groupUsage, preferences, requestDetails, sessionFacts, tokens, workspaceLabel } from './thread-details.js';

const sections = [
  ['environment', 'Environment'], ['orbit.git', 'Git & changes'], ['orbit.progress', 'Tasks'], ['subagents', 'Minions'],
  ['background-jobs', 'Background jobs'], ['orbit.related', 'Lineage'], ['orbit.context', 'Context & usage'],
  ['orbit.model', 'Models'], ['orbit.controls', 'Controls'],
].map(([id, label]) => ({id, label}));

// Owns the open state. GroupDetails measures the room and reports back, so
// the toggle can sit in any header.
export function useGroupDetails(workspaceId) {
  const panel = groupPanel(), choice = useStore(panel), id = React.useId();
  const [fits, setFits] = React.useState(false), [floating, float] = React.useState(null);
  const opener = React.useRef(null);
  const mode = workspaceId ? groupMode(choice, fits, floating === workspaceId) : 'hidden';
  React.useEffect(() => { if (mode === 'docked' && floating) float(null); }, [mode, floating]);
  // Null means the panel's place is gone, for example in the expanded room.
  const measure = React.useCallback(width => {
    setFits(width >= dockWidth);
    if (width === null) float(null);
  }, []);
  function close() {
    if (mode === 'docked') panel.set({closed:true});
    float(null);
  }
  return {
    id, mode, open:mode !== 'hidden', fits, pinned:choice.pinned, opener, measure, close,
    // Takes a click, nothing, or the agent whose details were asked for. An
    // agent's link only ever opens the panel.
    toggle(from) {
      if (mode !== 'hidden') return from?.sessionId ? undefined : close();
      const active = document.activeElement;
      opener.current = from?.currentTarget ?? (active === document.body ? null : active);
      if (fits && choice.pinned) panel.set({closed:false});
      else float(workspaceId ?? null);
    },
    // Unpinning leaves the panel open. Pinning waits for room to dock.
    pin(pinned) {
      panel.set({pinned, closed:false});
      float(pinned && fits ? null : workspaceId);
    },
  };
}

export function GroupDetails(props) {
  const {details, chosen} = props, {measure} = details;
  const seat = React.useRef(null);
  React.useLayoutEffect(() => {
    const room = seat.current.parentElement;
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    observer.observe(room);
    measure(room.clientWidth);
    return () => { observer.disconnect(); measure(null); };
  }, [measure]);
  return <>
    <span ref={seat} hidden/>
    {details.open && chosen && <Panel key={chosen.workspaceId} {...props}/>}
  </>;
}

// Escape or a press elsewhere closes the floating panel. Focus returns to the
// button that opened it only when it was inside.
function useDismissal(root, {mode, close, opener}) {
  const latest = React.useRef(close);
  React.useLayoutEffect(() => { latest.current = close; });
  React.useLayoutEffect(() => {
    const panel = root.current;
    if (mode === 'overlay') panel.querySelector('.td-close')?.focus({preventScroll:true});
    return () => {
      if (!panel.contains(document.activeElement)) return;
      queueMicrotask(() => {
        const target = opener.current?.isConnected ? opener.current : document.querySelector('.qc-details-toggle');
        target?.focus({preventScroll:true});
      });
    };
  }, []);
  React.useEffect(() => {
    if (mode !== 'overlay') return;
    const panel = root.current;
    const press = event => {
      if (!panel.contains(event.target) && !opener.current?.contains(event.target) &&
          !event.target.closest?.('dialog, [popover], [role="menu"], [role="listbox"], .qc-details-toggle')) latest.current();
    };
    const key = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
          document.querySelector('dialog:modal, :popover-open')) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener('pointerdown', press);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', press);
      document.removeEventListener('keydown', key);
    };
  }, [mode]);
}

// The host reads one project folder, so any loaded chat in it can answer. Try
// a few before leaving the facts out.
let facts;
function useFacts(ids, workspaceId, pulse) {
  facts ??= createDetails(requestDetails);
  const [attempt, next] = React.useState(0);
  const tries = Math.min(ids.length, 3), id = ids[Math.min(attempt, tries - 1)];
  const value = React.useSyncExternalStore(
    React.useCallback(listener => id ? facts.watch(id, workspaceId, listener) : () => {}, [id, workspaceId]),
    () => id ? facts.getSnapshot(id) : null);
  const blank = !!value && value.branch === null && value.changed === null;
  React.useEffect(() => { if (blank && attempt < tries - 1) next(attempt + 1); }, [blank, attempt, tries]);
  const seen = React.useRef(pulse);
  React.useEffect(() => {
    if (!id) return;
    if (seen.current !== pulse) facts.refresh(id);
    seen.current = pulse;
    const focus = () => facts.refresh(id);
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [id, pulse]);
  return {value, refresh:() => id && facts.refresh(id)};
}

// Reuse the native job lists. They share one connection and are released when
// the panel closes. Watching a chat does not load it.
function useJobs(ctx, people) {
  const jobs = ctx.get('jobs'), held = React.useRef(new Map());
  const ids = people.slice(0, 32).map(person => person.row.id), key = ids.join(' ');
  React.useEffect(() => {
    for (const [id, stop] of held.current) if (!jobs || !ids.includes(id)) { stop(); held.current.delete(id); }
    if (jobs) for (const id of ids) if (!held.current.has(id)) held.current.set(id, jobs.watchRows(id));
  }, [jobs, key]);
  React.useEffect(() => () => {
    for (const stop of held.current.values()) stop();
    held.current.clear();
  }, [jobs]);
  const rows = useStore(jobs?.state ?? noStore)?.rows;
  return {jobs, list:React.useMemo(() => groupJobs(rows, people), [rows, people])};
}

function useAllowed(ctx, kind, id, action) {
  return useStore(React.useMemo(() => ctx.remoteAccess?.source(kind, id, action) ?? noStore, [ctx, kind, id, action])) === true;
}

function Section({id, label, count, live, children}) {
  const heading = React.useId();
  return <section className="gd-section" aria-labelledby={heading} data-section={id}>
    <div className="gd-heading"><h3 id={heading}>{label}</h3>
      {count != null && <span className="gd-count" data-live={live || undefined}>{count}</span>}
    </div>
    {children}
  </section>;
}

// A chat that cannot open stays readable but is not a button.
function Row({open, lead, title, detail, value, state, hint, children}) {
  const body = <>{lead}<span data-row-part="lines"><span data-row-part="content"><bdi>{title}</bdi></span>
    {detail && <span data-row-part="detail">{detail}</span>}</span></>;
  return <li className="gd-row" title={hint}>
    {open ? <button type="button" data-row-part="body" onClick={open}>{body}</button> : <span data-row-part="body">{body}</span>}
    {value && <span className="td-value" data-state={state}>{value}</span>}
    {children}
  </li>;
}
const Dot = ({state}) => <span className="gd-dot" data-state={state} aria-hidden="true"/>;

function Folded({items, limit = 5, children}) {
  const [all, setAll] = React.useState(false);
  const fold = items.length > limit + 1;
  return <>
    <ul className="gd-rows">{(fold && !all ? items.slice(0, limit) : items).map(children)}</ul>
    {fold && <button type="button" className="td-fold" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? 'Show fewer' : 'Show '+(items.length - limit)+' more'}</button>}
  </>;
}

function Environment({ctx, chosen, items, known, folder, checks}) {
  const missing = useStore(ctx.workspaces.unavailableDirectories ?? noStore);
  const rename = useAllowed(ctx, 'workspace', chosen.workspaceId, 'workspace/rename');
  const navigation = ctx.get('uiWorkspace'), {path} = chosen;
  const gone = !!path && !!missing?.has?.(path);
  const label = path ? workspaceLabel({title:chosen.title, path, home:ctx.get('remote')?.$host?.home, worktree:known?.worktree ?? null})
    : {title:chosen.title, detail:null};
  return <ul className="gd-rows">
    {folder && <Row lead={<Icon name={known?.worktree ? 'branch' : 'folder'}/>} title={label.title} hint={label.full}
      detail={<span data-warn={gone}>{gone ? 'Folder unavailable · ' : ''}{label.detail}</span>}>
      <span className="td-actions">
        {path && !gone && <OpenEditor ctx={ctx} path={path}/>}
        {rename && navigation?.editProject && <button type="button" aria-label="Edit workspace" title="Edit workspace"
          onClick={() => navigation.editProject(chosen.workspaceId)}><Icon name="edit"/></button>}
      </span>
    </Row>}
    {checks && <li className="gd-row td-launch" title={known?.tests ?? undefined}>
      {checks === 'edit' ? <ProjectChecks rows={items}/> :
        <span data-row-part="body"><Icon name="test"/><span data-row-part="content">Project tests</span></span>}
      {known?.tests && <span className="td-value" data-test-outcome={known.testsState ?? undefined}>{known.tests}</span>}
    </li>}
  </ul>;
}

function Job({jobs, job, now, ctx, open}) {
  const allowed = useAllowed(ctx, 'session', job.owner, 'job/kill');
  const [stop, setStop] = React.useState('idle');
  React.useEffect(() => {
    if (stop !== 'armed' && stop !== 'failed') return;
    const timer = setTimeout(() => setStop('idle'), 4000);
    return () => clearTimeout(timer);
  }, [stop]);
  // Same as the native list: the first press asks, the second one stops.
  async function press() {
    if (stop !== 'armed') return setStop('armed');
    setStop('busy');
    try { if (!(await jobs.kill(job.owner, job.id))?.ok) setStop('failed'); }
    catch { setStop('failed'); }
  }
  const time = job.live ? duration(now - job.startedAt) : job.result;
  return <Row open={open} lead={<Icon name="job"/>} title={job.title} hint={job.command}
    detail={[job.person.name, job.note].filter(Boolean).join(' · ')}
    value={stop === 'failed' ? 'Couldn’t stop' : job.stopping ? 'Stopping' : time}
    state={stop === 'failed' || job.failed ? 'failed' : job.live ? 'running' : undefined}>
    {job.live && !job.stopping && allowed && <button type="button" className="gd-button" data-danger={stop === 'armed' || undefined}
      disabled={stop === 'busy'} aria-label={(stop === 'armed' ? 'Confirm stop: ' : 'Stop: ')+job.title} onClick={press}>
      {stop === 'armed' ? 'Confirm' : stop === 'busy' ? 'Stopping' : 'Stop'}</button>}
  </Row>;
}

function Jobs({ctx, jobs, list, open}) {
  const [now, tick] = React.useState(Date.now), live = list.some(job => job.live);
  React.useEffect(() => {
    if (!live) return;
    tick(Date.now());
    const timer = setInterval(() => { if (!document.hidden) tick(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [live]);
  return <Folded items={list}>{job => <Job key={job.id} {...{ctx, jobs, job, now}} open={open(job.person.row)}/>}</Folded>;
}

function Usage({usage}) {
  const {total, fullest, known, chats} = usage;
  return <div className="td-context">
    {fullest && <>
      <div className="td-meter-label"><strong>{fullest.name} · {fullest.percent}% used</strong>
        <span>~{tokens(fullest.used)} of {tokens(fullest.size)}</span></div>
      <div className="td-meter" role="meter" aria-label={'Fullest open context, '+fullest.name} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={fullest.percent} data-level={fullest.percent >= 90 ? 'high' : fullest.percent >= 75 ? 'warm' : undefined}>
        <i style={{width:fullest.percent+'%'}}/></div>
    </>}
    {total && <>
      <dl>{[['Input', total.input], ['Output', total.output], ['Cached', total.cached],
        ...(total.written ? [['Cache write', total.written]] : [])].map(([name, value]) =>
        <div key={name} title={name+': '+value.toLocaleString()+' tokens in this project'}><dt>{name}</dt><dd>{tokens(value)}</dd></div>)}
        {total.hit && <div title="Share of prompt tokens read from cache"><dt>Cache hit</dt><dd>{total.hit}</dd></div>}</dl>
      <p className="gd-note">{known === chats ? 'Across '+plural(chats, 'chat') : 'From '+known+' of '+plural(chats, 'chat')}</p>
    </>}
  </div>;
}

function Controls({studio, group, waiting, open, refresh}) {
  const [busy, setBusy] = React.useState(false), [problem, setProblem] = React.useState('');
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function stop() {
    setBusy(true);
    setProblem('');
    try { await group.act({action:'stop'}); }
    catch (error) { if (mounted.current) setProblem(groupProblem(error, 'Couldn’t stop group work. Try again.')); }
    finally { if (mounted.current) setBusy(false); }
  }
  return <>
    {waiting.length > 0 && <Folded items={waiting} limit={3}>{({row, name}) => <Row key={row.id} open={open(row)} title={name}
      lead={<Dot state={row.state}/>} value={states[row.state]} state={row.state}/>}</Folded>}
    <div className="gd-buttons">
      {group.snapshot?.busy && <button type="button" className="gd-button" data-danger="true" disabled={busy || group.pending}
        onClick={stop}>{busy ? 'Stopping' : 'Stop group work'}</button>}
      <button type="button" className="gd-button" onClick={studio.board}>Agents board</button>
      <button type="button" className="gd-button" onClick={refresh}>Refresh</button>
    </div>
    {problem && <p className="gd-note" role="alert">{problem}</p>}
  </>;
}

function Panel({ctx, studio, group, items, chosen, enter, details}) {
  const root = React.useRef(null), menu = useMenu();
  const list = useStore(ctx.sessions.list), api = studio.api ?? {};
  const branches = useStore(api.branches ?? noStore);
  const lead = group.snapshot?.leadSessionId;
  useDismissal(root, details);

  const people = React.useMemo(() => groupPeople(items), [items]);
  const view = React.useMemo(() => {
    const read = new Map(people.map(({row}) => [row.id, sessionFacts(list, row.id)])), values = id => read.get(id);
    return {minions:groupMinions(people), tasks:groupTasks(people, values), usage:groupUsage(people, values), models:groupModels(people, values)};
  }, [people, list]);
  const lineage = React.useMemo(() => api.branches ? groupLineage(people, id => api.branches.tree(id)) : [], [api.branches, branches, people, list]);
  // Ask an agent that is already working first. It is certainly loaded.
  const sources = React.useMemo(() => {
    const desks = people.filter(person => !person.parent).map(person => person.row);
    const rank = row => row.state === 'running' ? 0 : row.id === lead ? 1 : 2;
    return desks.sort((a, b) => rank(a) - rank(b)).map(row => row.id);
  }, [people, lead]);
  const first = React.useRef(sources);
  if (!first.current.length || !sources.includes(first.current[0])) first.current = sources;
  const pulse = people.map(({row}) => row.state === 'running' ? 1 : 0).join('');
  const {value:known, refresh} = useFacts(first.current, chosen.workspaceId, pulse);
  const {jobs, list:work} = useJobs(ctx, people);

  const open = row => row?.canOpen ? () => enter(row) : undefined;
  const waiting = people.filter(({row}) => row.pending);
  // The review list covers every agent, so one chat's answer cannot hide it.
  const review = api.review && items.length > 0;
  const changes = [known?.changed == null ? null : known.changed ? plural(known.changed, 'file') : 'No changes',
    known?.checkpoints ? plural(known.checkpoints, 'checkpoint') : null].filter(Boolean).join(' · ');
  const active = view.minions.filter(({row}) => row.state === 'running').length;
  const running = work.filter(job => job.live).length;
  const choices = useStore(preferences()), shown = new Set(useVisible(sections).map(section => section.id));
  const checks = choices.tests === false ? null : api.checks ? 'edit' : known?.tests ? 'read' : null;

  const folder = choices.environment !== false;
  const content = {
    environment:(folder || checks) && {body:<Environment {...{ctx, chosen, items, known, folder, checks}}/>},
    'orbit.git':(known?.branch || changes || review) && {body:<ul className="gd-rows">
      {known?.branch && <Row lead={<Icon name="branch"/>} title={known.branch} hint={'Branch: '+known.branch}/>}
      {(review || changes) && <li className="gd-row td-launch td-review" title={changes || undefined}>
        {review ? <ReviewPanel rows={items}/> :
          <span data-row-part="body"><Icon name="files"/><span data-row-part="content">Changes</span></span>}
        {changes && <span className="td-value">{changes}</span>}
      </li>}
    </ul>},
    'orbit.progress':view.tasks.length > 0 && {count:view.tasks.length, body:<Folded items={view.tasks} limit={4}>{task =>
      <Row key={task.row.id} open={open(task.row)} lead={<Icon name={task.phase ? 'goal' : 'plan'}/>} title={task.title} hint={task.title}
        detail={[task.name, task.phase && (phases[task.phase] ?? 'Unknown'), task.step].filter(Boolean).join(' · ')}
        value={task.total ? task.done+' of '+task.total : null}/>}</Folded>},
    subagents:view.minions.length > 0 && {count:active ? active+' active' : view.minions.length, live:active > 0,
      body:<Folded items={view.minions}>{({row, parent}) => <Row key={row.id} open={open(row)} lead={<Dot state={row.state}/>}
        title={row.title} hint={row.title} detail={parent} value={states[row.state]} state={row.state}/>}</Folded>},
    'background-jobs':work.length > 0 && {count:running || null, live:running > 0, body:<Jobs {...{ctx, jobs, open}} list={work}/>},
    'orbit.related':lineage.length > 0 && {count:lineage.length, body:<Folded items={lineage}>{item =>
      <Row key={item.id} open={open(item.row)} lead={<Icon name="branch"/>} title={item.title} detail={'Branched from '+item.from}/>}</Folded>},
    'orbit.context':view.usage && {body:<Usage usage={view.usage}/>},
    'orbit.model':view.models.length > 0 && {body:<Folded items={view.models}>{item => <Row key={item.key} lead={<Icon name="model"/>}
      title={item.model} hint={item.id+' · '+item.names.join(', ')} detail={item.names.join(', ')} value={item.effort}/>}</Folded>},
    'orbit.controls':{body:<Controls {...{studio, group, waiting, open}} refresh={() => { group.refresh(); refresh(); }}/>, count:waiting.length || null},
  };
  return <aside ref={root} id={details.id} className="gd-panel" data-mode={details.mode} aria-label="Thread details"
    onContextMenu={menu.context}>
    <Header menu={menu} sections={sections} pinned={details.pinned} fits={details.fits} pin={details.pin} close={details.close}/>
    {sections.map(({id, label}) => shown.has(id) && content[id] &&
      <Section key={id} id={id} label={label} count={content[id].count} live={content[id].live}>{content[id].body}</Section>)}
  </aside>;
}
