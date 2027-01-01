import { remoteRoot } from './remote-path.js';
const active = new Set(['queued','preparing','running','reviewing']);
const notices = {
  source_unavailable:'Open a local Standard session with Workspace Write access and try again.',
  queue_full:'The queue is full. Wait for a task to finish.',
  id_conflict:'This run ID has been used. Check the existing task before trying again.',
  stale_id:'This task has left recent history. Check its workspace before starting another.',
};

// One subscription per web host. A tab is only an observer once the server
// admits a task. Losing the response must never automatically resubmit work.
export function agentBoard(request = fetch) {
  const listeners = new Set();
  const initial = {runs:[],sources:[],concurrency:2,ready:false,recovering:false,busy:false,error:'',team:undefined,comparing:undefined};
  let state = initial, generation = 0, timer, read, pending, connection, validator;
  let connected, online, denied = false, writing = false;
  function update(patch) {
    if (Object.keys(patch).every(key=>state[key]===patch[key])) return;
    state = {...state,...patch};
    for (const listener of listeners) listener();
  }
  function schedule(reconcile) {
    clearTimeout(timer);
    if (!connection || denied || !(connected ?? (online || state.ready))) return;
    const running = state.comparing || state.team || state.runs.some(run=>active.has(run.status));
    timer = setTimeout(refresh, reconcile ? 0 : running ? 1800 : 12000);
  }
  function forget(error='') {
    generation++;
    clearTimeout(timer);
    read?.abort();
    read = validator = undefined;
    update({...initial,error});
  }
  async function send(body) {
    const post = !!body;
    let reconcile = post;
    const stamp = ++generation;
    clearTimeout(timer);
    read?.abort();
    const controller = new AbortController();
    read = post ? undefined : controller;
    const timeout = setTimeout(()=>controller.abort(),10000);
    function checkCurrent() {
      if (stamp !== generation || controller.signal.aborted) throw Error();
    }
    if (post) {
      writing = true;
      update({busy:true,error:''});
    }
    try {
      checkCurrent();
      const path = remoteRoot()+'orbit/agents';
      const expected = !post && validator?.path === path && validator.tag;
      const options = {credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal};
      if (post) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json','X-Orbit-Agents':'1'},
        body:JSON.stringify(body)});
      else if (expected) options.headers = {'If-None-Match':expected};
      const response = await request(path,options);
      checkCurrent();
      if (response.status === 401 || response.status === 403) {
        // Stop automatic reads. A new native connection or explicit refresh
        // can establish access again, but only from a fresh owner response.
        denied = true;
        pending = undefined;
        forget('Sign in again to see delegated tasks.');
        throw Error();
      }
      if (state.ready && (response.status === 400 || response.status === 409)) reconcile = false;
      const tag = response.headers?.get?.('etag');
      if (response.status === 304) {
        if (!expected || tag !== expected) throw Error();
        return;
      }
      const data = await response.json();
      checkCurrent();
      if (!response.ok || !Array.isArray(data?.runs) || !Array.isArray(data.sources) ||
          data.runs.some(run=>typeof run?.status !== 'string')) {
        throw Error(notices[data?.error] ?? '');
      }
      if (post && body.action==='start') pending = undefined;
      // A host transition may have overtaken this write. Keep its receipt,
      // then read the current host instead of installing the old snapshot.
      if (post && !state.ready) {
        update({busy:false});
        return;
      }
      reconcile = denied = false;
      // Only pair this board's accepted snapshot with the host's quoted
      // base64url SHA-256 tag. Older hosts still supply full responses.
      validator = /^"[\w-]{43}"$/.test(tag) ? {path,tag} : undefined;
      update({runs:data.runs,sources:data.sources,concurrency:data.concurrency,team:data.team,comparing:data.comparing,
        ready:true,recovering:false,busy:false,error:data.historyUnavailable?'Run history could not be saved. Keep this server running to retain current results.':''});
    } catch (error) {
      if (stamp === generation) {
        validator = undefined;
        // A missed read disables delegation, but must not discard an open
        // Roles draft. Its client has its own authorization and revision.
        update({busy:false,ready:post && state.ready,recovering:!post && (state.ready || state.recovering),
          error:Object.values(notices).includes(error.message) ? error.message :
            post ? 'Could not confirm this action. Check recent tasks before retrying.' :
              'Cannot reach the delegation service. Reconnecting…'});
      }
      if (post) throw Error('Unconfirmed action');
    } finally {
      clearTimeout(timeout);
      if (read === controller) read = undefined;
      if (post) writing = false;
      // A lost reply or remount requires one read, never a second POST.
      if (stamp === generation || post) schedule(reconcile);
    }
  }
  function refresh() { if (connection && connected !== false && !writing) void send(); }
  // A pending GET can predate an approval or a change in another tab.
  // Supersede it on focus. The write guard still protects every action.
  function onFocus() { if (!denied) refresh(); }
  function onNetwork(event) {
    // Without a native state source this is only a hint for background
    // polling. Local hosts can still answer explicit reads and actions.
    online = event.type === 'online';
    if (online) return onFocus();
    clearTimeout(timer);
    validator = undefined;
  }
  function signOut() {
    pending = undefined;
    connection?.('Sign in again to see delegated tasks.');
  }
  return {
    getSnapshot:()=>state,
    subscribe(listener) { listeners.add(listener); return ()=>listeners.delete(listener); },
    connect(transport) {
      if (connection) {
        if (denied && !read) refresh();
        return connection;
      }
      connected = transport ? transport.getSnapshot()==='connected' : undefined;
      online = window.navigator?.onLine !== false;
      function onTransport() {
        const next = transport.getSnapshot()==='connected';
        if (connected === next) return;
        connected = next;
        if (connected) return refresh();
        // Never abort a submitted action. The server may have admitted it.
        clearTimeout(timer);
        validator = undefined;
        if (read) {
          generation++;
          read.abort();
          read = undefined;
        }
        update({ready:false,recovering:false});
      }
      const disconnect = (error='')=>{
        if (connection !== disconnect) return;
        connection = undefined;
        unsubscribe?.();
        window.removeEventListener('focus',onFocus);
        window.removeEventListener('offline',onNetwork);
        window.removeEventListener('online',onNetwork);
        window.removeEventListener('orbit:signout',signOut);
        forget(error);
      };
      connection = disconnect;
      const unsubscribe = transport?.subscribe(onTransport);
      window.addEventListener('focus',onFocus);
      if (!transport) {
        window.addEventListener('offline',onNetwork);
        window.addEventListener('online',onNetwork);
      }
      window.addEventListener('orbit:signout',signOut);
      // Without a native signal, let the first read establish whether this
      // host is reachable even when the browser reports no Internet access.
      refresh();
      return disconnect;
    },
    refresh,
    async start(input) {
      if (!state.ready || writing) throw Error('Unavailable');
      const value = JSON.stringify(input);
      if (pending?.value !== value) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        pending = {value,id:Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('')};
      }
      await send({...input,action:'start',id:pending.id});
    },
    async cancel(id) {
      if (!state.ready || writing) throw Error('Unavailable');
      await send({action:'cancel',id});
    },
  };
}
