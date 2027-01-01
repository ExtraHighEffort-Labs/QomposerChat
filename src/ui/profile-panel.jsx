import { nameKey, presets, validateRole } from '../profile-schema.js';
import { createProfileClient, initialProfileSnapshot } from './profile-client.js';
import { ProfileImport } from './profile-import.jsx';
import { ProfileRun } from './profile-run.jsx';

const origins = { builtin:'Built-in', personal:'Personal', project:'Project copy', extension:'Extension copy' };
const titles = { library:'Role library', create:'New role', edit:'Edit role', remove:'Delete role',
  import:'Import role', run:'Delegate with a role' };
const messages = {
  forbidden:'Only the signed-in owner can manage roles.',
  unavailable:'Couldn’t reach the role library. Check the connection and refresh.',
  storage_unavailable:'Role storage is unavailable. Refresh to check again.',
  stale_revision:'The library changed. Refresh to review the latest roles.',
  stale_id:'This role changed or was deleted. Refresh the library.',
  profile_unavailable:'This role or its preset is unavailable. Refresh the library.',
  duplicate_name:'That name is already in the library. Choose a different name.',
  library_full:'You’ve saved 32 roles. Delete one before adding another.',
  source_unavailable:'The source session changed or closed. Refresh and choose an available session.',
  permission_denied:'The session doesn’t allow this action. Check its permissions and refresh.',
  invalid_pack:'Couldn’t read a valid role pack. Check the file and preview it again.',
  untrusted:'The extension is not trusted. Check its configuration before trying again.',
  stale_preview:'The role pack changed. Preview it again before importing.',
  busy:'Workers are busy. Refresh when the current work finishes.',
  queue_full:'The task queue is full. Wait for a slot and refresh.',
  invalid:'Check the fields and try again.',
  unconfirmed:'QomposerChat couldn’t confirm the action. Check Delegated tasks or refresh the library before trying again.',
};
const needsRefresh = new Set(['unconfirmed','unavailable','storage_unavailable','stale_revision','stale_id',
  'profile_unavailable']);
const presetFor = id => presets.find(item=>item.id===id);

function Permissions({preset}) {
  return <div className="opr-permissions">
    <p>{preset.description}</p>
    <div className="opr-row">Tools {preset.tools.map(tool=><code key={tool}>{tool}</code>)}</div>
  </div>;
}

function PresetList({snapshot,send,locked}) {
  const {revision,disabledPresets} = snapshot;
  return <details className="opr-presets">
    <summary>Permission presets <span>{presets.length-disabledPresets.length} of {presets.length} enabled</span></summary>
    <p>Turning off a preset stops active and queued work using it. Turning it back on restores only enabled roles.</p>
    <ul role="list">{presets.map(preset=>{
      const disabled = disabledPresets.includes(preset.id);
      const action = disabled?'Enable preset':'Disable preset';
      return <li key={preset.id}>
        <div>
          <strong>{preset.label}</strong>{disabled && <span className="opr-off"> · Disabled</span>}
          <Permissions preset={preset}/>
        </div>
        <button type="button" aria-label={action+' for '+preset.label} aria-disabled={locked}
          onClick={()=>!locked && send({action:'preset',revision,preset:preset.id,enabled:disabled})}>{action}</button>
      </li>;
    })}</ul>
  </details>;
}

