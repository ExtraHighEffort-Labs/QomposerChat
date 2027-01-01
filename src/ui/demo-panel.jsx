import { reviewRequest } from './review-api.js';

const outdated='Outdated — re-verify after edits';
const errors={
  busy:'A capture or review is already running. Try again when it finishes.',
  conflict:'The saved setup changed. Refresh the review before continuing.',
  forbidden:'Access changed or an asset could not be read safely.',
  timeout:'Capture timed out. No new screenshots were saved.',
  invalid:'Check the entry, local address, routes and viewport selection.',
  limit:'The selected preview exceeds the capture limits.',
  unavailable:'Browser capture is unavailable on this host.',
  stale:outdated,
};

function Setup({settings,disabled,save,cancel}) {
  const [mode,setMode]=React.useState(settings.mode==='off'?'static':settings.mode);
  const [target,setTarget]=React.useState(settings.target);
  const [routes,setRoutes]=React.useState(settings.routes.join('\n'));
  const [screens,setScreens]=React.useState(settings.viewports);
  const [timeout,setTimeoutMs]=React.useState(settings.timeoutMs);
  return <form className="odemo-form" onSubmit={event=>{
    event.preventDefault();
    save({mode,target:mode==='off'?'':target,routes:routes.trim().split(/\r?\n/).map(s=>s.trim()),
      viewports:screens,timeoutMs:Number(timeout)});
  }}>
    <label>Preview source
      <select disabled={disabled} value={mode} onChange={e=>{
        setMode(e.target.value);setTarget('');
        if (e.target.value==='off') {setScreens(['desktop']);setRoutes('/');setTimeoutMs(15000);}
      }}>
        <option value="static">Workspace HTML</option>
        <option value="loopback">Local web server</option>
        <option value="off">Off</option>
      </select>
    </label>
    {mode!=='off' && <>
      <label>{mode==='static'?'Relative folder or HTML file':'Loopback address'}
        <input required type="text" autoComplete="off" spellCheck={false} disabled={disabled}
          placeholder={mode==='static'?'public/index.html':'http://127.0.0.1:3000/'}
          value={target} maxLength={320} onChange={e=>setTarget(e.target.value)}/>
      </label>
      <label>Routes · up to four, one per line
        <textarea disabled={disabled} rows={3} maxLength={1028} value={routes}
          onChange={e=>setRoutes(e.target.value)} required/>
      </label>
      <div>
        <fieldset disabled={disabled}><legend>Viewports</legend>
          {['desktop','mobile'].map(key=><label key={key}>
            <input type="checkbox" checked={screens.includes(key)}
              onChange={e=>setScreens(e.target.checked?[...screens,key]:screens.filter(s=>s!==key))}/>
            {key==='desktop'?'Desktop · 1280 × 800':'Mobile · 390 × 844'}
          </label>)}
        </fieldset>
        <label>Timeout (ms)
          <input type="number" min={1000} max={30000} step={1} required disabled={disabled} value={timeout}
            onChange={e=>setTimeoutMs(e.target.value)}/>
        </label>
      </div>
    </>}
    <p>Saving runs nothing and clears this workspace’s previous captures. Verify UI opens the selected pages
      in a fresh browser. Use trusted test data only.</p>
    <div className="odemo-tools">
      <button type="submit" disabled={disabled||!screens.length} className="or-primary">
        {mode==='off'?'Turn off and clear':'Save setup'}
      </button>
      <button type="button" onClick={cancel} disabled={disabled}>Cancel</button>
    </div>
  </form>;
}

function Shot({row,path,confirm}) {
  const viewer=React.useRef(null);
  const title=React.useId();
  const label=(row.viewport==='desktop'?'Desktop':'Mobile')+' · '+path;
  const image=row.png && 'data:image/png;base64,'+row.png;
  return <article>
    {image && <button className="odemo-thumb" type="button" aria-haspopup="dialog"
      onClick={async()=>{if (await confirm() && viewer.current && !viewer.current.open) viewer.current.showModal();}}
      aria-label={'Expand '+label}>
      <img src={image} alt="" loading="lazy"/>
    </button>}
    <div className="odemo-info">
      <strong>{label}</strong>
      <p>{row.skipped?'Skipped':'Exercised'} · {row.status?'HTTP '+row.status:'No response'} · {row.durationMs} ms</p>
      {row.skipped && <p>{row.skipped==='image-limit'?'PNG exceeded the size cap.':'Navigation or screenshot failed.'}</p>}
      {(row.failed>0 || row.blocked>0) && <p>{row.failed} failed requests · {row.blocked} blocked</p>}
      {['consoleErrors','pageErrors'].map(key=>row[key].length>0 && <ul key={key}>
        {row[key].map((message,i)=><li key={i}>{key==='consoleErrors'?'Console':'Page'} · {message}</li>)}
      </ul>)}
    </div>
    {image && <dialog ref={viewer} className="odemo-view" aria-labelledby={title}>
      <header><h1 id={title}>{label}</h1>
        <form method="dialog"><button autoFocus type="submit">Close</button></form>
      </header>
      <img src={image} alt={'Screenshot of '+label}/>
    </dialog>}
  </article>;
}

