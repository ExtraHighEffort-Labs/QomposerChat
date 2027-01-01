import { compactModel } from './composer-model.js';
import { groupProblem, memberModel, roster } from './group-view.js';
import { capabilities, manageable } from './session-actions.js';
import { useSessionActions } from './session-actions.jsx';
import { seatNumber } from './studio-floor.js';
import { appearance } from './studio-state.js';
import { Avatar, Glyph, useValue, useVisual } from './studio-shared.jsx';

// The shell's width, not the window's, so a docked editor or terminal counts.
// Keep this in step with the container query in editorial-rail.css.
const desktop = 900;
const none = [];
const providers = new Map([
  ['opencode-go', 'OpenCode'],
  ['deepseek-account', 'Account'],
  ['deepseek-official', 'API'],
]);
const plural = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');
const shortcut = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘K' : 'Ctrl K';

// Group members come first, in routing order. Desks outside the group keep
// their place in the rail, and are the whole list when the group is off.
function agentEntries(members, items) {
  const listed = new Set(members.map((member) => member.sessionId));
  return [
    ...roster(members, items).map((entry) => ({ ...entry, id: entry.member.sessionId })),
    ...items.filter((row) => !listed.has(row.id)).map((row) => ({ id: row.id, row, state: row.state })),
  ];
}

// A chosen route belongs to the member. Otherwise use the route the chat last
// reported. Read list metadata only and never open a history for a label.
function routeOf(ctx, studio, models, { id, member }) {
  const native = studio.model(id);
  const known = !!native && native !== 'Model unavailable';
  const model = member && (member.model || !known) ? memberModel(models, member) : known ? native : '';
  const list = ctx.sessions.list.getSnapshot();
  const selection = list.projectionsBySession?.[id]?.values?.modelSelection
    ?? list.byId[id]?.projectionValues?.modelSelection;
  const provider = member?.model ? member.provider : (selection?.lastUsed ?? selection?.next)?.provider;
  return {
    model: model === 'Default model' ? 'Default' : model,
    provider: typeof provider === 'string' ? providers.get(provider) ?? provider : '',
  };
}

function Project({ project, count, selected, direct, duplicate, place, open }) {
  const { total = 0, active = 0, waiting = 0, minions = 0, activeMinions = 0 } = count ?? {};
  const pose = waiting ? 1 : active || activeMinions ? 0 : 2;
  const returns = selected && direct;
  return (
    <li>
      <button
        type="button"
        className="qc-rail-project"
        aria-current={selected ? (direct ? 'true' : 'page') : undefined}
        title={returns ? 'Show ' + place.toLowerCase() + ' · ' + project.title : project.path || project.title}
        onClick={open}
      >
        <i className="qc-rail-dot" data-pose={pose} aria-hidden="true" />
        <span className="qc-rail-words">
          <strong><span>{project.title}</span></strong>
          {duplicate && project.path && (
            <small>{project.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')}</small>
          )}
          <small>
            {total ? plural(total, 'agent') : 'No agents'}
            {waiting ? <> · <b>{waiting} waiting</b></> : active ? ' · ' + active + ' active' : ''}
            {minions ? ' · ' + plural(minions, 'minion') : ''}
          </small>
        </span>
        {returns && <span className="qc-rail-return"><Glyph name="chat" />{place}</span>}
      </button>
    </li>
  );
}

function Agent({ ctx, studio, entry, models, grouped, lead, current, expanded, menuId, open, toggle }) {
  const { id, member, row, state } = entry;
  const pressed = React.useRef(false);
  const { pose, label } = appearance(state);
  const { model, provider } = routeOf(ctx, studio, models, entry);
  const handle = member && '@' + member.handle;
  const title = row?.title || member?.name || handle;
  const named = title.toLowerCase() !== member?.handle.toLowerCase() && title !== handle;
  const minions = row?.minions ?? none;
  const asking = minions.filter((child) => child.pending).length;
  const alert = pose === 1 || pose === 3;
  const route = [model && compactModel(model), provider].filter(Boolean).join(' · ');
  const about = [
    named && title, handle, lead && 'Project lead', member?.role, model, provider, label,
    minions.length > 0 && plural(minions.length, 'minion') + (asking ? ', ' + asking + ' waiting' : ''),
    grouped && !member && 'Not in group chat',
  ].filter(Boolean).join(' · ');
  const actions = !!member || manageable(row);
  function context(e) {
    // Touch uses the visible button. A long press ends with a release that
    // would dismiss the menu again.
    if (e.nativeEvent.pointerType === 'touch') return;
    e.preventDefault();
    const opener = e.currentTarget.querySelector('.qc-group-open');
    const box = opener.getBoundingClientRect();
    // The keyboard's menu key may have no pointer position.
    const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + 12, y: box.bottom };
    const show = () => toggle({ id, opener, point });
    // macOS and Linux send this on press, and the release dismisses popovers.
    if (e.buttons) window.addEventListener('pointerup', () => setTimeout(show), { once: true });
    else show();
  }
  return (
    <li
      className={member ? 'qc-group-member' : 'qc-rail-desk'}
      data-session-id={id}
      data-pose={pose}
      data-lead={lead || undefined}
      data-current={current || undefined}
      onContextMenu={actions ? context : undefined}
    >
      <button
        type="button"
        className="qc-group-open"
        aria-current={current ? 'page' : undefined}
        title={about}
        aria-label={(row?.canOpen ? 'Chat with ' : 'Find in Agents: ') + about}
        onClick={open}
      >
        {member ? <span className="qc-agent-mark" aria-hidden="true">
          <Avatar id={id} state={state} seat={seatNumber(entry.index??0)} />
          <i className="qc-rail-dot" data-pose={pose}/>
        </span> : <i className="qc-rail-dot" data-pose={pose} aria-hidden="true"/>}
        <span className="qc-rail-words">
          <strong>
            <span>{handle || title}</span>
            {named && handle && <span className="oc-sr">{title}</span>}
            {lead && <Glyph name="crown" />}
          </strong>
          <small className="qc-rail-route">
            {alert && <b>{label}</b>}
            {alert && route && ' · '}
            {route || (!alert && label)}
          </small>
        </span>
        {minions.length > 0 && (
          <span className="qc-helpers" aria-hidden="true"
            data-state={asking ? 'waiting' : minions.some((child) => child.state === 'running') ? 'active' : undefined}>
            +{minions.length}
          </span>
        )}
      </button>
      {actions && (
        // An input keeps this control distinct from the row's open button.
        <input
          type="button"
          className="sa-trigger"
          value="⋯"
          title="Agent actions"
          aria-label={'Actions for ' + title}
          aria-expanded={expanded}
          aria-controls={expanded ? menuId : undefined}
          // Pressing outside dismisses the menu before the click arrives.
          onPointerDown={() => { pressed.current = expanded; }}
          onClick={(e) => toggle((e.detail ? pressed.current : expanded) ? null : { id, opener: e.currentTarget })}
        />
      )}
    </li>
  );
}

