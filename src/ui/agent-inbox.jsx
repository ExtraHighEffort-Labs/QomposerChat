import { alertStore } from './agent-alerts.js';
import { states } from './sessions.js';

const labels = {
  approval: 'Approval requested', question: 'Question asked', 'plan-review': 'Plan review requested',
  complete: 'Turn completed', failed: 'Turn failed', completed: 'Run completed',
  cancelled: 'Run cancelled', interrupted: 'Run interrupted', blocked: 'Run blocked',
};

function permission() {
  try {
    if (globalThis.isSecureContext && typeof Notification === 'function' &&
        typeof Notification.requestPermission === 'function') return Notification.permission;
  } catch { /* A restricted webview may deny access altogether. */ }
  return 'unsupported';
}

function watchPermission(refresh) {
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  return () => {
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}

async function toggleDesktop(store) {
  if (store.snapshot().desktop === 'on') return store.desktop('off');
  const current = permission();
  if (current === 'granted') return store.desktop('on');
  if (current !== 'default') return store.desktop('off');
  store.desktop('asking');
  try {
    const result = await Notification.requestPermission();
    if (store.snapshot().desktop === 'asking')
      store.desktop(result === 'granted' && permission() === 'granted' ? 'on' : 'off');
  } catch {
    if (store.snapshot().desktop === 'asking') store.desktop('unavailable');
  }
}

// The overlay is the sole observer. The panel can come and go without
// replaying a transition or requesting permission on mount.
export function AgentAlerts({ rows, ready, runs, api }) {
  const store = alertStore(api);
  const notice = React.useRef(null);
  React.useEffect(() => {
    function close() {
      const current = notice.current;
      notice.current = null;
      current?.close();
    }
    function refresh() {
      if (store.snapshot().desktop === 'on' && permission() !== 'granted') store.desktop('off');
      if (!document.hidden || store.snapshot().desktop !== 'on') close();
    }
    const unsubscribe = store.subscribe(refresh);
    const unwatch = watchPermission(refresh);
    window.addEventListener('pagehide', close);
    return () => {
      unsubscribe();
      unwatch();
      window.removeEventListener('pagehide', close);
      close();
      store.observe({ ready: false });
      if (store.snapshot().desktop === 'asking') store.desktop('off');
    };
  }, [store, ready]);
  React.useEffect(() => {
    const count = store.observe({ rows, ready, runs });
    if (!count || !document.hidden || store.snapshot().desktop !== 'on' || permission() !== 'granted') return;
    try {
      notice.current?.close();
      const message = new Notification('QomposerChat', { body: 'New activity in your agent inbox.' });
      notice.current = message;
      message.onclick = () => {
        if (notice.current !== message) return;
        window.focus();
        api.board();
        message.close();
      };
      message.onerror = () => {
        if (notice.current === message) store.desktop('unavailable');
      };
    } catch {
      store.desktop('unavailable');
    }
  }, [store, rows, ready, runs, api]);
  return null;
}

function DesktopControl({ store, desktop, ready }) {
  const access = React.useSyncExternalStore(watchPermission, permission);
  const unavailable = desktop === 'unavailable' || access === 'unsupported';
  const denied = access === 'denied';
  const enabled = desktop === 'on' && access === 'granted';
  return <div className="oc-inbox-tools">
    <button type="button" aria-pressed={enabled} onClick={() => toggleDesktop(store)}
      disabled={unavailable || denied || desktop === 'asking' || (!ready && !enabled)}>
      Desktop alerts <span aria-hidden="true">{enabled ? 'On' : 'Off'}</span>
    </button>
    <span role="status">{unavailable ? 'Desktop alerts unavailable. Updates stay here.'
      : denied ? 'Blocked in your browser. Updates stay here.'
      : desktop === 'asking' ? 'Waiting for browser permission…'
      : 'Only while this tab is connected and in the background.'}</span>
  </div>;
}

function InboxItem({ row, item, pending, ready, api, store, summary }) {
  const label = pending ? states[row.state] :
    item.runId && item.kind === 'failed' ? 'Run failed' : labels[item.kind];
  const title = row?.title ?? (item.runId ? 'Run ' + item.runId.slice(0, 8) : 'Session unavailable');
  const canOpen = ready && row?.canOpen;
  function open() {
    if (!canOpen) return;
    if (item) store.change('read', item.id);
    api.open(row);
  }
  function dismiss(event) {
    const line = event.currentTarget.closest('li');
    const next = pending ? line.querySelector('.oc-inbox-open:enabled') :
      (line.nextElementSibling ?? line.previousElementSibling)?.querySelector('button:enabled');
    (next ?? summary.current).focus();
    store.change('dismiss', item.id);
  }
  return <li data-unread={!!item?.unread}>
    <button type="button" className="oc-inbox-open" disabled={!canOpen} onClick={open}>
      {canOpen && <span className="oc-sr">Open </span>}
      <span className="oc-main">
        <strong>{item?.unread && <span className="oc-inbox-new">New </span>}{title}</strong>
        {row && <small>{row.project?.title ?? 'Other'}{row.parent && ' / ' + row.parent}</small>}
      </span>
      <span className="oc-state" data-state={pending ? row.state : item.kind}>
        {label}{!canOpen && ' · Unavailable'}
      </span>
      {item && !pending && <time dateTime={new Date(item.at).toISOString()}>
        {new Date(item.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
      </time>}
    </button>
    {item && <button type="button" className="oc-inbox-dismiss" onClick={dismiss}
      aria-label={'Dismiss notification for ' + title + ' · ' + label}>×</button>}
  </li>;
}

export function AgentInbox({ rows, ready, runs = [], api, team }) {
  const store = alertStore(api);
  const { history, desktop } = React.useSyncExternalStore(store.subscribe, store.snapshot);
  const summary = React.useRef(null);
  const byId = new Map(rows.map(row => [row.id, row]));
  const jobs = new Map(runs.map(run => [run.id, run]));
  const waiting = ready ? rows.filter(row => row.pending) : [];
  const teamWaiting = ready && team?.status==='waiting';
  const unread = history.filter(item => item.unread).length;
  const props = { ready, api, store, summary };
  // Show each live request once. Dismissing its notification never hides
  // the native request or changes the host's decision state.
  const current = new Map();
  const past = history.filter(item => {
    const row = byId.get(item.sessionId);
    if (!ready || item.resolved || !row?.pending || row.state !== item.kind) return true;
    current.set(row.id, item);
    return false;
  });
  return <details className="oc-inbox">
    <summary ref={summary}>Inbox <span role="status" aria-atomic="true">
      {ready ? waiting.length + Number(teamWaiting) + ' waiting' : 'Reconnecting'} · {unread} unread
    </span></summary>
    <div className="oc-inbox-tools">
      <h2>Needs you</h2>
      <button type="button" disabled={!unread} onClick={() => store.change('read')}>Mark all read</button>
    </div>
    {teamWaiting && <p>Open Teams above to review the pending decision. The time limit is still running.</p>}
    {waiting.length ? <ul role="list">{waiting.map(row =>
      <InboxItem key={row.id} {...props} pending row={row} item={current.get(row.id)}/>
    )}</ul> : !teamWaiting && <p>{ready ? 'No outstanding requests.' : 'Waiting for the host.'}</p>}
    <h2>Notifications</h2>
    {past.length ? <ol role="list">{past.map(item => {
      const run = jobs.get(item.runId);
      const row = byId.get(item.sessionId) ?? byId.get(run?.reviewerId) ?? byId.get(run?.workerId);
      return <InboxItem key={item.id} {...props} row={row} item={item}/>;
    })}</ol> : <p>No other notifications in this tab.</p>}
    <DesktopControl store={store} desktop={desktop} ready={ready}/>
  </details>;
}
