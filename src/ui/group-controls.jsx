import { compactModel } from './composer-model.js';
import { findModel, groupProblem, memberInput } from './group-view.js';
import { labLogo } from './lab-logos.js';
import { matches } from './sessions.js';
import { describeModel } from './studio-picker.js';
import { useValue } from './studio-shared.jsx';
import { contextUse, modelUse, tokens, tokenUse } from './thread-details.js';

// Every control here reads and changes one recipient's own session. Nothing
// reads or writes the owner's default model, and nothing is sent to a chat.
const none = Object.freeze({}), noModels = [];
const searchFrom = 8;

const paths = {
  'read-only': 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8ZM10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  'workspace-write': 'm3 13 .7-2.9 7-7a1.3 1.3 0 0 1 1.9 0l.3.3a1.3 1.3 0 0 1 0 1.9l-7 7L3 13Zm6.3-8.5 2.2 2.2',
  'danger-full-access': 'M8 2 14.5 13.5h-13L8 2Zm0 4.5v3M8 11.6v.1',
  auto: 'M8 1.8 13 3.6v4c0 3.2-2 5.4-5 6.6-3-1.2-5-3.4-5-6.6v-4L8 1.8ZM5.8 8l1.6 1.6 2.9-3.2',
  access: 'M8 1.8 13 3.6v4c0 3.2-2 5.4-5 6.6-3-1.2-5-3.4-5-6.6v-4L8 1.8Z',
  agents: 'M5.8 7.3a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4ZM1.8 13c0-4.6 8-4.6 8 0M11 7.1a1.9 1.9 0 1 0-.6-3.7M11.5 9.3c1.7.2 2.7 1.4 2.7 3.2',
  model: 'M8 2.5 13 5.25v5.5L8 13.5l-5-2.75v-5.5L8 2.5ZM3 5.25 8 8l5-2.75M8 8v5.5',
  search: 'M11 7A4 4 0 1 1 3 7a4 4 0 0 1 8 0Zm-1 3 3.5 3.5',
  check: 'm3.5 8.5 3 3 6-7',
  down: 'm4.5 6.5 3.5 3.5 3.5-3.5',
  next: 'm6.5 4.5 3.5 3.5-3.5 3.5',
};
function Line({ name }) {
  return (
    <svg className={'gc-icon gc-icon-' + name} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
  );
}

function Logo({ name, id }) {
  const logo = labLogo(name) ?? labLogo(id);
  return (
    <span className="gc-logo" aria-hidden="true" style={logo ? { '--gc-lab': logo.color } : undefined}>
      {logo ? <svg viewBox={logo.viewBox} fill="currentColor"><path fillRule="evenodd" d={logo.path} /></svg> : <Line name="model" />}
    </span>
  );
}

// Names match the native access menu. The short form is for the closed control.
const modes = {
  'read-only': ['Read Only', 'Read only', 'Can read the project. Asks before doing more.'],
  'workspace-write': ['Workspace Write', 'Write access', 'Can edit files in the project folder. Asks before going further.'],
  'danger-full-access': ['Full access', 'Full access', 'No sandbox and no approval prompts.'],
  auto: ['Auto review', 'Auto review', 'Experimental. Runs without a sandbox after a model reviews each tool call.'],
  custom: ['Custom', 'Custom', 'This agent’s sandbox and approval settings don’t match a preset.'],
};
export function accessMode(value) {
  if (typeof value !== 'string' || !value) return null;
  const known = Object.hasOwn(modes, value) ? modes[value] : null;
  const name = known?.[0] ?? value.split('-').map((word) => word.slice(0, 1).toUpperCase() + word.slice(1)).join(' ');
  return { value, name, short: known?.[1] ?? name, detail: known?.[2] ?? '', icon: Object.hasOwn(paths, value) ? value : 'access',
    open: value === 'danger-full-access' || value === 'auto' };
}