// One popover serves the trigger and the context menu. It stays current when
// the agent starts, stops or leaves the project.
function AgentMenu({ ctx, id, menu, entry, edit, makeLead, actions, closed }) {
  const ref = React.useRef(null);
  const { opener, point, turn } = menu;
  const { member, row } = entry;
  useValue(ctx.workspaces.list);
  useValue(ctx.uiSession.sessionStatus);
  React.useLayoutEffect(() => {
    const el = ref.current;
    const hide = () => el.hidePopover();
    const done = () => closed(turn);
    const toggled = (e) => { if (e.newState === 'closed') done(); };
    // A busy feed scrolls by itself. Only follow the list that owns this row.
    const scrolled = (e) => { if (e.target.contains(opener)) hide(); };
    opener.focus({ preventScroll: true });
    el.addEventListener('toggle', toggled);
    el.showPopover(point ? undefined : { source: opener });
    const box = opener.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = el;
    const left = point ? point.x : box.right - width;
    const below = point ? point.y : box.bottom + 4;
    const above = (point ? point.y : box.top - 4) - height;
    el.style.left = Math.max(8, Math.min(innerWidth - width - 8, left)) + 'px';
    el.style.top = (below + height <= innerHeight - 8 ? below : Math.max(8, above)) + 'px';
    el.querySelector('button:enabled')?.focus({ preventScroll: true });
    window.addEventListener('resize', hide);
    document.addEventListener('scroll', scrolled, true);
    return () => {
      el.removeEventListener('toggle', toggled);
      window.removeEventListener('resize', hide);
      document.removeEventListener('scroll', scrolled, true);
      done();
    };
  }, []);
  function keydown(e) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const buttons = [...ref.current.querySelectorAll('button:enabled')];
    if (!buttons.length || !(step || e.key === 'Home' || e.key === 'End')) return;
    e.preventDefault();
    const at = buttons.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length;
    buttons[next].focus();
  }
  const run = (fn) => () => { ref.current.hidePopover(); fn(); };
  const { archived, busy, move, remove } = row ? capabilities(ctx, row) : {};
  return (
    <div
      ref={ref}
      id={id}
      popover="auto"
      role="group"
      className="sa-menu qc-rail-menu"
      aria-label={'Actions for ' + (row?.title || '@' + member.handle)}
      onKeyDown={keydown}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.hidePopover();
      }}
    >
      {member && <button type="button" onClick={run(() => edit(member))}>Edit agent</button>}
      {makeLead && <button type="button" onClick={run(() => makeLead(member))}>Make project lead</button>}
      {move && (
        <button type="button" disabled={busy && !archived} onClick={run(() => actions.archive(row, !archived, opener))}>
          {archived ? 'Restore' : 'Archive'}
        </button>
      )}
      {remove && (
        <button type="button" className="sa-danger" disabled={busy} onClick={run(() => actions.ask(row, opener))}>
          Delete…
        </button>
      )}
      {move && busy && <p>Stop this agent or answer its request first.</p>}
      {!member && !move && <p>This device can’t change this chat.</p>}
    </div>
  );
}

