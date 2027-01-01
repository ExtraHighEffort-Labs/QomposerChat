import { releaseView } from './release-view.js';
import { remoteRoot } from './remote-path.js';

const endpoint = remoteRoot()+'orbit/remote';
const options = {mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error'};

function RestartChoice({offer,labels,disabled,onConfirm}) {
  const dialog = React.useRef(null);
  const id = React.useId();
  const update = offer.action === 'update';
  const label = update ? 'Update & Restart' : 'Roll back & Restart';
  function confirm() {
    if (disabled || !dialog.current?.open) return;
    dialog.current.close();
    onConfirm(offer);
  }
  return <div className="oc-release-row">
    <span>{update ? 'Update available' : 'Roll back to'} <code>{labels[offer.action]}</code></span>
    <button type="button" disabled={disabled} aria-haspopup="dialog"
      onClick={()=>dialog.current.showModal()}>{label}</button>
    <dialog ref={dialog} aria-labelledby={id} aria-describedby={id+'-details'}>
      <h1 id={id}>{label}?</h1>
      <div id={id+'-details'}>
        <dl className="oc-release-switch">
          <dt>From</dt><dd><code>{labels.current}</code></dd>
          <dt>To</dt><dd><code>{labels[offer.action]}</code></dd>
        </dl>
        <p>All devices will briefly disconnect. QomposerChat won’t interrupt active jobs or replay requests after reconnecting.</p>
      </div>
      <div className="oc-release-actions">
        <button type="button" autoFocus onClick={()=>dialog.current.close()}>Cancel</button>
        <button type="button" disabled={disabled} onClick={confirm}>{label}</button>
      </div>
    </dialog>
  </div>;
}

export function RemotePanel() {
  const pageBuild = document.querySelector('meta[name="orbit-build"]')?.content;
  const [view,setView] = React.useState(null);
  const [phase,setPhase] = React.useState('checking');
  const [message,setMessage] = React.useState('');
  React.useEffect(()=>{
    if (phase !== 'checking') return;
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),10000);
    let active = true;
    async function check() {
      let next = null;
      try {
        const response = await fetch(endpoint,{...options,method:'GET',signal:controller.signal});
        if (response.ok) next = releaseView(await response.json());
      } catch {
        // Never display a host error body or leave stale actions enabled.
      } finally {
        clearTimeout(timer);
      }
      if (active) {
        setView(next);
        setPhase(next ? 'ready' : 'unavailable');
      }
    }
    check();
    return ()=>{active=false; clearTimeout(timer); controller.abort()};
  },[phase]);

  // Only a click inside the open dialog may submit. Closing Settings must
  // not cancel a confirmed request or lose its restart notification.
  async function restart({action,build,target}) {
    setPhase('sending');
    setMessage('');
    let response;
    try {
      response = await fetch(endpoint,{
        ...options,method:'POST',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json','X-Orbit-Remote':'1'},
        body:JSON.stringify({action,build,target}),
      });
    } catch {
      // An interrupted response leaves the outcome unknown. Re-read only.
    }
    if (response?.status === 202) {
      setPhase('waiting');
      setMessage('Restart accepted. Waiting for '+view.labels[action]+' to reconnect…');
      window.dispatchEvent(new CustomEvent('orbit:restart',{detail:{build:target}}));
      return;
    }
    setMessage(response ? 'The server declined the restart.' : 'Couldn’t confirm the restart. Check the running build.');
    setPhase('checking');
  }

  const checking = phase === 'checking';
  const sending = phase === 'sending';
  return <section className="oc-release">
    <div className="oc-release-row">
      <h3>Server updates</h3>
      <button type="button" aria-label="Refresh server status" disabled={checking || sending}
        onClick={()=>{setMessage(''); setPhase('checking')}}>Refresh</button>
    </div>
    <div role="status">
      {view && (phase === 'waiting' || view.build !== pageBuild) &&
        <p>{phase === 'waiting' ? 'Before restart' : 'Server running'} <code>{view.labels.current}</code></p>}
      {message && <p>{message}</p>}
      {checking && <p>Checking for updates…</p>}
      {sending && <p>Requesting restart…</p>}
      {phase === 'unavailable' && <p>Server status unavailable. Refresh to check again.</p>}
      {phase === 'ready' && <>
        {view.notice && <p>{view.notice}</p>}
        {view.blocked && <p>{view.blocked}</p>}
        {!view.offers.length && !view.blocked && <p>No update or rollback available.</p>}
      </>}
    </div>
    {view?.offers.map(offer=><RestartChoice key={offer.action+offer.build+offer.target} labels={view.labels}
      offer={offer} disabled={phase !== 'ready' || !!view.blocked} onConfirm={restart}/>)}
  </section>;
}