const routes = {
  'deepseek-account': ['DeepSeek Account', 'Account'],
  'deepseek-official': ['DeepSeek API', 'API'],
  'opencode-go': ['OpenCode Go', 'OpenCode'],
};
const routeName = (provider, short) => (Object.hasOwn(routes, provider ?? '') ? routes[provider][short ? 1 : 0] : provider) ?? '';
const effortName = (effort) => effort ? effort[0].toUpperCase() + effort.slice(1) : 'Default';
const shortModel = (name) => compactModel(describeModel(name).name);

// Read only what the host already published. Never retain another session.
export function readSession(list, id) {
  return list.projectionsBySession?.[id]?.values ?? list.byId?.[id]?.projectionValues ?? none;
}

// The chat is the truth. The group record only says what was last set here.
export function liveModel(member, values) {
  const picked = values.modelSelection?.next ?? values.modelSelection?.lastUsed;
  if (picked?.provider && picked.model)
    return { provider: picked.provider, model: picked.model, effort: picked.reasoningEffort ?? null };
  return member.model ? { provider: member.provider ?? null, model: member.model, effort: member.effort ?? null } : null;
}
const sameRoute = (a, b) => !!a && !!b && a.model === b.model && (a.provider ?? null) === (b.provider ?? null);

// The host compares an edit with the saved group record, then applies the
// difference to the chat. After a private model change the two disagree, and
// an edit matching the old record would do nothing or change the wrong model.
export function reaches(member, live, next, efforts = []) {
  const route = (next.provider ?? null) !== (member.provider ?? null) || (next.model ?? null) !== (member.model ?? null);
  const effort = (next.effort ?? null) !== (member.effort ?? null);
  if (!next.model) return route;
  if (!route) return sameRoute(live, next) && (effort || live.effort === next.effort);
  const inherited = !effort && efforts.includes(live?.effort) ? live.effort : null;
  return (next.effort ?? inherited) === next.effort;
}

const fail = (code) => { throw Object.assign(Error('Agent not changed'), { code }); };
const fields = ['handle', 'name', 'role', 'provider', 'model', 'effort'];
// An edit carries every field. Check the latest roster first, so changing a
// model here can't undo a rename or a model picked in another window.
export async function changeModel({ ctx, group, member, next }) {
  const snapshot = await group.refresh();
  if (!snapshot) fail('unavailable');
  const now = snapshot.members.find((item) => item.sessionId === member.sessionId);
  if (!now || fields.some((key) => (now[key] ?? null) !== (member[key] ?? null))) fail('stale');
  if (now.status === 'running') fail('agent_busy');
  const entry = next.model ? findModel(snapshot.models ?? noModels, next) : null;
  if (next.model && (!entry || (next.effort && !entry.efforts.includes(next.effort)))) fail('invalid_model');
  const live = liveModel(now, readSession(ctx.sessions.list.getSnapshot(), now.sessionId));
  if (!reaches(now, live, next, entry?.efforts)) fail('stale');
  try {
    await group.act({ action: 'update', sessionId: now.sessionId,
      ...memberInput({ handle: now.handle, name: now.name ?? now.handle, role: now.role ?? '', ...next }) });
  } catch (cause) {
    // A stale reply clears the roster. Load it again without repeating the edit.
    if (cause?.code === 'stale') await group.refresh();
    throw cause;
  }
}

const idle = Object.freeze({ pending: null, error: '', saved: false });
function useChange(apply, handle) {
  const [state, set] = React.useState(idle);
  const lock = React.useRef(false), live = React.useRef(false);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  async function run(next) {
    if (lock.current) return;
    lock.current = true;
    set({ ...idle, pending: next });
    let result;
    try {
      await apply(next);
      result = { ...idle, saved: true };
    } catch (cause) {
      result = { ...idle, error: cause?.code === 'agent_busy' ? '@' + handle + ' just started working. Try again when it finishes.'
        : groupProblem(cause, 'Couldn’t confirm the change. Check this agent’s model before trying again.') };
    }
    lock.current = false;
    if (live.current) set(result);
  }
  return { ...state, run, clear: () => { if (!lock.current) set(idle); } };
}