function RoleRow({role,snapshot,send,locked,expanded,select,visit,selectedRef}) {
  const id = React.useId();
  const preset = presetFor(role.preset);
  const blocked = snapshot.disabledPresets.includes(role.preset);
  const usable = role.enabled && !blocked;
  const toggle = role.enabled?'Disable role':'Enable role';
  const toggleLocked = locked || (blocked && !role.enabled);
  return <li className="opr-role">
    <button className="opr-disclosure" type="button" aria-expanded={expanded} aria-controls={id}
      ref={expanded?selectedRef:null} onClick={()=>select(expanded?'':role.id)}>
      <span className="opr-identity">
        <strong><bdi>{role.name}</bdi></strong>
        <span>{origins[role.origin]} · {preset.label}</span>
      </span>
      <span className="opr-state" data-active={usable}>{!role.enabled?'Disabled':blocked?'Preset off':'Enabled'}</span>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </button>
    <div id={id} hidden={!expanded} className="opr-detail">
      <h3>Instructions</h3>
      <p className="opr-instructions" dir="auto">{role.instructions}</p>
      <Permissions preset={preset}/>
      {role.enabled && !blocked && <p>Editing or disabling this role stops tasks and teams using it. Existing edits stay in place.</p>}
      {blocked && <p className="opr-off">Turn on “{preset.label}” in Permission presets to use this role.</p>}
      <div className="opr-row opr-actions">
        {role.origin!=='builtin' && <>
          <button type="button" aria-label={'Edit '+role.name} disabled={locked} onClick={()=>visit('edit')}>Edit</button>
          <button type="button" aria-label={'Delete '+role.name} className="opr-danger" disabled={locked}
            onClick={()=>visit('remove')}>Delete</button>
        </>}
        <button type="button" className="opr-toggle" aria-label={toggle+' for '+role.name} aria-disabled={toggleLocked}
          onClick={()=>!toggleLocked && send({action:'toggle',revision:snapshot.revision,id:role.id,enabled:!role.enabled})}>
          {toggle}
        </button>
        <button type="button" className="od-primary" disabled={locked || !usable || snapshot.busy}
          aria-label={'Delegate with '+role.name} onClick={()=>visit('run')}>Delegate</button>
      </div>
    </div>
  </li>;
}

function Library({snapshot,send,locked,selected,select,visit,selectedRef}) {
  const saved = snapshot.roles.filter(role=>role.origin!=='builtin');
  const builtins = snapshot.roles.filter(role=>role.origin==='builtin');
  const full = saved.length>=32;
  function list(roles) {
    return <ul className="opr-list" role="list">{roles.map(role=>
      <RoleRow key={role.id} role={role} snapshot={snapshot} send={send} locked={locked}
        expanded={selected===role.id} select={select} visit={visit} selectedRef={selectedRef}/>
    )}</ul>;
  }
  return <>
    <div className="opr-row opr-toolbar">
      <p>Open a role to inspect its instructions and tools.</p>
      <button type="button" disabled={locked || full} onClick={()=>visit('import')}>Import role</button>
      <button type="button" disabled={locked || full} className="od-primary" onClick={()=>visit('create')}>New role</button>
    </div>
    <PresetList snapshot={snapshot} send={send} locked={locked}/>
    {snapshot.busy && <p className="opr-off" role="status">{messages.busy}</p>}
    {!!builtins.length && <><h2>Built-in roles</h2>{list(builtins)}</>}
    <h2>Saved roles <span>{saved.length} / 32</span></h2>
    {full && <p>{messages.library_full}</p>}
    {saved.length ? list(saved) :
      <p className="opr-empty">Create a role or import a copy from a project or extension. New roles start disabled.</p>}
  </>;
}

