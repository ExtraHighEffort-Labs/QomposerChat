import { nameKey, presets } from '../profile-schema.js';
import { sourceChoices } from './team-draft.js';

function ReviewRole({ snapshot, source, onCopy }) {
  const id = React.useId(), title = React.useRef(null);
  const [index, setIndex] = React.useState(0);
  const [reviewed, setReviewed] = React.useState(null);
  const { roles, digest, kind } = snapshot.preview;
  const role = roles[index];
  const preset = presets.find(item => item.id === role.preset);
  const duplicate = snapshot.roles.some(item => nameKey(item.name) === nameKey(role.name));
  const full = snapshot.roles.filter(item => item.origin !== 'builtin').length >= 32;
  const blocked = duplicate || full;
  React.useLayoutEffect(() => { title.current.focus(); }, []);

  function copy(event) {
    event.preventDefault();
    if (!blocked && reviewed === role) onCopy(index);
  }

  return <form method="dialog" className="opi-review" aria-labelledby={id} onSubmit={copy}>
    <div>
      <h2 tabIndex={-1} ref={title} id={id}>Review role</h2>
      <p>{kind === 'project'
        ? <>Project data · <bdi>{source.label}</bdi> · <code>.orbit/roles.json</code></>
        : <>Launcher-pinned extension · <code>pro/extensions/roles.wasm</code></>}</p>
      <p className="opi-hash">SHA-256 <code dir="ltr">{digest}</code></p>
    </div>
    {roles.length > 1 && <div className="opi-field">
      <label htmlFor={id+'role'}>Role to copy</label>
      <select id={id+'role'} name="index" value={index} onChange={event => {
        setIndex(Number(event.target.value));
        setReviewed(null);
      }}>
        {roles.map((item,i) => <option key={i} value={i}>{i+1} · {item.name}</option>)}
      </select>
    </div>}
    <div className="opi-definition">
      <h3><bdi>{role.name}</bdi></h3>
      <p><strong>{preset.label}</strong> · Tools <code>{preset.tools.join(', ')}</code></p>
      <p>{preset.description}</p>
      {snapshot.disabledPresets.includes(preset.id) &&
        <p className="opi-warning">This preset is disabled. Copying the role leaves it disabled.</p>}
      <strong>Instructions</strong>
      <div className="opi-instructions" dir="auto">{role.instructions}</div>
    </div>
    {blocked ? <p role="status" className="opi-warning">{full
      ? 'Your library is full. Remove a saved role before importing another.'
      : 'This name is already in your library. Choose another role or change its name at the source.'}</p> :
      <label className="opi-option" htmlFor={id+'review'}>
        <input id={id+'review'} type="checkbox" name="review" required checked={reviewed === role}
          onChange={event => setReviewed(event.target.checked ? role : null)}/>
        I reviewed this role’s instructions and tools.
      </label>}
    <div className="opi-actions">
      <button className="opr-primary" type="submit" aria-describedby={id+'copy'}
        disabled={blocked || reviewed !== role}>Import disabled copy</button>
      <p id={id+'copy'}>Enable it separately in your library. Later source changes won’t affect your copy.</p>
    </div>
  </form>;
}