// Mounted per project, so an open menu or a late reply never crosses over.
function Agents({ ctx, studio, items, group, grouped, active, direct, canCreate, actions, modal,
  enter, showAgents, showMember }) {
  const snapshot = grouped ? group.snapshot : undefined;
  const members = snapshot?.members ?? none, models = snapshot?.models ?? none;
  const lead = members.find((member) => member.sessionId === snapshot.leadSessionId) ?? members[0];
  const entries = React.useMemo(() => agentEntries(members, items), [members, items]);
  const [menu, setMenu] = React.useState(null);
  const [notice, setNotice] = React.useState('');
  const turn = React.useRef(0), live = React.useRef(false), switching = React.useRef(false);
  const heading = React.useId(), menuId = React.useId();
  React.useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const toggle = (next) => setMenu(next && { ...next, turn: ++turn.current });
  const closed = (value) => setMenu((now) => (now?.turn === value ? null : now));
  const shown = menu && entries.find((entry) => entry.id === menu.id);
  // A toast behind a modal drawer can't be read.
  function notify(text, success) {
    if (!live.current) return;
    if (modal) setNotice(text);
    else ctx.contextMenus.notify(text, success);
  }
  async function makeLead(member) {
    if (switching.current) return;
    switching.current = true;
    setNotice('');
    try {
      await group.act({ action: 'lead', sessionId: member.sessionId, routing: snapshot.routing });
      notify('@' + member.handle + ' is now the project lead.', true);
    } catch (cause) {
      if (['stale', 'no_members', 'routing_changed'].includes(cause?.code)) group.refresh();
      notify(groupProblem(cause, 'Could not change the project lead. Try again.'), false);
    } finally {
      switching.current = false;
    }
  }
  const waiting = entries.filter(({ state }) => appearance(state).pose === 1).length;
  const problem = grouped && group.error
    ? groupProblem(group.error, snapshot ? 'Live updates are paused.' : 'Could not load the group.') : '';
  return (
    <section className="qc-rail-section qc-rail-agents" aria-labelledby={heading}>
      <div className="qc-rail-head">
        <h2 id={heading}>
          <button
            type="button"
            className="qc-group-agents"
            data-alert={waiting > 0}
            title="All agents and archived chats"
            aria-haspopup="dialog"
            aria-label={'Agents, ' + entries.length + (waiting ? ', ' + waiting + ' waiting' : '')}
            onClick={showAgents}
          >
            <span>Agents</span>
            <b>{entries.length}</b>
            <Glyph name="next" />
          </button>
        </h2>
        {canCreate && snapshot && (
          <button type="button" className="qc-group-add" aria-label="Add agent" title="Add agent"
            aria-haspopup="dialog" onClick={() => showMember(null)}>
            <Glyph name="add" />
            <span>Add</span>
          </button>
        )}
      </div>
      {problem && (
        <p className="qc-rail-note" data-problem="true" role="status">
          {problem} <button type="button" disabled={group.pending} onClick={() => group.refresh()}>Retry</button>
        </p>
      )}
      <p className="qc-rail-note" role="status">{notice || actions.message}</p>
      {entries.length > 0 ? (
        <ul className="qc-group-roster" aria-labelledby={heading}>
          {entries.map((entry) => (
            <Agent
              key={entry.id}
              ctx={ctx}
              studio={studio}
              entry={entry}
              models={models}
              grouped={!!snapshot}
              lead={!!lead && entry.member === lead}
              current={direct && (entry.id === active || !!entry.row?.minions?.some((child) => child.id === active))}
              expanded={menu?.id === entry.id}
              menuId={menuId}
              open={() => (entry.row?.canOpen ? enter(entry.row) : showAgents())}
              toggle={toggle}
            />
          ))}
        </ul>
      ) : (
        !problem && (
          <p className="qc-rail-note">
            {grouped && !snapshot ? 'Loading agents…'
              : canCreate && snapshot ? 'Add an agent to start a group conversation.' : 'No agents yet.'}
          </p>
        )
      )}
      {shown && (
        <AgentMenu
          key={menu.turn}
          ctx={ctx}
          id={menuId}
          menu={menu}
          entry={shown}
          edit={showMember}
          makeLead={shown.member && shown.member !== lead ? makeLead : undefined}
          actions={actions}
          closed={closed}
        />
      )}
    </section>
  );
}