function Editor({snapshot,role,locked,send,onBack,onSaved,titleId,nameRef}) {
  const id = React.useId();
  const [revision] = React.useState(snapshot.revision);
  const [name,setName] = React.useState(role?.name??'');
  const [instructions,setInstructions] = React.useState(role?.instructions??'');
  const [preset,setPreset] = React.useState(role?.preset??'read');
  const [problem,setProblem] = React.useState('');
  const stale = snapshot.revision!==revision;
  async function save(event) {
    event.preventDefault();
    if (locked || stale) return;
    const fields = event.currentTarget.elements;
    function invalid(field,message) {
      field.setCustomValidity(message);
      field.reportValidity();
    }
    if (!nameKey(name)) return invalid(fields.roleName,'Enter a visible name.');
    if (snapshot.roles.some(item=>item.id!==role?.id && nameKey(item.name)===nameKey(name)))
      return invalid(fields.roleName,messages.duplicate_name);
    if (!instructions.trim()) return invalid(fields.instructions,'Describe what this role should do.');
    let value;
    try {
      const key = role?.id ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte=>byte.toString(16).padStart(2,'0')).join('');
      value = validateRole({id:key,name,instructions,preset});
    } catch {
      setProblem('Use visible text in the name and instructions. Remove control characters and try again.');
      return;
    }
    if (await send({action:'save',revision,role:value})) onSaved(value.id);
  }
  return <form className="opr-editor" method="dialog" aria-labelledby={titleId} onSubmit={save}
    onInput={event=>{event.target.setCustomValidity('');setProblem('')}}>
    <div>
      <div className="opr-row"><label htmlFor={id+'name'}>Role name</label><span id={id+'size'}>{name.length} / 60</span></div>
      <input ref={nameRef} id={id+'name'} type="text" name="roleName" required maxLength={60} dir="auto"
        disabled={snapshot.pending} value={name} aria-describedby={id+'size'} onChange={e=>setName(e.target.value)}/>
    </div>
    <div>
      <div className="opr-row">
        <label htmlFor={id+'instructions'}>Instructions</label>
        <span id={id+'length'}>{instructions.length} / 2000</span>
      </div>
      <textarea id={id+'instructions'} name="instructions" required rows={5} maxLength={2000} dir="auto"
        disabled={snapshot.pending} value={instructions} aria-describedby={id+'length'}
        onChange={e=>setInstructions(e.target.value)}/>
    </div>
    <div>
      <label htmlFor={id+'preset'}>Permission preset</label>
      <select id={id+'preset'} name="preset" value={preset} disabled={snapshot.pending} required
        aria-describedby={id+'tools'} onChange={e=>setPreset(e.target.value)}>
        {presets.map(item=><option key={item.id} value={item.id}>
          {item.label}{snapshot.disabledPresets.includes(item.id)?' · Disabled':''}
        </option>)}
      </select>
      <div id={id+'tools'}><Permissions preset={presetFor(preset)}/></div>
    </div>
    <p>Saving disables this role until you review and enable it. The source session still limits its tools.</p>
    {stale ? <p role="alert">The library changed. Copy any edits you want to keep, then cancel and reopen the editor.</p>
      : problem && <p role="alert">{problem}</p>}
    <div className="opr-row opr-actions">
      <button type="button" disabled={snapshot.pending} onClick={onBack}>Cancel</button>
      <button type="submit" className="od-primary" disabled={locked || stale}>Save role</button>
    </div>
  </form>;
}

