import { remoteRoot } from './remote-path.js';
const isBuild = value => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
const maxAttempts = 9;
const messages = {
  offline: 'You’re offline. QomposerChat will reconnect when you’re back online.',
  reconnecting: 'Reconnecting to QomposerChat…',
  restarting: 'Restarting QomposerChat…',
  unchanged: 'QomposerChat is still running the previous build.',
  rollback: 'QomposerChat rolled back to the previous build.',
  unavailable: 'Couldn’t confirm the connection to QomposerChat.',
  reload: 'QomposerChat is ready. Finish editing before reloading.',
  signin: 'Sign in again to reconnect to QomposerChat.',
};

function editing(document) {
  const field = document.activeElement;
  if (field?.matches?.('input, textarea, select')) return true;
  // The chat editor receives focus automatically, even with an empty draft.
  return field?.isContentEditable && (!field.closest('[data-composer-card]') || field.textContent.length > 0);
}

async function readStatus(host, signal) {
  try {
    const response = await host.fetch(remoteRoot(host.document)+'orbit/remote', {
      method:'GET', credentials:'same-origin', mode:'same-origin', cache:'no-store',
      redirect:'error', referrerPolicy:'no-referrer', signal,
    });
    if (response.status === 401 || response.status === 403) return 'signin';
    if (!response.ok) return;
    const data = await response.json();
    if (isBuild(data?.build)) return data;
  } catch {
    // Network loss, timeout and invalid startup responses are inconclusive.
  }
}

// The session list stays ready after its first pull. Watch native transport
// changes as well, leaving generation replacement and session resume to QomposerChat.
export function watchRemote(host, ctx, ready, show) {
  const build = host?.document?.querySelector('meta[name="orbit-build"]')?.content;
  if (!isBuild(build) || !host.document.querySelector('meta[name="orbit-remote"][content="on"]') ||
      !/^https?:$/.test(host.location.protocol) || !host.fetch ||
      'dshDesktop' in host || host.__DSH_TRANSPORT__ || !ctx?.sessions?.list) return;
  const connection = ctx.get?.('connection') ?? ctx.connection;
  const state = connection?.state;
  const connected = () => ready && (!state || state.getSnapshot() === 'connected');
  let online = host.navigator.onLine !== false;
  let available = connected(), stopped = false;
  let target, timer, request, attempts = 0, nudged = false;

  function cancel() {
    host.clearTimeout(timer);
    request?.abort();
    request = undefined;
  }
  function schedule(delay) {
    host.clearTimeout(timer);
    timer = host.setTimeout(check, delay);
  }
  function reload() {
    if (stopped || !online) return;
    // Clear login parameters before navigation so even the referrer is clean.
    const {location} = host;
    const root = remoteRoot(host.document);
    if (location.search || location.hash || location.pathname !== root) {
      host.history.replaceState(null,'',location.origin + root);
    }
    stop();
    location.reload();
  }
  async function check() {
    if (stopped || !online || request) return;
    if (target || !available || attempts) show(target ? 'restarting' : 'reconnecting');
    const controller = request = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const status = await readStatus(host, signal);
    if (request !== controller) return;
    request = undefined;
    if (status === 'signin') {
      stop();
      show('signin');
      host.dispatchEvent(new Event('orbit:signout'));
      return;
    }
    attempts++;
    if (status && !status.updating) {
      if (status.build !== build) {
        if (editing(host.document) || ctx.get?.('uiWorkspace')?.orbitResume?.hasInput()) show('reload');
        else reload();
        return;
      }
      if (available) {
        if (!target) {
          show('');
          return;
        }
        // A 202 may precede shutdown. Give the old process time to exit,
        // but stop waiting on a reported failure or a completed rollback.
        if (['rollback','failed','invalid_stage'].includes(status.reason) || attempts >= maxAttempts) {
          target = undefined;
          show(status.reason === 'rollback' ? 'rollback' : 'unchanged');
          return;
        }
        if (target === build) {
          target = undefined;
          show('');
          return;
        }
      } else if (!nudged && attempts >= 5) {
        // The host is answering but a native handshake may still be stuck.
        nudged = true;
        connection?.reconnect?.();
      }
    }
    if (attempts >= maxAttempts) {
      target = undefined;
      show('unavailable');
      return;
    }
    schedule(Math.min(1000 * 2 ** (attempts - 1), 10000));
  }
  function begin(delay = 0) {
    if (stopped) return;
    cancel();
    attempts = 0;
    nudged = false;
    if (!online) show('offline');
    else schedule(delay);
  }
  function onChange() {
    if (stopped || available === connected()) return;
    available = connected();
    if (!online) return;
    // Keep an in-progress handoff alive even if the native socket recovers
    // before the new server responds. Check fast reconnects for build changes.
    if (!target) begin(available ? 0 : 1500);
  }
  function onRestart(event) {
    if (!isBuild(event.detail?.build)) return;
    target = event.detail.build;
    begin(500);
  }
  function onNetwork(event) {
    online = event.type === 'online';
    begin();
  }
  const unsubscribe = state?.subscribe(onChange);
  host.addEventListener('orbit:restart', onRestart);
  host.addEventListener('offline', onNetwork);
  host.addEventListener('online', onNetwork);
  function stop() {
    if (stopped) return;
    stopped = true;
    cancel();
    unsubscribe?.();
    host.removeEventListener('orbit:restart', onRestart);
    host.removeEventListener('offline', onNetwork);
    host.removeEventListener('online', onNetwork);
  }
  if (!online || !available) begin(2500);
  return {
    stop, reload,
    setReady(value) { ready = value; onChange(); },
    retry() {
      if (stopped || !online) return;
      if (!available) connection?.reconnect?.();
      begin();
    },
  };
}

export function RemoteConnection({ctx,ready}) {
  const [status,show] = React.useState('');
  const observer = React.useRef();
  React.useEffect(()=>{
    observer.current = watchRemote(globalThis.window,ctx,ready,show);
    return () => observer.current?.stop();
  },[ctx]);
  React.useEffect(()=>observer.current?.setReady(ready),[ready]);
  const h = React.createElement;
  return h('div',{className:'oc-connection','data-status':status},
    h('span',{role:'status'},messages[status]),
    status === 'signin' && h('a',{href:remoteRoot(),rel:'noreferrer'},'Sign in'),
    status === 'reload' && h('button',{type:'button',onClick:()=>observer.current?.reload()},'Reload'),
    status === 'unavailable' && h('button',{type:'button',onClick:()=>observer.current?.retry()},'Try again'),
    (status === 'unchanged' || status === 'rollback') &&
      h('button',{type:'button',onClick:()=>show('')},'Dismiss'));
}