export function DemoPanel({view,busy}) {
  const {sessionId,turn,revision}=view;
  const [open,setOpen]=React.useState(false);
  const [editing,setEditing]=React.useState(false);
  const [data,setData]=React.useState(null);
  const [pending,setPending]=React.useState('');
  const [error,setError]=React.useState('');
  const controller=React.useRef(null);
  const request=React.useCallback(async(action,extra={},quiet=false)=>{
    if (controller.current) {
      if (quiet || !controller.current.background) return;
      controller.current.abort();
    }
    const job=new AbortController();
    job.background=quiet;
    controller.current=job;
    if (!quiet) {setPending(action);setError('');}
    const timer=setTimeout(()=>job.abort(),40000);
    try {
      const result=await reviewRequest({action,sessionId,turn,revision,...extra},job.signal);
      if (job!==controller.current) return;
      if (job.signal.aborted) throw Error('Cancelled');
      if (result.evidence && result.evidence.revision!==revision) throw Object.assign(Error('Outdated'),{code:'stale'});
      setData(old=>{
        if (quiet && result.evidence && !result.stale && old?.evidence?.id===result.evidence.id)
          return {...result,evidence:old.evidence};
        return result;
      });
      if (action==='demoSave') setEditing(false);
      return result;
    } catch (e) {
      if (job!==controller.current) return;
      setError(errors[e?.code]??'Couldn’t verify this preview. Refresh and try again.');
      setData(old=>old && {...old,stale:true,evidence:null,ready:false});
    } finally {
      clearTimeout(timer);
      if (job===controller.current) {controller.current=null;setPending('');}
    }
  },[sessionId,turn,revision]);

  React.useEffect(()=>{
    if (!open) return;
    request('demoInspect',{load:true});
    return ()=>{controller.current?.abort();controller.current=null;};
  },[open,request]);
  const evidence=data?.evidence;
  // Check metadata on return and while evidence is visible. Never start
  // another capture or download the image again in the background.
  React.useEffect(()=>{
    if (!open || editing || !evidence || busy || pending) return;
    const refresh=()=>{if (!document.hidden) request('demoInspect',{load:false},true);};
    const timer=setInterval(refresh,5000);
    window.addEventListener('focus',refresh);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      clearInterval(timer);
      window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[open,editing,!!evidence,busy,pending,request]);

  const settings=data?.settings;
  const stale=view.stale || data?.stale;
  const locked=busy || !!pending;
  const confirm=async()=>{
    const latest=await request('demoInspect',{load:false},true);
    return latest && !latest.stale && latest.evidence?.id===evidence.id;
  };
  return <details className="odemo" onToggle={e=>{
    setOpen(e.currentTarget.open);
    if (!e.currentTarget.open) {setData(null);setEditing(false);setError('');setPending('');}
  }}>
    <summary>UI verification</summary>
    {open && <div className="odemo-content">
      {error && <p role="alert">{error}</p>}
      {pending && <p role="status">{pending==='demoCapture'?'Capturing selected views…':
        pending==='demoSave'?'Saving preview settings…':'Checking evidence…'}</p>}
      {stale && !error && <p role="status" className="or-warning">{outdated}</p>}
      {editing && settings ? <Setup settings={settings} disabled={locked} cancel={()=>setEditing(false)}
        save={next=>request('demoSave',{...next,configuration:data.configuration})}/> :
        settings && <>
          {settings.mode!=='off' && <div>
            <strong>{settings.target}</strong>
            <p>{settings.routes.join(' · ')} · {settings.viewports.join(' + ')} · {settings.timeoutMs/1000} s limit</p>
          </div>}
          <div className="odemo-tools">
            {settings.mode!=='off' && <button type="button" className="or-primary" disabled={locked||!data.ready||view.stale}
              onClick={()=>request('demoCapture',{configuration:data.configuration})}>
              {evidence || stale?'Re-capture':'Verify UI'}
            </button>}
            <button type="button" disabled={locked||!data.ready||view.stale} onClick={()=>setEditing(true)}>
              {settings.mode==='off'?'Set up UI verification':'Edit setup'}
            </button>
            <button type="button" disabled={locked} onClick={()=>request('demoInspect',{load:true})}>Check freshness</button>
          </div>
          {settings.mode==='off' && <p>Choose a local preview to capture screenshots without starting a model turn.</p>}
          {settings.mode==='loopback' && <p>External server contents are independent of the reviewed files. Verify again after a rebuild.</p>}
          {evidence && !stale && <>
            <div className="odemo-tools">
              <strong className="odemo-badge">Revision matches</strong>
              <code>{revision.slice(0,12)}</code>
              <span>{new Date(evidence.at).toLocaleString()} · {evidence.durationMs} ms</span>
            </div>
            <p>{evidence.exercised.length} exercised · {evidence.skipped.length} skipped · page loads only</p>
            {view.evidence?.checks>0 && <button type="button" onClick={()=>document.getElementById('orbit-turn-check')?.scrollIntoView({block:'nearest'})}>
              Turn check · {view.evidence.status??'unknown'}{view.evidence.stale?' (outdated)':''}
            </button>}
            {!evidence.rows && <p>New evidence available. Check freshness to load it.</p>}
            <div className="odemo-grid">
              {evidence.rows?.map((row,i)=><Shot key={evidence.id+i} row={row} path={settings.routes[row.route]} confirm={confirm}/>)}
            </div>
          </>}
        </>}
    </div>}
  </details>;
}