// A fresh client per opening keeps drafts, previews and approvals out of the board.
function ProfileDialog({rows,api,dismiss}) {
  const id = React.useId();
  const dialog = React.useRef(null), heading = React.useRef(null), selectedRef = React.useRef(null);
  const [page,setPage] = React.useState('library');
  const [selected,select] = React.useState('');
  const [notice,setNotice] = React.useState('');
  const [snapshot,setSnapshot] = React.useState(()=>({...initialProfileSnapshot(),pending:true}));
  const latest = React.useRef(snapshot);
  const [client] = React.useState(()=>createProfileClient(next=>{
    latest.current = next;
    setSnapshot(next);
    setNotice('');
    if (next.unavailable) {
      setPage('library');
      select('');
    }
  }));
  const {error,pending,unavailable,revision} = snapshot;
  const forbidden = error==='forbidden';
  const locked = pending || unavailable || needsRefresh.has(error);
  const role = snapshot.roles.find(item=>item.id===selected);

  React.useLayoutEffect(()=>{
    if (!dialog.current.open) dialog.current.showModal();
  },[]);
  React.useLayoutEffect(()=>{
    if (dialog.current.open) (selectedRef.current ?? heading.current).focus();
  },[page,forbidden]);
  React.useEffect(()=>{
    const disconnect = client.connect();
    return ()=>{disconnect();client.dispose()};
  },[client]);

  function visit(next) {
    setNotice('');
    setPage(next);
  }
  function back() {
    // Import may have just resolved, before React renders the new snapshot.
    if (page==='import') {
      const copy = latest.current.roles.find(item=>!snapshot.roles.some(old=>old.id===item.id));
      if (copy) return saved(copy.id);
    }
    if (error && !forbidden && !needsRefresh.has(error)) setSnapshot(current=>
      current===snapshot ? {...current,error:undefined} : current);
    setPage('library');
  }
  function saved(key) {
    select(key);
    setNotice('Role saved and disabled. Review it before enabling it.');
    setPage('library');
  }
  async function remove() {
    if (locked || !role || role.origin==='builtin') return;
    if (await client.send({action:'remove',revision,id:role.id})) {
      select('');
      setNotice('Role deleted.');
      setPage('library');
    }
  }
  function started() {
    dialog.current?.close();
    api.tasks.refresh();
  }
  const problem = error==='unconfirmed' && page==='run' ? 'Check Delegated tasks before starting another run.'
    : error ? messages[error] ?? messages.unavailable : !pending && unavailable ? messages.storage_unavailable : '';
  return <dialog ref={dialog} className="opr-dialog" aria-labelledby={id} onClose={dismiss}>
    <header className="opr-row opr-bar">
      <h1 id={id} tabIndex={-1} ref={heading}>{forbidden?titles.library:titles[page]}</h1>
      {!forbidden && (page!=='remove' || error) && <button type="button" disabled={pending}
        onClick={()=>{if (page==='remove') back();client.refresh()}}>Refresh</button>}
      <form method="dialog"><button type="submit">Close</button></form>
    </header>
    {problem && <p role="alert" className="opr-message">{problem}</p>}
    {!forbidden && <div className="opr-body" key={page} aria-busy={pending}>
      {unavailable ? pending && <p role="status">Loading roles…</p> : <>
        {notice && <p role="status" className="opr-notice">{notice}</p>}
        {page==='library' && <Library snapshot={snapshot} send={client.send} locked={locked}
          selected={selected} select={select} visit={visit} selectedRef={selectedRef}/>}
        {(page==='edit' || page==='create') && <Editor snapshot={snapshot} titleId={id} nameRef={selectedRef}
          role={page==='edit'?role:null} locked={locked} send={client.send} onBack={back} onSaved={saved}/>}
        {page==='remove' && role && <div className="opr-remove">
          <p id={id+'question'}>Delete <strong><bdi>{role.name}</bdi></strong> from your library? This can’t be undone.</p>
          <div className="opr-row opr-actions">
            <button ref={selectedRef} type="button" aria-describedby={id+'question'} disabled={pending} onClick={back}>Keep role</button>
            <button type="button" className="opr-danger" disabled={locked} onClick={remove}>Delete role</button>
          </div>
        </div>}
        {page==='import' && <ProfileImport rows={rows} snapshot={snapshot} send={client.send} onBack={back}/>}
        {page==='run' && <ProfileRun rows={rows} snapshot={snapshot} role={role}
          send={client.send} onBack={back} onStarted={started}/>}
      </>}
    </div>}
  </dialog>;
}

export function ProfilePanel({rows,api,ready}) {
  const [visible,setVisible] = React.useState(false);
  React.useEffect(()=>{if (!ready) setVisible(false)},[ready]);
  return <>
    <button type="button" className="opr-open" aria-haspopup="dialog" disabled={!ready}
      onClick={event=>{event.currentTarget.focus();setVisible(true)}}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="4" width="20" height="16" rx="3"/>
        <circle cx="8.5" cy="10" r="2.2"/><path d="M5 16a3.7 3.7 0 0 1 7 0m3-7h4m-4 5h3"/>
      </svg>
      Roles
    </button>
    {visible && ready && <ProfileDialog rows={rows} api={api} dismiss={()=>setVisible(false)}/>}
  </>;
}
