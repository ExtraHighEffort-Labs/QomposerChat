import { presets, validateAssignment } from '../profile-schema.js';
import { isTeamFile } from '../team-plan.js';
import { fileLines, sourceChoices } from './team-draft.js';

const origins = { builtin:'Built-in', personal:'Personal', project:'Project copy', extension:'Extension copy' };

function compatibleSources(rows, sources, preset) {
  const eligible = new Map(sources.filter(source =>
    (!preset.writable || source.writable) && preset.tools.every(tool => source.tools.includes(tool))
  ).map(source => [source.id, source]));
  return sourceChoices(rows, eligible.keys()).map(choice => ({ ...choice, ...eligible.get(choice.id) }));
}

function assignment(value, preset) {
  const paths = preset.writable ? fileLines(value) : [];
  try {
    return { files:validateAssignment(paths, preset.id) };
  } catch {
    if (!paths.length || paths.length > 16) return { error:'Enter 1–16 files, one per line.' };
    const bad = paths.findIndex(path => !isTeamFile(path));
    return { error:bad >= 0 ? 'Check path '+(bad+1)+'. Use a safe relative path with forward slashes.'
      : 'Remove duplicate or conflicting paths and use consistent capitalization.' };
  }
}

function Field({ as:Control = 'input', label, hint, onValue, ...props }) {
  const id = React.useId();
  const [error, setError] = React.useState('');
  const described = [hint && id+'hint', error && id+'error'].filter(Boolean).join(' ');
  return <div className="opr-run-field">
    <label htmlFor={id}>{label}</label>
    {hint && <small id={id+'hint'}>{hint}</small>}
    <Control {...props} id={id} required aria-describedby={described || undefined} aria-invalid={!!error}
      onInvalid={event => setError(event.currentTarget.validationMessage)}
      onChange={event => {
        event.currentTarget.setCustomValidity('');
        setError('');
        onValue(event.currentTarget.value);
      }}/>
    {error && <small className="opr-run-error" id={id+'error'}>{error}</small>}
  </div>;
}

