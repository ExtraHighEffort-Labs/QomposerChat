import { animateStudio } from './studio-motion.js';
import {
  activityFor,
  appearance,
  modelLabel,
  canEnter,
  inventory,
  projectOf,
  projectStats,
  roomKey,
  roomRows,
  roomStyles,
  scenes,
  startsInRoom,
} from './studio-state.js';
import {
  Avatar,
  Glyph,
  ProjectIcon,
  Signal,
  Tools,
  scenery,
  useOnline,
  useValue,
  useVisual,
} from './studio-shared.jsx';
import { AgentList, Modal, NewProject, ProjectList } from './studio-projects.jsx';
import { connectSeats, Floor, Thumbnail, useStudioSize } from './studio-stage.jsx';
import { seatNumber } from './studio-floor.js';
import { sessionState } from './sessions.js';
import { EditorialShell, PrivateIdentity, PrivateMenu, PrivateTools } from './editorial-shell.jsx';
import { groupDesk } from './group-view.js';
import { useProjectGroup } from './project-group.js';
import { useVisible } from './session-actions.jsx';

function Companion({ ctx, studio, id }) {
  const shell=React.useContext(studio.shell);
  const { night, paused } = useVisual(studio);
  const online = useOnline(ctx),
    status = ctx.uiSession.sessionStatus;
  // A new or deep-linked chat may not have visited its room yet. Seed its
  // position once, rather than rebuilding the room on every streaming event.
  const spaces = useValue(ctx.workspaces.list);
  const ready = useValue(ctx.sessions.list, () => ctx.sessions.list.getSnapshot().phase === 'ready');
  const summary = useValue(ctx.sessions.list, () => ctx.sessions.list.getSnapshot().byId[id]);
  const current = useValue(status, () =>
    sessionState(online && ready && !!summary, status.getSnapshot().get(id), summary),
  );
  const location = React.useMemo(() => {
    const rows = inventory(ctx.sessions.list.getSnapshot(), spaces, status.getSnapshot(), online && ready);
    const project = projectOf(id, rows, spaces),
      key = project?.workspaceId;
    const desks = roomRows(rows, project, studio.order.get(key));
    const deskId = desks.find(row=>row.minions?.some(child=>child.id===id))?.id;
    const order = desks.map((r) => r.id);
    if (rows && !deskId && !order.includes(id)) order.push(id);
    return { project, key, order, deskId, seat: seatNumber(order.indexOf(deskId ?? id)) };
  }, [studio, ctx, id, online, ready, spaces, status, summary?.blank]);
  React.useLayoutEffect(() => {
    if (location.order.length) studio.order.set(location.key, location.order);
    if (studio.groups && ready && online && studio.known(location.key)) studio.styles.select(location.key);
  }, [studio, location, ready, online]);
  const waiting = useValue(status, () => {
    if (!online || !ready) return 0;
    let count = 0;
    const snapshot = status.getSnapshot();
    for (const key of location.order) if (key !== id && snapshot.get(key)?.pendingInteraction) count++;
    return count;
  });
  const style = studio.styles.get(location.key);
  const layer = React.useRef(null),
    controller = React.useRef(null);
  const [fallback, fail] = React.useState(false);
  React.useLayoutEffect(() => {
    try {
      const instance = animateStudio({ stage: layer.current, ...scenery(style, night) });
      controller.current = instance;
      fail(false);
      return () => {
        controller.current = null;
        instance.dispose();
      };
    } catch {
      fail(true);
    }
  }, [night, style]);
  React.useLayoutEffect(() => {
    return connectSeats(controller.current, studio, [
      { id, seat: location.seat, deskId:location.deskId, pose: appearance(current).pose, activity: activityFor(current) },
    ], paused);
  }, [id, location.seat, location.deskId, current, paused, night, style, studio]);
  const label = (shell ? 'Back to Group Chat' : 'Back to room') + (waiting ? ' · ' + waiting + ' waiting' : '');
  return (
    <div className="qc-studio qc-focus" data-still={paused}>
      <PrivateMenu shell={shell}/>
      <button
        type="button"
        title={label}
        aria-label={label}
        className="qc-companion"
        data-seat={location.seat}
        onClick={() => studio.room(id,location.key)}
        onPointerEnter={(e) => {
          if (e.pointerType !== 'touch') controller.current?.wave(true);
        }}
        onPointerLeave={() => controller.current?.wave(false)}
        onFocus={(e) => controller.current?.wave(e.currentTarget.matches(':focus-visible'))}
        onBlur={() => controller.current?.wave(false)}
      >
        <Glyph name="prev" />
        <canvas ref={layer} aria-hidden="true" hidden={fallback} width="300" height="240" />
        {fallback && <Glyph name="room" />}
        <span className="qc-back-label" aria-hidden="true">{shell?'Group':'Room'}</span>
        {waiting > 0 && <span className="qc-waiting" aria-hidden="true">{waiting}</span>}
      </button>
      <div className="qc-meta">
        {shell && <PrivateIdentity shell={shell} studio={studio} id={id}/>}
        <Signal state={current} full />
        {!shell && location.project && <span className="qc-place" title={location.project.title}>{location.project.title}</span>}
      </div>
    </div>
  );
}