// The panel joins the top layer, so the chat can't clip it. It stays inside
// this tree and keeps the studio's colors, sizes and container queries.
function Panel({ id, anchor, trigger, title, handle, closed, children }) {
  const ref = React.useRef(null), done = React.useRef(closed);
  done.current = closed;
  React.useLayoutEffect(() => {
    const panel = ref.current;
    const toggled = (e) => { if (e.newState === 'closed') done.current(); };
    panel.addEventListener('toggle', toggled);
    panel.showPopover({ source: trigger.current });
    const first = panel.querySelector('[data-first]') ?? panel;
    first.focus({ preventScroll: true });
    first.scrollIntoView?.({ block: 'nearest' });
    return () => panel.removeEventListener('toggle', toggled);
  }, []);
  return (
    <div ref={ref} id={id} popover="auto" role="dialog" aria-labelledby={id + '-title'} tabIndex={-1}
      className="gc-panel" style={{ positionAnchor: anchor }}>
      <h3 id={id + '-title'}>{title} <span>@{handle}</span></h3>
      {children(() => ref.current?.hidePopover())}
    </div>
  );
}

function Control({ kind, label, hint, title, handle, face, closed, children, ...data }) {
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef(null), pressed = React.useRef(false);
  const id = 'gc-' + React.useId().replace(/[^\w-]/g, ''), anchor = '--' + id;
  return (
    <>
      <button type="button" ref={trigger} className={'gc-control gc-' + kind} style={{ anchorName: anchor }}
        aria-label={label} title={hint} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} {...data}
        // A press outside closes the panel before the click arrives.
        onPointerDown={() => { pressed.current = open; }}
        onClick={(e) => setOpen(!(e.detail ? pressed.current : open))}>
        {face}
      </button>
      {open && (
        <Panel id={id} anchor={anchor} trigger={trigger} title={title} handle={handle}
          closed={() => { setOpen(false); closed?.(); }}>{children}</Panel>
      )}
    </>
  );
}

function OpenChat({ handle, run, first }) {
  return (
    <button type="button" className="gc-link" data-first={first ? '' : undefined} onClick={run}>
      Open @{handle}’s chat<Line name="next" />
    </button>
  );
}

// Acquire the exact recipient only while the owner is using the native
// session menu. Never look up the last foreground chat for a group command.
// Unmounting (including a change of recipients) releases the reference.
function SessionAccess({ctx, member, mode, openChat, permission}) {
  const [state, change] = React.useState(null);
  const button = React.useRef(null), restore = React.useRef(false);
  const id = member.sessionId;
  const acquired = !!state && !state.failed;
  const close = React.useCallback((failed=false) => {
    restore.current = true;
    change(failed ? {failed:true} : null);
  }, []);
  React.useLayoutEffect(() => {
    if (!acquired) {
      if (restore.current) button.current?.focus({preventScroll:true});
      restore.current = false;
      return;
    }
    let reference, disposed = false;
    const signal = new AbortController();
    const cancel = e => {
      if (e.key==='Escape' && !e.isComposing) close();
    };
    const leave = e => { if (!button.current?.contains(e.target)) close(); };
    function stopWaiting() {
      document.removeEventListener('keydown',cancel);
      document.removeEventListener('pointerdown',leave);
    }
    try {
      document.addEventListener('keydown',cancel);
      document.addEventListener('pointerdown',leave);
      reference = ctx.sessions.retain(id,{source:'qcGroupAccess',signal:signal.signal});
      reference.ready.then(binding=>{
        if (disposed) return;
        stopWaiting();
        if (reference.sessionId !== id || ctx.sessions.binding(id)!==binding ||
            !ctx.slots.entries('qc.group.permission').length) return close(true);
        change({reference});
      }).catch(()=>{ if (!disposed) close(true); });
    } catch { close(true); }
    return () => {
      disposed = true;
      stopWaiting();
      signal.abort();
      reference?.release();
    };
  },[acquired,ctx,id,close]);
  if (state?.failed) return <Access member={member} mode={mode} openChat={openChat}/>;
  if (state?.reference) {
    const {SessionProvider,renderSlot} = permission;
    return <SessionProvider session={state.reference}>
      {renderSlot('qc.group.permission',{locked:member.status==='running',groupClose:close})}
    </SessionProvider>;
  }
  return <button className="gc-control gc-access" type="button" ref={button}
      aria-label={'Access for @'+member.handle+': '+(mode?.name??'Choose access')}
      title={'@'+member.handle+' · '+(mode?.name??'Choose access')} aria-haspopup="menu"
      aria-busy={acquired} disabled={member.status==='running'} data-open={mode?.open || undefined}
      onClick={()=>acquired?close():change({loading:true})}>
    <Line name={mode?.icon??'access'}/><span className="gc-label">{acquired?'Opening…':mode?.short??'Access'}</span><Line name="down"/>
  </button>;
}