function Setup({ sources, source, draft, setDraft, preset }) {
  const id = React.useId();
  const min = draft.review ? 3 : 1;
  function field(name) {
    return { name, value:draft[name], onValue:value => setDraft({ ...draft, [name]:value }) };
  }
  return <>
    <Field as="select" label="Source session" {...field('sourceId')} value={source?.id ?? ''} disabled={!sources.length}
      hint={preset.writable ? 'Choose an idle Standard session with Workspace Write in a clean Git project.'
        : 'Choose an idle Standard session. Read-only sessions are eligible.'}>
      <option value="" disabled>Choose a project and session</option>
      {sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </Field>
    {!sources.length ? <p role="status">No compatible session. Open one with the tools above, then refresh Roles.</p>
      : !source && draft.sourceId && <p role="status">That session is unavailable. Choose another source.</p>}
    <Field as="textarea" label="Task" {...field('task')} rows={3} maxLength={4000} dir="auto"
      hint={preset.id === 'read' ? 'Include the exact paths to read. This role cannot search.'
        : 'Describe the goal and how to check the result. Keep secrets out.'}/>
    {preset.writable && <Field as="textarea" label="Editable files" {...field('files')} rows={2}
      hint="One exact project-relative path per line, up to 16. Use forward slashes and no wildcards."
      placeholder="src/example.js" dir="ltr" spellCheck={false} autoCorrect="off" autoCapitalize="none"/>}
    <fieldset>
      <legend>Run limits</legend>
      <div className="opr-run-limits">
        <Field key={min} label={'Request limit ('+min+'–50)'} {...field('requestLimit')}
          type="number" inputMode="numeric" min={min} max={50} step={1}/>
        <Field label="Minutes (1–60)" {...field('minutes')} type="number" inputMode="numeric" min={1} max={60} step={1}/>
      </div>
      {preset.writable && <label className="opr-run-choice" htmlFor={id}>
        <input type="checkbox" name="review" id={id} checked={draft.review}
          onChange={event => setDraft({ ...draft, review:event.currentTarget.checked })}/>
        Add a read-only reviewer within these limits (3 requests minimum)
      </label>}
    </fieldset>
  </>;
}

function Scope({ preset, source, review }) {
  const reader = presets.find(item => item.id === 'research');
  return <div className="opr-run-scope">
    {source && <p>Source permissions · {source.writable ? 'Workspace Write' : 'Read only'} · <code>{source.tools.join(', ')}</code></p>}
    <p><strong>Worker tools</strong> · <code>{preset.tools.join(', ')}</code></p>
    {review && <p><strong>Reviewer tools</strong> · <code>{reader.tools.filter(tool => preset.tools.includes(tool)).join(', ')}</code></p>}
    <p>{preset.description} {preset.writable
      ? 'QomposerChat starts a separate worktree at the clean Git commit. Changes stay there for you to integrate.'
      : 'A fresh session inspects the current workspace, including accessible uncommitted changes. No worktree is created.'}</p>
  </div>;
}

function Preview({ preview, preset }) {
  const { source, role, plan } = preview;
  return <>
    <div>
      <strong>Source session</strong>
      <div><bdi>{source.label}</bdi></div>
      <p>Requests use {source.route === 'account' ? 'your signed-in account' : 'the configured API key'} and may incur charges.</p>
    </div>
    <Scope preset={preset} source={source} review={plan.review}/>
    <div>
      <strong>Role instructions</strong>
      <div className="opr-run-text" dir="auto">{role.instructions}</div>
    </div>
    <div>
      <strong>Task</strong>
      <div className="opr-run-text" dir="auto">{plan.task}</div>
    </div>
    {preset.writable && <div>
      <strong>Editable files · {plan.files.length}</strong>
      <code className="opr-run-text" dir="ltr">{plan.files.join('\n')}</code>
    </div>}
    <div>
      <strong>{plan.requestLimit} {plan.requestLimit === 1 ? 'request' : 'total requests'} · {plan.minutes} min</strong>
      <p>{plan.review ? 'The worker and a separate read-only reviewer share these limits.' : 'One worker, no extra review.'} Failed attempts and retries count.</p>
    </div>
  </>;
}

function changed({ source, role, plan }, current, selected, revision) {
  return revision !== plan.revision || current.id !== role.id || current.instructions !== role.instructions ||
    current.name !== role.name || current.preset !== role.preset || !selected || selected.id !== source.id ||
    selected.revision !== source.revision || selected.route !== source.route || selected.writable !== source.writable ||
    selected.workspace !== source.workspace || selected.label !== source.label ||
    selected.tools.join() !== source.tools.join();
}

function runIssue(snapshot, preview, role, source, failed) {
  if (snapshot.error === 'unconfirmed') return 'The run may already have started. Check Delegated tasks before retrying.';
  if (preview && changed(preview, role, source, snapshot.revision))
    return 'The role library or source changed. Go back and preview again.';
  if (snapshot.busy) return 'Wait for active work to finish, then refresh Roles.';
  if (failed) return 'Check Delegated tasks before retrying. Go back to create a new preview.';
  if (snapshot.error && snapshot.error !== 'invalid') return 'Refresh Roles to check availability before starting.';
  return '';
}

function RunForm({ rows, snapshot, role, preset, send, onBack, onStarted }) {
  const id = React.useId();
  const heading = React.useRef(null), inFlight = React.useRef(false);
  const sources = compatibleSources(rows, snapshot.sources, preset);
  const [draft, setDraft] = React.useState(() => ({
    sourceId:sources.length === 1 ? sources[0].id : '', task:'', files:'', requestLimit:12, minutes:20, review:false,
  }));
  const [preview, setPreview] = React.useState(null);
  const [approved, setApproved] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const source = sources.find(item => item.id === draft.sourceId);
  const displayed = preview?.role ?? role;
  const issue = runIssue(snapshot, preview, role, source, failed);
  const blocked = !!issue || snapshot.pending || starting;

  React.useLayoutEffect(() => { heading.current?.focus(); }, [preview]);
  React.useLayoutEffect(() => { if (blocked) setApproved(false); }, [blocked]);

  async function submit(event) {
    event.preventDefault();
    if (blocked || inFlight.current) return;
    const form = event.currentTarget;
    if (!form.checkValidity()) {
      form.querySelector('input:invalid,textarea:invalid,select:invalid')?.focus();
      return;
    }
    if (!source) return;
    if (!preview) {
      const task = draft.task.trim();
      if (!task.isWellFormed() || !/[^\s\p{Cf}]/u.test(task) ||
          /[\p{Bidi_Control}\p{Cc}\p{Zl}\p{Zp}]/u.test(task.replace(/[\r\n\t]/g, ''))) {
        form.elements.task.setCustomValidity('Enter a task with visible text and no control characters.');
        form.elements.task.reportValidity();
        return;
      }
      const { files, error } = assignment(draft.files, preset);
      if (error) {
        form.elements.files.setCustomValidity(error);
        form.elements.files.reportValidity();
        return;
      }
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      setPreview({ source, role, plan:{
        revision:snapshot.revision, id:Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join(''),
        roleId:role.id, sourceId:source.id, sourceRevision:source.revision, task, files,
        requestLimit:Number(draft.requestLimit), minutes:Number(draft.minutes), review:preset.writable && draft.review,
      } });
      return;
    }
    if (!approved) return;
    inFlight.current = true;
    setStarting(true);
    setApproved(false);
    let ok = false;
    try { ok = await send({ action:'delegate', confirmed:true, ...preview.plan }); }
    catch { /* The server may already have accepted this ID. */ }
    if (ok) return onStarted();
    inFlight.current = false;
    setStarting(false);
    setFailed(true);
  }

  function back() {
    if (!preview) return onBack();
    setApproved(false);
    setFailed(false);
    setPreview(null);
  }

  return <form className="opr-run" method="dialog" aria-labelledby={id+'title'} noValidate onSubmit={submit}>
    <div>
      <h2 ref={heading} tabIndex={-1} id={id+'title'}>{preview ? 'Preview run' : 'Delegate task'} · <bdi>{displayed.name}</bdi></h2>
      <p>{preset.label} · {origins[displayed.origin]}</p>
    </div>
    {preview ? <>
      <Preview preview={preview} preset={preset}/>
      <label className="opr-run-choice opr-run-consent" htmlFor={id+'confirm'}>
        <input name="confirm" type="checkbox" id={id+'confirm'} required checked={approved} disabled={blocked}
          onChange={event => setApproved(event.currentTarget.checked)}/>
        I approve {preset.writable ? 'changes only to the files listed above' : 'this read-only inspection'} and
        up to {preview.plan.requestLimit} model {preview.plan.requestLimit === 1 ? 'request' : 'requests'} for this run.
      </label>
    </> : <>
      <Scope preset={preset} source={source} review={draft.review}/>
      <Setup {...{ sources, source, draft, setDraft, preset }}/>
    </>}
    {issue && <p className="opr-run-error" role="alert">{issue}</p>}
    <div className="opr-run-actions">
      <button type="button" disabled={starting} onClick={back}>{preview ? 'Back' : 'Back to library'}</button>
      <button type="submit" className="od-primary" disabled={blocked || !sources.length || (!!preview && !approved)}>
        {starting ? 'Starting…' : preview ? 'Start task' : 'Preview run'}
      </button>
    </div>
  </form>;
}

export function ProfileRun({ rows, snapshot, role, send, onBack, onStarted }) {
  if (snapshot.error === 'forbidden') return null;
  const current = snapshot.roles.find(item => item.id === role?.id);
  const preset = presets.find(item => item.id === current?.preset);
  if (snapshot.unavailable || !current?.enabled || !preset || snapshot.disabledPresets.includes(preset.id))
    return <div className="opr-run">
      <p role="alert">This role or permission preset is unavailable. Return to Roles and refresh.</p>
      <div className="opr-run-actions"><button type="button" onClick={() => onBack()}>Back to library</button></div>
    </div>;
  return <RunForm key={current.id+':'+current.preset} role={current}
    {...{ rows, snapshot, preset, send, onBack, onStarted }}/>;
}