// The disclosure sits with the title so its position never changes. It reveals
// the rest of the utilities group, which wraps to its own row when needed.
function ChatTools() {
  const [open, toggle] = React.useState(false);
  const button = React.useRef(null);
  React.useEffect(() => {
    if (!open) return;
    const header = button.current?.closest('header');
    const outside = (e) => {
      // Moving the header on pointerdown would move the details panel
      // between press and release, preventing the intended click.
      if (!header?.contains(e.target) && !e.target.closest?.('[data-session-panel],[role="menu"],[role="dialog"],[popover]'))
        toggle(false);
    };
    const escape = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing &&
          !e.target.closest?.('[data-session-panel],[role="dialog"],[popover]')) {
        toggle(false);
        button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div className="qc-studio qc-chat-tools">
      <button
        type="button"
        aria-label="Chat tools"
        title="Chat tools"
        ref={button}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <Glyph name={open ? 'close' : 'more'} />
      </button>
    </div>
  );
}

function StudioNav({ ctx, studio, close, useRemoteAccess }) {
  const plugins = useRemoteAccess('pluginManager/listBundles');
  const schedules = useRemoteAccess('schedule/catalog');
  const settings = useRemoteAccess('settings/describe');
  function open(key, connectors = false) {
    const nav = key === 'plugins' || key === 'settings'
      ? ctx.get(key === 'plugins' ? 'pluginNavigation' : 'settingsNavigation') : null;
    if (key === 'settings' ? !nav : !ctx.slots.entries('main').some((entry) => entry.options.key === key)) return;
    close();
    if (key === 'settings') nav.open({ section: 'general' });
    else if (key === 'plugins' && nav) {
      if (connectors && !ctx.slots.entries('plugins.section.detail').some((slot) => slot.options.key === 'connectors'))
        nav.openBundle('@deepseek-ai/dsh-client-ui-connectors');
      else nav.openList();
    }
    else if (key === 'orbit-agents') studio.board();
    else ctx.layout.selectPanel(key);
  }
  return (
    <nav className="qc-nav" aria-label="Studio tools">
      <button type="button" onClick={() => open('orbit-agents')}><Glyph name="agents" />Agents Board</button>
      {schedules && <button type="button" onClick={() => open('schedules')}><Glyph name="schedules" />Schedules</button>}
      {plugins && (
        <div className="qc-nav-plugins">
          <button type="button" onClick={() => open('plugins')}><Glyph name="plugins" />Plugins</button>
          <button type="button" aria-label="MCP connectors" onClick={() => open('plugins', true)}><span>MCP</span></button>
        </div>
      )}
      {settings && <button type="button" onClick={() => open('settings')}><Glyph name="settings" />Settings</button>}
    </nav>
  );
}

// Keep native main panels mounted as-is. The shared overlay follows the main
// column when either sidebar is resized, and leaves the drawer opener clear.
function PanelReturn({ ctx, studio }) {
  const panel = useValue(ctx.layout.panelInfo, () => ctx.layout.panelInfo.getSnapshot().activePanelId);
  const ref = React.useRef(null);
  const visible = ['plugins', 'schedules', 'orbit-agents'].includes(panel);
  React.useLayoutEffect(() => {
    if (!visible) return;
    const bar = ref.current;
    const frame = bar.closest('[data-shell-overlay]').parentElement;
    const main = frame.querySelector('[data-global-panel]');
    if (!main) return;
    const position = () => {
      bar.style.left = main.getBoundingClientRect().left - frame.getBoundingClientRect().left + 'px';
      bar.style.width = main.clientWidth + 'px';
    };
    const observer = new ResizeObserver(position);
    observer.observe(main);
    observer.observe(frame);
    position();
    return () => observer.disconnect();
  }, [visible, panel]);
  if (!visible) return null;
  return (
    <div className="qc-studio qc-panel-return" ref={ref}>
      <button type="button" onClick={() => studio.fromHome ? studio.resume() : studio.room(studio.selected, studio.picked)}>
        <Glyph name="prev" /><Glyph name="room" />Back to room
      </button>
    </div>
  );
}

// These settings are native plugin items. Link to their own editors only
// while the corresponding service and item are available to this principal.
function AgentSettings({ ctx, close }) {
  const subscribe = React.useCallback((fn) => ctx.slots.subscribe('plugins.item', fn), [ctx]);
  React.useSyncExternalStore(subscribe, () => ctx.slots.getVersion('plugins.item'));
  const entries = ctx.slots.entries('plugins.item')
    .filter(({ options }) => ['shell', 'agent-loop', 'subagent', 'web-search'].includes(options.id));
  return (
    <section className="qc-tool-settings">
      <h2>Agent tools</h2>
      {!entries.length && <p role="status">No tool settings are available on this host.</p>}
      {entries.map(({ options }) => (
          <button type="button" key={options.id} onClick={() => {
            const nav = ctx.get('pluginNavigation');
            if (nav && ctx.slots.entries('plugins.item').some((item) => item.options.id === options.id)) {
              close();
              nav.openItem(options.id);
            }
          }}>{options.label()}<Glyph name="next" /></button>
        ))}
    </section>
  );
}

function Room({ ctx, studio, id, home = false, pickWorkspace, useRemoteAccess, thread, panel, panelId, permission }) {
  // Both the blank-session home and the standalone Room own the left rail.
  React.useLayoutEffect(() => {
    ctx.layout.setStudioRoom(true);
    return () => ctx.layout.setStudioRoom(false);
  }, [ctx]);
  const canCreate = useRemoteAccess('session/create');
  const canAdopt = useRemoteAccess('workspace/create');
  const canBrowse = useRemoteAccess('directoryPicker/list');
  const canPick = useRemoteAccess('directoryPicker/pick');
  const canMake = useRemoteAccess('directoryPicker/createDirectory') && studio.picker === 'browse';
  const online = useOnline(ctx),
    list = useValue(ctx.sessions.list),
    spaces = useValue(ctx.workspaces.list),
    statuses = useValue(ctx.uiSession.sessionStatus);
  const { night, paused } = useVisual(studio);
  const rows = React.useMemo(
    () => inventory(list, spaces, statuses, online),
    [list, spaces, statuses, online],
  );
  const [dialog, show] = React.useState(null),
    [picked, pick] = React.useState(home || thread ? undefined : studio.picked);
  const [mode,changeMode]=React.useState(()=>studio.styles.dock);
  const setMode=React.useCallback(value=>{
    studio.styles.setDock(value);
    changeMode(studio.styles.dock);
  },[studio]);
  const close = () => show(null);
  const ready = rows !== null;
  const view = useStudioSize();
  const mayAdd =
    ready &&
    canCreate &&
    canAdopt &&
    (studio.picker === 'native' ? canPick : studio.picker === 'browse' && canBrowse);
  const active = home || thread ? id : (list.ids.find((k) => list.byId[k]?.retainedBy?.mainView > 0) ?? id);
  const projects = React.useMemo(
    () => ({
      ...spaces,
      items: spaces.items.map((p) => ({ ...p, scene: studio.styles.get(p.workspaceId) })),
    }),
    [spaces, studio, dialog],
  );
  const current = projectOf(active, rows, projects);
  // A fresh tab may have no retained chat yet. Prefer the most recently
  // active visible project, then an empty project in the host's own order.
  const chosen = projects.items.find((p) => p.workspaceId === picked) ?? current ??
    (!home && !thread && studio.groups && ready ? rows.find((row) => row.project)?.project ?? projects.items[0] : undefined);
  const key = chosen?.workspaceId;
  const enabled = ready && studio.groups && !!key;
  React.useLayoutEffect(() => {
    if (!enabled) return;
    studio.styles.select(key);
    // A late private-session restore or a background update must not move
    // the group composer to another project while the user is typing.
    if (!home && !thread && picked !== key) pick(key);
  }, [enabled, studio, key, home, picked,thread]);
  const group = useProjectGroup(enabled ? key : null, chosen?.sessionIds.length);
  const groups = enabled && !['stale','forbidden'].includes(group.error?.code);
  const named = React.useMemo(() => new Map(group.snapshot?.members.map(m => [m.sessionId, m])),
    [group.snapshot?.members]);
  const visible = useVisible(React.useMemo(() => {
    if (!ready || !named.size) return rows ?? [];
    return inventory(list, spaces, statuses, online, named).map(row => groupDesk(row, named.get(row.id)));
  }, [ready, rows, named, list, spaces, statuses, online]));
  const stats = React.useMemo(() => projectStats(visible), [visible]);
  const style = studio.styles.get(key);
  const items = React.useMemo(
    () => roomRows(visible, chosen, studio.order.get(key)),
    [visible, chosen, key, studio],
  );
  React.useLayoutEffect(() => {
    if (ready) {
      studio.order.set(
        key,
        items.map((row) => row.id),
      );
      const keys = new Set(spaces.items.map((p) => p.workspaceId));
      for (const id of studio.order.keys()) if (id !== undefined && !keys.has(id)) studio.order.delete(id);
    } else show(null);
  }, [ready, items, spaces, key, studio]);
  const host = React.useRef(null);
  function choose(workspaceId) {
    if (!studio.online() || !studio.known(workspaceId)) return;
    close();
    if (thread || panel) return studio.room(active,workspaceId);
    if (home) {
      if (workspaceId !== key) {
        if (canCreate) studio.create(workspaceId);
        else studio.room(id, workspaceId);
      }
    } else pick(workspaceId);
  }
  function enter(row) {
    const latest = inventory(
      ctx.sessions.list.getSnapshot(),
      ctx.workspaces.list.getSnapshot(),
      ctx.uiSession.sessionStatus.getSnapshot(),
      studio.online(),
      named,
    );
    if (!canEnter(row, latest)) return;
    close();
    if (mode==='expanded') setMode('strip');
    studio.enter(row);
  }
  function start() {
    if (!ready || !studio.online() || !canCreate) return;
    if (!chosen) {
      if (home) pickWorkspace?.();
      else if (projects.items.length) show('projects');
      else if (mayAdd) show('new');
    } else if (studio.known(key)) {
      if (home) host.current.closest('[data-composer-seat]')?.querySelector('[data-composer-input]')?.focus();
      else studio.create(key);
    }
  }
  const count = stats.get(key);
  const all = React.useMemo(()=>items.flatMap(row=>[row,...(row.minions??[])]),[items]);
  const pending = all.find((r) => r.pending && r.canOpen);
  const alert = pending ?? all.find((r) => r.state === 'failed' && r.canOpen);
  const last = all.find((r) => r.id === active && r.canOpen) ?? items.find((r) => r.canOpen);
  const highlight = alert ?? last;
  // Only echo an unambiguous question from the active interaction. Do not
  // request a transcript, infer an approval decision or cache the question.
  const pendingCard = pending && statuses.get(pending.id)?.pendingInteraction;
  const question =
    pendingCard?.kind === 'question' &&
    pendingCard.sessionId === pending.id &&
    pendingCard.questions?.length === 1
      ? pendingCard.questions[0].question
      : null;
  const prompt = typeof question === 'string' ? question.slice(0, 240) : null;
  const name = chosen?.title || (items.length ? 'Other' : 'Choose project');
  const props = { spaces: projects, stats, selected: chosen, choose, night };
  const add = mayAdd && (
    <button
      type="button"
      className="qc-add"
      aria-label="New project"
      aria-haspopup="dialog"
      onClick={() => show('new')}
    >
      <Glyph name="add" />
      <span><span className="qc-new-word">New </span><span className="qc-project-word">project</span></span>
    </button>
  );
  const showAgents = () => show('agents');
  const showMinions = (row) => show({ deskId:row.id });
  const nav = <StudioNav ctx={ctx} studio={studio} useRemoteAccess={useRemoteAccess} close={() => {
    studio.fromHome = home;
    studio.selected = id;
    studio.picked = key;
    close();
  }} />;
  return (
    <section
      ref={host}
      className={studio.groups ? 'qc-shell '+(thread?'qc-direct':panel?'qc-secondary':'qc-room qc-panel') :
        'qc-studio qc-room ' + (home ? 'qc-home' : 'qc-panel')}
      data-studio={studio.groups ? mode : undefined}
      data-still={paused}
      aria-label={thread?'Agent chat':panel?'Project workspace':'Room'}
    >
      {studio.groups ? <EditorialShell {...{ctx,studio,projects,chosen,stats,items,group,enter,choose,mayAdd,canCreate,
        show,showAgents,nav,active,thread,panel,panelId,ready,groups,view,style,showMinions,start,paused,dialog,close,mode,setMode,host,permission}}/> : <>
      {ready && (
        <aside className="qc-rail">
          <div className="qc-wordmark">
            <strong>Qomposer</strong>Chat
          </div>
          <h2>Projects</h2>
          <ProjectList {...props} />
          {add}
          {nav}
        </aside>
      )}
      <div className="qc-workspace">
        <div className="qc-room-head">
          <button
            type="button"
            className="qc-switch"
            disabled={!ready}
            aria-haspopup="dialog"
            aria-label={'Switch project · ' + name}
            onClick={() => show('projects')}
          >
            <ProjectIcon style={style} />
            <span className="qc-text">
              <span className="qc-title">
                <strong>{name}</strong>
                <Glyph name="down" />
              </span>
              {ready && (
                <small>
                  {items.length
                    ? items.length +
                      (items.length === 1 ? ' agent' : ' agents') +
                      (count?.active ? ' · ' + count.active + ' active' : '')
                    : 'No agents yet'}
                </small>
              )}
            </span>
          </button>
          {add}
          <button
            type="button"
            aria-label="Room settings"
            aria-haspopup="dialog"
            onClick={() => show('settings')}
          >
            <Glyph name="more" />
          </button>
        </div>
        {ready ? (
          <div className="qc-stage" ref={view.ref}>
            <Floor
              key={key}
              ctx={ctx}
              panoramic={groups}
              view={view}
              style={style}
              studio={studio}
              items={items}
              current={active}
              enter={enter}
              showAgents={showAgents}
              showMinions={showMinions}
              onEmpty={canCreate ? start : undefined}
            />
          </div>
        ) : (
          <p role="status">{online ? 'Loading projects…' : 'Reconnecting…'}</p>
        )}
        {ready && (
          <div className="qc-bottom">
            {highlight ? (
              <button
                type="button"
                className="qc-attention"
                data-alert={alert?.state}
                onClick={() => enter(highlight)}
              >
                <Avatar id={highlight.id} seat={seatNumber(items.indexOf(highlight))} state={highlight.state} deskId={highlight.deskId} />
                <span className="qc-text">
                  <small>
                    {alert ? (
                      <Signal state={alert.state} full />
                    ) : highlight.id === active ? (
                      'Last chat'
                    ) : (
                      'Recent chat'
                    )}
                    {prompt ? ' · ' + highlight.title : highlight.parent && ' · ' + highlight.parent}
                  </small>
                  <strong>{prompt || highlight.title}</strong>
                </span>
                <span className="qc-arrow">
                  <Glyph name="arrow" />
                </span>
              </button>
            ) : (
              !items.length && (
                <div className="qc-ready">
                  <h2>{chosen ? name + ' is ready' : 'Choose a project'}</h2>
                  <p>
                    {chosen
                      ? 'Send a task to give your first agent a desk.'
                      : 'Open a folder to start a chat.'}
                  </p>
                </div>
              )
            )}
            <div className="qc-room-actions">
              {(items.length > 0 || chosen?.sessionIds.some(sid=>spaces.archivedSessionIds.includes(sid))) && (
                <button type="button" onClick={showAgents}>
                  <Glyph name="list" />
                  Agents <span>{items.length}</span>
                </button>
              )}
              {!home && canCreate && (
                <button type="button" className="qc-new qc-primary" onClick={start}>
                  <Glyph name="add" />
                  New chat
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      </>}
      <div className="qc-studio qc-modal-seat" data-still={paused}>
      {dialog === 'settings' && (
        <Modal title="Room settings" close={close}>
          <div className="qc-settings">
            <div
              onClick={(e) => {
                if (e.target.closest('button')) close();
              }}
            >
              <Tools studio={studio} labels />
            </div>
            {studio.groups && <button type="button" onClick={()=>{close();studio.api.palette();}}>
              <Glyph name="search"/>Quick switch
            </button>}
            {studio.groups && <button type="button" onClick={()=>{close();studio.sidebar();}}>
              <Glyph name="panel"/>Session history
            </button>}
            {groups && canCreate && !home && (
              <button type="button" onClick={() => { close(); start(); }}>
                <Glyph name="add" />New chat
              </button>
            )}
            {!home && (
              <button type="button" onClick={studio.resume}>
                <Glyph name="prev" />
                Back to chat
              </button>
            )}
            {chosen && (
              <button type="button" onClick={() => show('styles')}>
                <Glyph name="room" />
                Room style
              </button>
            )}
            {nav}
          </div>
        </Modal>
      )}
      {dialog === 'styles' && chosen && (
        <Modal title="Room style" close={close}>
          <div className="qc-style-choices">
            {scenes.map((label, i) => (
              <button
                type="button"
                key={label}
                aria-pressed={i === style}
                onClick={() => {
                  studio.styles.set(key, i);
                  close();
                }}
              >
                <Thumbnail style={i} night={night} />
                {label}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {ready && dialog === 'projects' && (
        <Modal title="Projects" close={close}>
          <ProjectList {...props} thumbnails />
          {add}
        </Modal>
      )}
      {ready && (dialog === 'agents' || dialog?.deskId) && (
        <Modal title="Agents" close={close}>
          <AgentList ctx={ctx} workspaceId={key} studio={studio} items={items}
            capacity={view.capacity} enter={enter} onChanged={group.refresh} deskId={dialog?.deskId} />
        </Modal>
      )}
      {mayAdd && dialog === 'new' && (
        <NewProject
          key={String(canMake)}
          canMake={canMake}
          studio={studio}
          night={night}
          close={close}
          opened={(workspaceId) => {
            close();
            if (thread || panel) studio.room(active,workspaceId);
            else if (!home && studio.groups) pick(workspaceId);
            else studio.create(workspaceId);
          }}
        />
      )}
      </div>
    </section>
  );
}
// Each plugin instance owns its room selection and animation preference.
// Navigation and permissions stay with the existing host services.
export function registerStudio(ctx, api, navigation) {
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new Set();
  let paused = preference.matches;
  function update(value) {
    paused = value;
    for (const fn of listeners) fn();
  }
  ctx.effect(() => {
    const change = () => update(preference.matches);
    function forget() {
      studio.order.clear();
      studio.styles.clear();
      studio.fromHome = false;
      studio.selected = undefined;
      studio.picked = undefined;
      studio.addressed = undefined;
    }
    preference.addEventListener('change', change);
    window.addEventListener('orbit:signout', forget);
    return () => {
      preference.removeEventListener('change', change);
      window.removeEventListener('orbit:signout', forget);
    };
  });
  const studio = {
    api, shell:React.createContext(null),
    groups: !!window.document?.querySelector('meta[name="orbit-group"][content="on"]'),
    order: new Map(),
    model: (id) => modelLabel(ctx.sessions.list.getSnapshot(), id),
    activitySource: (id) => ctx.sessions.binding(id)?.eventSource,
    styles: roomStyles(window),
    online: () => (ctx.get('connection')?.state.getSnapshot() ?? 'connected') === 'connected',
    known: (id) => {
      const view = ctx.workspaces.list.getSnapshot();
      return view.phase === 'ready' && view.items.some((p) => p.workspaceId === id);
    },
    picker: window.__DSH_DIRECTORY_PICKER_BACKEND__?.kind,
    pickDirectory: () => navigation.pickDirectory(),
    listDirectory: (path, signal) => navigation.listDirectory(path, signal),
    createDirectory: (path, name) => navigation.createDirectory(path, name),
    adopt: (input) => ctx.workspaces.create(input),
    board: api.board,
    motion: {
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      getSnapshot: () => paused,
      toggle: () => update(!paused),
    },
    theme: {
      get available() {
        return !!ctx.get('theme');
      },
      subscribe: (fn) => ctx.on('theme/change', fn),
      getSnapshot: () => ctx.get('theme')?.getTheme().active.colorScheme === 'dark',
      toggle() {
        ctx.get('theme')?.setTheme(this.getSnapshot() ? 'light' : 'dark');
      },
    },
    sidebar: () => ctx.layout.toggleSidebar(),
    resume: api.back,
    create: (workspaceId) => navigation.startSession(workspaceId, { clearPreviousDraft: false }),
    room(id, picked) {
      studio.fromHome = false;
      studio.selected = id;
      studio.picked = picked;
      ctx.layout.selectPanel(roomKey);
    },
    enter: api.open,
  };
  function mount(name, options, view) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, view));
  }
  if (studio.groups) {
    mount('qc.thread', {}, ({studioSession,thread,useRemoteAccess})=>(
      <Room ctx={ctx} studio={studio} id={studioSession} thread={thread} useRemoteAccess={useRemoteAccess}/>
    ));
    mount('qc.secondary', {}, ({panel,panelId,useRemoteAccess})=>(
      <Room ctx={ctx} studio={studio} id={studio.selected} panel={panel} panelId={panelId} useRemoteAccess={useRemoteAccess}/>
    ));
  } else mount('shell.overlay', { id: 'qc.panel-return' }, () => <PanelReturn ctx={ctx} studio={studio} />);
  ctx.remoteAccess.whenAccess('pluginManager/listBundles', () => ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: 'qc.agent-tools', label: () => 'Agent tools', order: 45 },
      ({ close }) => <AgentSettings ctx={ctx} close={close} />)));
  let firstMount = true;
  ctx.slots.inject('main', () => {
    const children=studio.groups?{'qc.group.permission':{kind:'single',scope:'session'}}:undefined;
    const dispose = ctx.slots.register({ name: 'main', key: roomKey, children }, ({ useRemoteAccess, SessionProvider, renderSlot }) => (
      <Room ctx={ctx} studio={studio} id={studio.selected} useRemoteAccess={useRemoteAccess}
        permission={studio.groups?{SessionProvider,renderSlot}:null} />
    ));
    // The native selection restores behind this panel. Explicit session
    // navigation still reveals the private editor and its own draft.
    if (firstMount && studio.groups && startsInRoom(window, ctx.layout.panelInfo.getSnapshot().activePanelId))
      studio.room(undefined, studio.styles.project);
    firstMount = false;
    return dispose;
  });
  mount('sidebar.panellist', { id: roomKey, order: -11, label: () => 'Room' }, () => <Glyph name="room" />);
  mount('conversation.hero.brand.mark', {}, ({ studioSession, pickWorkspace, useRemoteAccess }) => studio.groups ?
    <div className="qc-home qc-blank-mark"><Avatar id={studioSession} state="idle"/></div> : (
    <Room
      ctx={ctx}
      studio={studio}
      home
      useRemoteAccess={useRemoteAccess}
      id={studioSession}
      pickWorkspace={pickWorkspace}
    />
  ));
  mount('conversation.header.leading', {}, ({ studioSession, blank }) =>
    blank && !studio.groups ? (
      <div className="qc-studio qc-home-nav" />
    ) : (
      <Companion ctx={ctx} studio={studio} id={studioSession} />
    ),
  );
  mount('conversation.session.header.actions', { id: 'qc.more', order: 100 }, () => <ChatTools />);
  if (studio.groups) mount('conversation.session.header.utilities', { id: 'qc.studio', order: -19 },
    () => <PrivateTools studio={studio}/>);
  mount('conversation.session.header.utilities', { id: 'qc.tools', order: -21 }, () => (
    <div className="qc-studio qc-view-tools"><Tools studio={studio} /></div>
  ));
}