// Only mounted while open, so the page never holds two rails.
function Drawer({ close, children }) {
  const ref = React.useRef(null), latest = React.useRef(close);
  latest.current = close;
  React.useLayoutEffect(() => {
    const el = ref.current, shell = el.closest('.qc-shell') ?? document.documentElement;
    // The rail itself is back once there is room for it.
    const observer = new ResizeObserver(() => { if (shell.clientWidth >= desktop) latest.current(); });
    el.showModal();
    el.querySelector('.qc-rail-close').focus({ preventScroll: true });
    observer.observe(shell);
    return () => {
      observer.disconnect();
      el.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="qc-rail-drawer"
      aria-label="Projects and agents"
      closedby="any"
      onClose={(e) => { if (e.target === e.currentTarget) close(); }}
      // Older browsers ignore closedby. The rail covers the dialog's own box.
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      {children}
    </dialog>
  );
}

function Rail({ ctx, studio, projects, chosen, stats, items = none, group, enter, choose, mayAdd, canCreate,
  showNew, showAgents, showMember, nav, quick, active, direct = false, back, modal, leave }) {
  const { paused } = useVisual(studio);
  useValue(ctx.sessions.list);
  const actions = useSessionActions(ctx, group?.refresh);
  const heading = React.useId();
  const spaces = projects?.items ?? none;
  const key = chosen?.workspaceId;
  const grouped = !!studio.groups && !!key && !!group && !['stale', 'forbidden'].includes(group.error?.code);
  const titles = new Set(), duplicates = new Set();
  for (const { title } of spaces) {
    if (titles.has(title)) duplicates.add(title);
    titles.add(title);
  }
  // Close first, so focus returns to the opener before another dialog takes it.
  const go = (fn) => (...args) => { leave(); fn(...args); };
  const Frame = modal ? 'div' : 'aside';
  return (
    <>
      <Frame className="qc-studio qc-rail" data-still={paused} aria-label={modal ? undefined : 'Projects and agents'}>
        <div className="qc-rail-top">
          <div className="qc-wordmark"><strong>Qomposer</strong>Chat</div>
          <button type="button" className="qc-rail-quick" aria-label="Quick switch" title={'Quick switch (' + shortcut + ')'}
            aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k" onClick={go(() => quick())}>
            <Glyph name="search" />
            <kbd>{shortcut}</kbd>
          </button>
          {modal && (
            <button type="button" className="qc-rail-close" aria-label="Close menu" title="Close menu" onClick={() => leave()}>
              <Glyph name="close" />
            </button>
          )}
        </div>
        <section className="qc-rail-section qc-rail-spaces" aria-labelledby={heading}>
          <div className="qc-rail-head">
            <h2 id={heading}>Projects</h2>
            {mayAdd && (
              <button type="button" className="qc-add" aria-label="New project" title="New project"
                aria-haspopup="dialog" onClick={go(() => showNew())}>
                <Glyph name="add" />
                <span>New</span>
              </button>
            )}
          </div>
          {spaces.length > 0 ? (
            <ul className="qc-projects" aria-labelledby={heading}>
              {spaces.map((project) => {
                const selected = project.workspaceId === key;
                return (
                  <Project
                    key={project.workspaceId}
                    project={project}
                    count={stats?.get(project.workspaceId)}
                    selected={selected}
                    direct={direct}
                    duplicate={duplicates.has(project.title)}
                    place={studio.groups ? 'Group' : 'Room'}
                    open={go(() => (selected && direct ? back?.() : choose(project.workspaceId)))}
                  />
                );
              })}
            </ul>
          ) : <p className="qc-rail-note">No projects yet.</p>}
        </section>
        {(chosen || items.length > 0) && (
          <Agents
            key={key ?? ''}
            ctx={ctx}
            studio={studio}
            items={items}
            group={group}
            grouped={grouped}
            active={active}
            direct={direct}
            canCreate={canCreate}
            actions={actions}
            modal={modal}
            enter={go(enter)}
            showAgents={go(() => showAgents())}
            showMember={go(showMember)}
          />
        )}
        {nav && (
          <div className="qc-rail-foot" onClick={(e) => { if (e.target.closest('button,a')) leave(); }}>{nav}</div>
        )}
      </Frame>
      {/* Outside the rail, which hides in a narrow shell and would hide an open confirmation. */}
      {actions.dialog}
    </>
  );
}

const stay = () => {};

// The same rail on every surface. Below the desktop breakpoint the owner opens
// it as a drawer, and any navigation closes it again.
export function WorkspaceRail({ drawer = false, closeDrawer = stay, ...props }) {
  return drawer
    ? <Drawer close={closeDrawer}><Rail {...props} modal leave={closeDrawer} /></Drawer>
    : <Rail {...props} modal={false} leave={stay} />;
}
