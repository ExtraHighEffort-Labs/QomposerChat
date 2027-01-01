import { remoteRoot } from './remote-path.js';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unknown = 'Couldn’t confirm sign-out. Check Device management before trying again.';

async function history(ctx,signal) {
  const response = await fetch(remoteRoot()+'orbit/remote',{
    method:'GET',mode:'same-origin',credentials:'same-origin',redirect:'error',
    referrerPolicy:'no-referrer',cache:'no-store',signal,
  });
  if (!response.ok) throw Error();
  const {devices} = await response.json();
  if (!Array.isArray(devices) || devices.length > 24) throw Error();
  const frame = await ctx.remote.deviceHub.list(signal);
  if (!frame.ok || !frame.value.hostId) throw Error();
  const {hostId,currentDeviceId,devices:directory} = frame.value;
  // A provisional login cannot distinguish its own historical profile.
  if (!currentDeviceId) return {hostId,currentDeviceId,rows:[]};
  const present = new Set(directory.map(device=>device.id));
  const rows = devices.filter(row=>typeof row?.id === 'string' && uuid.test(row.id) &&
    ['Phone browser','Desktop browser','Browser'].includes(row.name) &&
    Number.isSafeInteger(row.lastSeenAt) && row.lastSeenAt > 0 && row.lastSeenAt <= 8640000000000000 &&
    row.id !== currentDeviceId && !present.has(row.id));
  return {hostId,currentDeviceId,rows};
}

function outcome(frame,id) {
  if (!frame.ok) {
    if (frame.error?.code === 'device-hub/current-device') return 'You can’t sign out this device here.';
    if (frame.error?.code === 'device-hub/device-required') return 'Identify this browser before signing out another device.';
    if (frame.error?.code === 'remote-access/denied') return 'Sign-out permission was denied.';
    return unknown;
  }
  const result = frame.value;
  if (result.status === 'rejected') {
    switch (result.reason) {
      case 'not-found':
      case 'no-known-issuer': return 'No known sign-in was found for this browser.';
      case 'in-progress': return 'Sign-out is already in progress.';
      case 'unsupported': return 'Remote sign-out is unavailable for this browser.';
      default: return unknown;
    }
  }
  if (result.deviceId !== id) return unknown;
  if (result.status === 'completed') return 'Participating providers confirmed sign-out.';
  if (result.status === 'failed') return result.issuers.some(i=>i.state === 'partial' || i.state === 'revoked')
    ? 'Sign-out was partial. Some access or connections may remain.'
    : 'Sign-out failed. Access may remain.';
  return unknown;
}

function DeviceRow({row,enabled,signOut}) {
  const dialog = React.useRef(null);
  const title = React.useId();
  const date = new Date(row.lastSeenAt);
  const name = row.name+' · '+row.id.slice(0,8);
  return <li className="oc-release-row">
    <div>{name}<br/>Last seen <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></div>
    {enabled && <>
      <button type="button" aria-haspopup="dialog" aria-label={'Sign out '+name}
        onClick={()=>dialog.current.showModal()}>Sign out</button>
      <dialog ref={dialog} aria-labelledby={title} aria-describedby={title+'-details'}>
        <h1 id={title}>Sign out {name}?</h1>
        <p id={title+'-details'}>Last seen {date.toLocaleString()}. This asks participating providers to revoke
          known sign-ins for this browser. It can sign in again.</p>
        <div className="oc-release-actions">
          <button type="button" autoFocus onClick={()=>dialog.current.close()}>Cancel</button>
          <button type="button" onClick={()=>{
            if (!dialog.current?.open) return;
            dialog.current.close();
            signOut(row);
          }}>Sign out</button>
        </div>
      </dialog>
    </>}
  </li>;
}

export function PreviousDevices({ctx}) {
  const [view,setView] = React.useState(null);
  const [grant,setGrant] = React.useState(null);
  const [message,setMessage] = React.useState('');
  const [refresh,setRefresh] = React.useState(0);
  const [busy,setBusy] = React.useState(false);
  const pending = React.useRef(null);
  const title = React.useId();
  React.useEffect(()=>{
    setView(null);
    setMessage('');
    const reset = ctx.on('connection/reset',()=>{
      stop();
      setRefresh(n=>n+1);
    });
    const stop = ctx.remoteAccess.whenAccess('deviceHub/list',()=>{
      const read = new AbortController();
      const signal = AbortSignal.any([read.signal,AbortSignal.timeout(10000)]);
      history(ctx,signal).then(data=>{
        if (read.signal.aborted) return;
        setView(data);
        if (!data.currentDeviceId) setMessage('Refresh after Device management identifies this browser.');
      }).catch(()=>{
        if (!read.signal.aborted) setMessage('Device history is unavailable.');
      });
      const withdraw = ctx.remoteAccess.whenAccess('deviceHub/requestLogout',()=>{
        const access = new AbortController();
        setGrant(access.signal);
        return ()=>{
          access.abort();
          setGrant(null);
          if (pending.current) setMessage(pending.current === 'sent' ? unknown : 'Sign-out permission changed.');
          pending.current = null;
          setBusy(false);
        };
      });
      return ()=>{read.abort(); withdraw(); setView(null); setMessage('')};
    });
    return ()=>{reset(); stop()};
  },[ctx,refresh]);

  async function signOut(row) {
    if (!grant || grant.aborted || pending.current || !view?.currentDeviceId || row.id === view.currentDeviceId) return;
    pending.current = 'checking';
    setBusy(true);
    setMessage('Checking device…');
    const signal = AbortSignal.any([grant,AbortSignal.timeout(15000)]);
    try {
      // The Host or either device could have changed since the dialog opened.
      const fresh = await history(ctx,signal);
      if (signal.aborted) throw Error();
      setView(fresh);
      if (fresh.hostId !== view.hostId || fresh.currentDeviceId !== view.currentDeviceId ||
          !fresh.rows.some(item=>item.id === row.id && item.lastSeenAt === row.lastSeenAt)) {
        setMessage('The device list changed. No sign-out was requested.');
        return;
      }
      pending.current = 'sent';
      setMessage('Requesting sign-out…');
      const frame = await ctx.remote.deviceHub.requestLogout(row.id,signal);
      if (!grant.aborted) setMessage(outcome(frame,row.id));
    } catch {
      if (!grant.aborted) setMessage(pending.current === 'sent' ? unknown : 'Couldn’t check the device. No sign-out was requested.');
    } finally {
      if (!grant.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  if (!view?.rows.length && !message) return null;
  return <section className="oc-release" aria-labelledby={title}>
    <div className="oc-release-row">
      <h3 id={title}>Previously seen</h3>
      <button type="button" disabled={busy} aria-label="Refresh device history"
        onClick={()=>setRefresh(n=>n+1)}>Refresh</button>
    </div>
    <p>These browsers may already be signed out. History doesn’t show current access.</p>
    {!!view?.rows.length && <ul role="list" style={{display:'grid',gap:10,margin:0,padding:0}}>
      {view.rows.map(row=><DeviceRow key={row.id} row={row} signOut={signOut}
        enabled={!!grant && !!view.currentDeviceId && !busy}/>)}
    </ul>}
    <div role="status">{message}</div>
  </section>;
}