// A host without a permission catalog still has a route into the native chat.
function Access({ member, mode, openChat }) {
  const { handle } = member;
  const face = <><Line name={mode?.icon ?? 'access'} /><span className="gc-label">{mode?.short ?? 'Access'}</span><Line name="down" /></>;
  return (
    <Control kind="access" title="Access" handle={handle} face={face} data-open={mode?.open || undefined}
      label={'Access for @' + handle + ': ' + (mode?.name ?? 'not reported')}
      hint={'@' + handle + ' · ' + (mode?.name ?? 'Access not reported')}>
      {(hide) => (
        <>
          <div className="gc-mode" data-open={mode?.open || undefined}>
            <Line name={mode?.icon ?? 'access'} />
            <p><strong>{mode?.name ?? 'Not reported'}</strong>{mode ? mode.detail : 'This agent’s access isn’t available yet.'}</p>
          </div>
          <p className="gc-note">To change it, open @{handle}’s chat and use the access menu by the message box.
            Full access and Auto review ask you to confirm there.</p>
          <OpenChat first handle={handle} run={() => { hide(); openChat(); }} />
        </>
      )}
    </Control>
  );
}

function ModelPanel({ member, live, models, change, openChat }) {
  const { handle } = member;
  const [query, search] = React.useState(''), [spot, setSpot] = React.useState(null);
  const working = member.status === 'running';
  const entry = live && findModel(models, live);
  const keyOf = (item) => JSON.stringify([item.provider ?? null, item.model]);
  const busy = working || !!change.pending;
  const choices = models.filter((item) => matches([item.label, item.model, routeName(item.provider)].join(' '), query));
  const groups = [...Map.groupBy(choices, (item) => item.provider)];
  // Keep this agent's effort when the new model offers it.
  const pick = (item) => ({ provider: item.provider, model: item.model, effort: item.efforts.includes(live?.effort) ? live.effort : null });
  const isLive = (item) => sameRoute(live, item);
  const may = (next, efforts) => reaches(member, live, next, efforts);
  const reset = { provider: null, model: null, effort: null };
  const stop = [...choices.map(keyOf), ''];
  const tab = stop.includes(spot) ? spot : live && stop.includes(keyOf(live)) ? keyOf(live) : stop[0];
  const efforts = entry ? [null, ...entry.efforts].filter((effort) =>
    effort !== null || live.effort === null || may({ ...live, effort }, entry.efforts)) : [];
  const blocked = choices.some((item) => !isLive(item) && !may(pick(item), item.efforts)) ||
    efforts.some((effort) => effort !== live.effort && !may({ ...live, effort }, entry.efforts));
  function move(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...e.currentTarget.querySelectorAll('input,[role="option"]')];
    const next = all[all.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)];
    e.preventDefault();
    next?.focus();
  }
  function option(next, key, name, { full, detail, selected, allowed, logo }) {
    const pending = change.pending && !selected && keyOf(change.pending) === keyOf(next);
    return (
      <button type="button" role="option" key={key} className="gc-option" title={full} aria-selected={selected}
        aria-disabled={busy || !allowed || undefined} tabIndex={tab === key ? 0 : -1} data-first={focusList && tab === key ? '' : undefined}
        onFocus={() => setSpot(key)} onClick={() => { if (!busy && allowed && !selected) change.run(next); }}>
        {logo}
        <span className="gc-copy"><strong>{name}</strong>{detail && <small>{detail}</small>}</span>
        {selected ? <Line name="check" /> : pending && <span className="gc-wait" aria-hidden="true" />}
      </button>
    );
  }
  const searchable = models.length > searchFrom;
  // Focusing a field opens the keyboard on a phone. Start on the list there.
  const focusList = !searchable || !globalThis.matchMedia?.('(pointer:fine)').matches;
  return (
    <>
      <p className="gc-note">Only @{handle} changes. Your default model stays the same.</p>
      {efforts.length > 1 && (
        <div className="gc-efforts" role="group" aria-label={'Effort for @' + handle}>
          <span aria-hidden="true">Effort</span>
          {efforts.map((effort) => {
            const allowed = may({ ...live, effort }, entry.efforts), selected = live.effort === effort;
            return (
              <button type="button" key={effort ?? ''} aria-pressed={selected} aria-disabled={busy || (!allowed && !selected) || undefined}
                onClick={() => { if (!busy && allowed && !selected) change.run({ ...live, effort }); }}>{effortName(effort)}</button>
            );
          })}
        </div>
      )}
      {live && !entry && <p className="gc-note">Now using {live.model}, which isn’t in this list.</p>}
      <div className="gc-browse" onKeyDown={move}>
        {searchable && (
          <label className="gc-search">
            <Line name="search" />
            {/* An empty form owner and this Enter guard keep a search from sending the draft. */}
            <input type="search" name="group-model" form="" placeholder="Search models or providers" autoComplete="off"
              aria-label="Search models or providers" data-first={focusList ? undefined : ''} value={query}
              onChange={(e) => search(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
          </label>
        )}
        <div className="gc-models" role="listbox" aria-label={'Model for @' + handle}>
          {groups.map(([provider, items]) => (
            <div role="group" key={provider} aria-label={routeName(provider)}>
              <span className="gc-route" aria-hidden="true">{routeName(provider)}</span>
              {items.map((item) => option(pick(item), keyOf(item), item.label, {
                full: item.label + ' · ' + item.model + ' · ' + routeName(provider), selected: isLive(item),
                detail: items.some((other) => other !== item && other.label === item.label) ? item.model : '',
                allowed: may(pick(item), item.efforts), logo: <Logo name={item.label} id={item.model} />,
              }))}
            </div>
          ))}
          {member.model && !query.trim() && option(reset, '', 'Use my default model', {
            detail: 'Clears the model set for @' + handle, selected: false, allowed: true, logo: <Logo />,
          })}
        </div>
        {!choices.length && <p className="gc-note" role="status">{models.length ? 'No matching models.' : 'No models are available here. Open the chat to choose one.'}</p>}
      </div>
      {working && <p className="gc-note" role="status">@{handle} is working. You can change its model when it finishes.</p>}
      {change.error && <p className="gc-problem" role="alert">{change.error}</p>}
      <p className="gc-sr" role="status">{change.pending ? 'Saving…' : change.saved ? 'Saved for @' + handle + '.' : ''}</p>
      {(blocked || !models.length) && (
        <>
          {blocked && <p className="gc-note">@{handle}’s model was changed in its own chat, so dimmed choices can only be picked there.</p>}
          <OpenChat handle={handle} run={openChat} />
        </>
      )}
    </>
  );
}

function Model({ ctx, group, member, values, openChat }) {
  const { handle } = member, models = group.snapshot?.models ?? noModels;
  const change = useChange((next) => changeModel({ ctx, group, member, next }), handle);
  const live = liveModel(member, values);
  const full = live ? findModel(models, live)?.label ?? live.model : 'Default model';
  const about = [full, live?.effort && effortName(live.effort) + ' effort', routeName(live?.provider)].filter(Boolean).join(' · ');
  const face = (
    <>
      <Logo name={full} id={live?.model} />
      <span className="gc-label gc-name">{live ? shortModel(full) : 'Default model'}</span>
      {live?.effort && <span className="gc-effort">· {effortName(live.effort)}</span>}
      {live?.provider && <span className="gc-badge">{routeName(live.provider, true)}</span>}
      <Line name="down" />
    </>
  );
  return (
    <Control kind="model" title="Model" handle={handle} face={face} closed={() => { if (change.saved) change.clear(); }}
      data-busy={!!change.pending || undefined} data-problem={!!change.error || undefined} hint={'@' + handle + ' · ' + about}
      label={'Model for @' + handle + ': ' + about + (change.pending ? ', saving' : change.error ? ', last change not confirmed' : '')}>
      {(hide) => <ModelPanel member={member} live={live} models={models} change={change} openChat={() => { hide(); openChat(); }} />}
    </Control>
  );
}

const level = (percent) => percent >= 90 ? 'high' : percent >= 75 ? 'warm' : undefined;
function UsagePanel({ ctx, member, values, context, details, openChat }) {
  const { list } = ctx.sessions, id = member.sessionId;
  const state = useValue(list, () => list.getSnapshot().projectionsBySession?.[id]?.state);
  const usage = tokenUse(values.tokenUsage), speed = modelUse(null, values.sessionStats)?.speed;
  // The list leaves context size out for an agent that isn't loaded. Opening
  // this panel reads it once, without waking the agent or joining its chat.
  const read = () => { Promise.resolve(ctx.sessions.refreshProjections?.(id)).catch(() => {}); };
  const missing = !values.contextPressure;
  const reading = state === 'loading' || (missing && !!ctx.sessions.refreshProjections && (!state || state === 'idle'));
  React.useEffect(() => { if (missing) read(); }, [id]);
  const figures = [
    usage && ['Input', tokens(usage.input), usage.input.toLocaleString() + ' tokens that were not cached'],
    usage && ['Output', tokens(usage.output), usage.output.toLocaleString() + ' tokens'],
    usage && ['Cached', tokens(usage.cached), usage.cached.toLocaleString() + ' tokens read from cache'],
    usage?.written > 0 && ['Cache write', tokens(usage.written), usage.written.toLocaleString() + ' tokens'],
    usage?.hit && ['Cache hit', usage.hit, 'Share of prompt tokens read from cache'],
    speed && ['Speed', speed, 'Average output speed'],
  ].filter(Boolean);
  return (
    <>
      {context ? (
        <>
          <p className="gc-reading"><strong>{context.percent}% used</strong><span>~{tokens(context.used)} of {tokens(context.size)}</span></p>
          <div className="gc-bar" role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={context.percent}
            data-level={level(context.percent)}><i style={{ width: context.percent + '%' }} /></div>
        </>
      ) : (
        <p className="gc-note" role="status">
          {reading ? 'Reading context…'
            : state === 'error' ? <>Couldn’t read this agent’s context. <button type="button" className="gc-retry" onClick={read}>Retry</button></>
            : state === 'migration-required' ? 'Open this chat once to update its context reading.'
            : usage ? 'Context size isn’t reported for this model.' : 'No usage yet. It appears after this agent’s first reply.'}
        </p>
      )}
      {figures.length > 0 && (
        <>
          <dl className="gc-figures">{figures.map(([name, value, about]) => (
            <div key={name} title={about}><dt>{name}</dt><dd>{value}</dd></div>
          ))}</dl>
          <p className="gc-note">Totals for @{member.handle}’s whole chat, including private turns.</p>
        </>
      )}
      {state === 'migration-required' && !context && <OpenChat handle={member.handle} run={openChat} />}
      {details && <button type="button" className="gc-link" onClick={details}>Thread details<Line name="next" /></button>}
    </>
  );
}

function Usage({ ctx, member, values, onDetails, openChat }) {
  const { handle } = member, context = contextUse(values.contextPressure);
  const text = context ? context.percent + '% used' : 'no reading yet';
  const face = (
    <>
      <svg className="gc-ring" width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        {context && <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={context.percent + ' 100'} transform="rotate(-90 8 8)" />}
      </svg>
      <span className="gc-percent">{context ? context.percent + '%' : '–'}</span>
    </>
  );
  return (
    <Control kind="usage" title="Context and usage" handle={handle} face={face} data-level={context ? level(context.percent) : undefined}
      label={'Context for @' + handle + ': ' + text} hint={'@' + handle + ' · Context ' + text}>
      {(hide) => <UsagePanel ctx={ctx} member={member} values={values} context={context}
        openChat={() => { hide(); openChat(); }} details={onDetails && (() => { hide(); onDetails(member); })} />}
    </Control>
  );
}

function Agent({ ctx, group, member, onDetails, permission }) {
  const { list } = ctx.sessions, id = member.sessionId;
  const values = useValue(list, () => readSession(list.getSnapshot(), id));
  function openChat() {
    const navigation = ctx.get?.('uiWorkspace'), { phase, byId } = list.getSnapshot();
    if (navigation?.openSession && phase === 'ready' && byId?.[id]) navigation.openSession(id);
    else onDetails?.(member);
  }
  return (
    <>
      {permission?.SessionProvider && ctx.sessions.retain && ctx.slots.entries('qc.group.permission').length
        ? <SessionAccess {...{ctx,member,permission,openChat}} mode={accessMode(values.permissions?.currentValue)} />
        : <Access member={member} mode={accessMode(values.permissions?.currentValue)} openChat={openChat} />}
      <Model ctx={ctx} group={group} member={member} values={values} openChat={openChat} />
      <Usage ctx={ctx} member={member} values={values} onDetails={onDetails} openChat={openChat} />
    </>
  );
}

function Recipient({ recipients, member, pick }) {
  const at = recipients.indexOf(member) + 1, count = at + '/' + recipients.length;
  return (
    <label className="gc-control gc-recipient" title={'Showing @' + member.handle + ', recipient ' + at + ' of ' + recipients.length}>
      <Line name="agents" />
      <span className="gc-label" aria-hidden="true">@{member.handle}</span>
      <small aria-hidden="true">{count}</small>
      <Line name="down" />
      <select name="group-recipient" form="" aria-label="Agent to show settings for" value={member.sessionId}
        onChange={(e) => pick(e.currentTarget.value)}>
        {recipients.map((item) => <option key={item.sessionId} value={item.sessionId}>@{item.handle}</option>)}
      </select>
    </label>
  );
}

// One recipient at a time. With several, the first is shown until the owner
// picks another. A change never reaches the others.
export function GroupControls({ ctx, group, recipients = noModels, onDetails, permission }) {
  const [picked, pick] = React.useState(null);
  if (!ctx?.sessions?.list) return null;
  const member = recipients.find((item) => item.sessionId === picked) ?? recipients[0];
  if (!member) return group.snapshot?.members?.length ? <div className="gc-row"><span className="gc-none">No matching agent</span></div> : null;
  return (
    <div className="gc-row" role="group" aria-label={'Settings for @' + member.handle}>
      {recipients.length > 1 && <Recipient recipients={recipients} member={member} pick={pick} />}
      <Agent key={member.sessionId} permission={permission} ctx={ctx} group={group} member={member} onDetails={onDetails} />
    </div>
  );
}
