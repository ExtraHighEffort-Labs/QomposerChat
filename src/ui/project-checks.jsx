import { checksView, currentProjects, patternError } from './checks-view.js';
import { reviewRequest } from './review-api.js';

function Preview({id,root,command}) {
  return <dl id={id} className="oc-checks-preview">
    <dt>Workspace</dt>
    <dd><code dir="ltr">{root}</code></dd>
    {command!==undefined && <>
      <dt>Command</dt>
      <dd>{command ? <code dir="ltr">{command}</code> : 'None · Automatic tests off'}</dd>
    </>}
  </dl>;
}

function CheckForm({source,settings,saved,save}) {
  const id = React.useId();
  const [preset,setPreset] = React.useState(settings.preset);
  const [confirmed,setConfirmed] = React.useState(false);
  const [edited,setEdited] = React.useState(false);
  const off = preset==='off';
  const canSave = !off || settings.preset!=='off';
  const command = settings.presets.find(option=>option.id===preset).command;
  function change() {
    setEdited(true);
    setConfirmed(false);
  }
  function submit(event) {
    event.preventDefault();
    const fields = event.currentTarget.elements;
    // Turning off must work even if the user left an invalid draft behind.
    const include = off ? settings.include : fields.include.value.split('\n').filter(Boolean);
    const timeoutMs = off ? settings.timeoutMs : fields.timeoutMs.valueAsNumber;
    const error = patternError(include);
    if (error) {
      fields.include.setCustomValidity(error);
      fields.include.reportValidity();
      return;
    }
    save(source.sessionId,{preset,include,timeoutMs,confirmed});
  }

  return <form className="oc-checks-form" aria-label="Automatic tests" method="dialog" onSubmit={submit}>
    <div className="oc-checks-options">
      <div>
        <label htmlFor={id+'preset'}>Test preset</label>
        <select id={id+'preset'} name="preset" value={preset} required
          onChange={event=>{change();setPreset(event.target.value)}}>
          {settings.presets.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </div>
      {!off && <div>
        <label htmlFor={id+'timeout'}>Timeout <span>(1–120,000 ms)</span></label>
        <input id={id+'timeout'} name="timeoutMs" type="number" inputMode="numeric" required
          min={1} max={120000} step={1} defaultValue={settings.timeoutMs} onChange={change}/>
      </div>}
    </div>
    {!off && <div>
      <label htmlFor={id+'patterns'}>Files that trigger tests</label>
      <p id={id+'help'}>Use 1–16 relative patterns, one per line. <code>src/**/*.js</code> matches JavaScript files under src. <code>**</code> matches all eligible edits.</p>
      <textarea id={id+'patterns'} name="include" rows={3} required spellCheck={false} autoCapitalize="none"
        autoCorrect="off" aria-describedby={id+'help'} defaultValue={settings.include.join('\n')}
        onChange={event=>{event.target.setCustomValidity('');change()}}/>
    </div>}
    <Preview id={id+'preview'} root={source.root} command={command}/>
    {canSave && <div>
      {!off && <p className="oc-checks-warning" id={id+'trust'}>
        {preset==='package-json'
          ? 'One smoke check reads the root package.json and parses it as an object. It does not run your test suite.'
          : 'Tests can run project code and read local files. Only enable them if you trust this workspace and its dependencies.'}
      </p>}
      <label className="oc-checks-confirm" htmlFor={id+'confirm'}>
        <input id={id+'confirm'} name="confirm" type="checkbox" required checked={confirmed}
          aria-describedby={off ? id+'preview' : id+'preview '+id+'trust'}
          onChange={event=>setConfirmed(event.target.checked)}/>
        {off ? 'Turn off automatic tests for this workspace.' : 'I trust this workspace and approve this command after matching edits.'}
      </label>
    </div>}
    <footer>
      <p role="status">{saved && !edited ? 'Settings saved. No tests ran.' : 'Saving does not run tests.'}</p>
      {canSave && <button className="oc-checks-save" type="submit">
        {off ? 'Turn off tests' : 'Save settings'}
      </button>}
    </footer>
  </form>;
}

export function ProjectChecks({rows}) {
  const id = React.useId();
  const dialog = React.useRef(null);
  const [{pending,error,sources,sessionId,settings,saved},setView] = React.useState({});
  const [client] = React.useState(()=>checksView(reviewRequest,setView));
  const choices = currentProjects(sources,rows);
  const source = choices?.find(item=>item.sessionId===sessionId);
  const stale = !!sessionId && !source;
  React.useLayoutEffect(()=>{
    if (stale) client.clear('This session is no longer available. Refresh to choose another.');
  },[client,stale]);
  React.useLayoutEffect(()=>{
    function signOut() {
      client.clear();
      dialog.current?.close();
    }
    window.addEventListener('orbit:signout',signOut);
    return ()=>{
      window.removeEventListener('orbit:signout',signOut);
      client.cancel();
    };
  },[client]);

  return <>
    <button type="button" className="oc-checks-open" aria-haspopup="dialog"
      onClick={()=>{client.clear();dialog.current.showModal();client.refresh(rows)}}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 3h6m-5 0v6L4 19a1.4 1.4 0 0 0 1.2 2h13.6a1.4 1.4 0 0 0 1.2-2L14 9V3M8 14h8"/>
      </svg>
      Project tests
    </button>
    <dialog className="oc-checks" ref={dialog} aria-labelledby={id+'title'} aria-describedby={id+'intro'}
      onClose={()=>{if (!dialog.current?.open) client.clear()}}>
      <header>
        <h1 id={id+'title'}>Project tests</h1>
        <button type="button" aria-disabled={!!pending} onClick={pending ? undefined : ()=>client.refresh(rows)}>Refresh</button>
        <form method="dialog"><button type="submit" autoFocus>Close</button></form>
      </header>
      <div className="oc-checks-body">
        <p id={id+'intro'}>Choose which tests QomposerChat runs after matching edits in a trusted local workspace.</p>
        {error && <p role="alert">{error}</p>}
        {pending==='projects' && <p>Loading projects…</p>}
        {choices && !choices.length && <p role="status">Open a trusted local project session, then refresh.</p>}
        {!!choices?.length && <div>
          <label htmlFor={id+'source'}>Project and session</label>
          <select id={id+'source'} name="sessionId" value={source?.sessionId??''} disabled={pending==='save'}
            onChange={event=>client.select(event.target.value)}>
            <option value="" disabled>Choose a session</option>
            {choices.map(item=><option key={item.sessionId} value={item.sessionId}>{item.label}</option>)}
          </select>
        </div>}
        {source && !settings && <>
          <Preview root={source.root}/>
          <p>{pending==='save' ? 'Saving settings…' : 'Loading settings…'}</p>
        </>}
        {source && settings && (settings.locked ? <>
          <Preview root={source.root}/>
          <p role="status" className="oc-checks-warning">The launcher controls tests with <code>DSH_PRO_VERIFY_RULES</code>. Those rules take precedence. Change them in the launcher.</p>
        </> : <CheckForm key={source.sessionId+'-'+settings.revision} source={source}
          settings={settings} saved={saved} save={client.save}/>)}
      </div>
    </dialog>
  </>;
}