export function ProfileImport({ rows, snapshot, send, onBack }) {
  const id = React.useId(), inFlight = React.useRef(false);
  const { sources, extension, revision, preview, pending, unavailable, error } = snapshot;
  const readable = sources.filter(item => item.tools.includes('read'));
  const choices = sourceChoices(rows, readable.map(item => item.id));
  const [kind, setKind] = React.useState('project');
  const [sourceId, setSourceId] = React.useState(() => choices.length === 1 ? choices[0].id : '');
  const [request, setRequest] = React.useState(null);
  const project = kind === 'project';
  const source = project && choices.find(item => item.id === sourceId);
  const sourceRevision = source && readable.find(item => item.id === source.id)?.revision;
  const origin = project ? { kind, sourceId } : { kind };
  const waiting = pending || !!request?.action;
  const locked = waiting || unavailable || ['forbidden','unconfirmed','unavailable','storage_unavailable',
    'stale_revision','stale_id','profile_unavailable'].includes(error);
  const available = !locked && (project ? !!sourceRevision : extension === 'ready');

  // A cached preview never opens on mount. Bind each explicit read to the
  // selected session and library, even if a source disappears and returns.
  const context = JSON.stringify([revision,kind,project
    ? [sourceId,sourceRevision,source?.workspace,source?.label] : extension]);
  const current = request?.context === context && available && !error && preview?.kind === kind &&
    preview.sourceId === origin.sourceId;
  React.useLayoutEffect(() => {
    if (request?.context && !current) setRequest({ stale:true });
  }, [request,current]);

  async function submit(index) {
    const copy = index !== undefined;
    if (inFlight.current || !available || (copy && !current)) return;
    inFlight.current = true;
    const body = copy ? { action:'import', ...origin, revision, digest:preview.digest, index }
      : { action:'preview', ...origin };
    setRequest({ action:body.action });
    let ok = false;
    try {
      ok = await send(body);
    } finally {
      inFlight.current = false;
      setRequest(ok && !copy ? { context } : null);
    }
    if (ok && copy) onBack();
  }

  if (error === 'forbidden') return null;
  return <div className="opi-import">
    <form method="dialog" aria-label="Preview roles" onSubmit={event => {
      event.preventDefault();
      submit();
    }}>
      <fieldset disabled={waiting}>
        <legend>Import from</legend>
        <div className="opi-sources">
          <label className="opi-option" htmlFor={id+'project'}>
            <input type="radio" name="kind" id={id+'project'} value="project" checked={project}
              onChange={() => { setKind('project'); setRequest(null); }}/>
            Project file
          </label>
          <label className="opi-option" htmlFor={id+'extension'}>
            <input type="radio" name="kind" id={id+'extension'} value="extension" checked={!project}
              disabled={extension !== 'ready'} onChange={() => { setKind('extension'); setRequest(null); }}/>
            Extension
          </label>
        </div>
        {extension !== 'ready' && <p>{extension === 'off'
          ? 'Role extensions are off in the launcher.'
          : 'The launcher needs a trusted SHA-256 pin before this extension can run.'}</p>}
      </fieldset>
      {project ? <div className="opi-field">
        <label htmlFor={id+'source'}>Source session</label>
        <select id={id+'source'} name="sourceId" required disabled={waiting || !choices.length}
          value={source?.id ?? ''} onChange={event => { setSourceId(event.target.value); setRequest(null); }}>
          <option disabled value="">Choose a session</option>
          {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        {!choices.length ? <p role="status">Open a project session with read access, then refresh.</p> :
          !source && sourceId && <p role="status">The selected session is unavailable. Choose another session.</p>}
        <p id={id+'origin'}>Preview and import read only <code>.orbit/roles.json</code> in this project. No project code runs.</p>
      </div> : <p id={id+'origin'}>Preview and import each run <code>pro/extensions/roles.wasm</code> from your QomposerChat home
        in isolation. QomposerChat checks the file against the launcher’s SHA-256 pin before each run.</p>}
      <div className="opi-actions">
        <button type="button" disabled={waiting} onClick={() => onBack()}>Back to library</button>
        <button type="submit" className={current ? undefined : 'opr-primary'} aria-describedby={id+'origin'} disabled={!available}>
          {request?.action === 'preview' ? 'Previewing…' : project ? 'Preview project roles' : 'Preview extension roles'}
        </button>
      </div>
    </form>
    {request?.stale && !error && <p role="status">The preview expired. Preview again to review the latest roles.</p>}
    {request?.action === 'import' && <p role="status">Saving a disabled copy…</p>}
    {current && <ReviewRole key={preview.digest} source={source} snapshot={snapshot} onCopy={submit}/>}
  </div>;
}
