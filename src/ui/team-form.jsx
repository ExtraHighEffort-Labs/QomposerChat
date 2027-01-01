import { isTeamFile, teamRoles } from '../team-plan.js';
import { presets } from '../profile-schema.js';
import { createProfileClient } from './profile-client.js';
import { teamProfilesEnabled } from './team-client.js';
import {
  addTask, availableChecks, draftTasks, fileLines, newTeamDraft, previewProblem, previewTeam,
  removeTask, sharedFiles, sourceChoices, teamProfileChoices, writer,
} from './team-draft.js';

const roles = { researcher:'Researcher', implementer:'Implementer', integrator:'Integrator',
  tester:'Tester', reviewer:'Reviewer' };
const origins = { builtin:'Built-in', personal:'Personal', project:'Project copy', extension:'Extension copy' };
const gates = { completion:'On completion', approval:'Owner approval', tests:'Tests must pass' };
const numberOf = (tasks, id) => tasks.findIndex(task => task.id === id) + 1;

function fileError(value) {
  const files = fileLines(value);
  if (!files.length || files.length > 16) return 'Enter 1–16 files, one per line.';
  const bad = files.findIndex(file => !isTeamFile(file));
  if (bad >= 0) return 'Check path ' + (bad + 1) + '. Use an exact, safe relative path with forward slashes.';
  if (new Set(files).size !== files.length) return 'Remove duplicate file names.';
  return '';
}

function Field({ as:Control = 'input', label, hint, onValue, validate, ...props }) {
  const id = React.useId();
  const [error, setError] = React.useState('');
  const described = [hint && id+'hint', error && id+'error'].filter(Boolean).join(' ');
  return <div className="otf-field">
    <label htmlFor={id}>{label}</label>
    {hint && <span className="otf-hint" id={id+'hint'}>{hint}</span>}
    <Control {...props} id={id} required aria-invalid={!!error} aria-describedby={described || undefined}
      onInvalid={event => setError(event.currentTarget.validationMessage)}
      onBlur={event => {
        const field = event.currentTarget;
        if (field.matches(':user-invalid')) setError(field.validationMessage);
      }}
      onChange={event => {
        const field = event.currentTarget, value = field.value;
        field.setCustomValidity(validate?.(value) || (value && !value.trim() ? 'Enter more than spaces.' : ''));
        if (error) setError(field.validationMessage);
        onValue(value);
      }}/>
    {error && <span id={id+'error'} className="otf-error">{error}</span>}
  </div>;
}

function Dependencies({ task, tasks, update }) {
  const id = React.useId();
  const tester = task.role === 'tester';
  const options = tasks.filter(other => other !== task && other.role !== 'reviewer' &&
    !(writer(task) && other.role === 'tester') && !(tester && writer(other)));
  return <>
    {tester && <p>Runs after all writers. The check must pass before dependent tasks can start.</p>}
    {options.length > 0 && <fieldset className="otf-deps">
      <legend>{tester ? 'Also wait for' : 'Depends on'} <span className="otf-hint">(optional)</span></legend>
      {options.map(other => <label className="otf-choice" key={other.id} htmlFor={id+other.id}>
        <input type="checkbox" id={id+other.id} name={task.id+'-depends'} value={other.id}
          checked={task.dependsOn.includes(other.id)}
          onChange={event => update({ dependsOn: event.target.checked
            ? [...task.dependsOn, other.id] : task.dependsOn.filter(item => item !== other.id) })}/>
        {numberOf(tasks, other.id)} · {other.title.trim() || roles[other.role]}
      </label>)}
    </fieldset>}
  </>;
}

function TaskEditor({ task, tasks, checks, expanded, toggle, update, remove }) {
  const id = React.useId();
  const reviewer = task.role === 'reviewer', tester = task.role === 'tester';
  const number = numberOf(tasks, task.id);
  const input = key => ({ name:task.id+'-'+key, value:task[key], onValue:value => update({ [key]:value }) });
  return <div className="otf-task" data-task={task.id}>
    <button type="button" className="otf-summary" aria-controls={id} aria-expanded={expanded} onClick={toggle}>
      <span className="otf-number">{number}</span>
      <span className="otf-title">{task.title.trim() || 'New task'}</span>
      <span className="otf-role">{roles[task.role]}{reviewer && ' · Required'}</span>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </button>
    <div id={id} hidden={!expanded}>
      <fieldset className="otf-body">
        <legend className="otf-sr">Task {number} · {roles[task.role]}</legend>
        <div className="otf-fields">
          <Field label="Task title" {...input('title')} maxLength={80} placeholder="What needs to change?"/>
          {!reviewer && !tester && <div className="otf-pair">
            <Field as="select" label="Role" {...input('role')} onValue={role => update({
              role, dependsOn:task.dependsOn.filter(dep => role === 'researcher' ||
                tasks.find(other => other.id === dep)?.role !== 'tester'),
            })}>
              {teamRoles.filter(role => !['reviewer','tester'].includes(role)).map(role =>
                <option key={role} value={role}>{roles[role]}</option>)}
            </Field>
            <Field as="select" label="Gate" {...input('gate')}>
              <option value="completion">Continue when done</option>
              <option value="approval">Wait for my approval</option>
            </Field>
          </div>}
        </div>
        <Field as="textarea" label="Brief" {...input('brief')} rows={2} maxLength={2000}
          placeholder="Describe the work and how to tell when it’s done."/>
        {writer(task) && <Field as="textarea" label="Assigned files" {...input('files')} rows={2}
          hint="One exact project path per line, up to 16. No folders or wildcards."
          className="otf-paths" validate={fileError} placeholder="src/example.js" dir="ltr"
          spellCheck={false} autoCapitalize="none" autoCorrect="off"/>}
        {task.role === 'researcher' && <p>Read-only research. This task cannot edit files.</p>}
        {tester && <Field as="select" label="Test command" {...input('check')}
          value={checks.some(item => item.id === task.check) ? task.check : ''}>
          <option value="" disabled>Choose a check</option>
          {checks.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </Field>}
        {reviewer
          ? <p>This read-only reviewer waits for every other task. You decide whether to approve the result.</p>
          : <Dependencies task={task} tasks={tasks} update={update}/>}
        {!reviewer && tasks.length > 2 && <button className="otf-remove" type="button"
          aria-label={'Remove task '+number} onClick={remove}>Remove task</button>}
      </fieldset>
    </div>
  </div>;
}

function SharedFiles({ shared }) {
  if (!shared.length) return null;
  return <ul className="otf-shared">
    {shared.map(([path, ids]) => <li key={path}>
      <code dir="ltr">{path}</code> · Tasks {ids.join(', ')}
    </li>)}
  </ul>;
}

function ProfileField({ task, options, value, choose, disabled }) {
  const id = React.useId();
  const role = options.find(item => item.id === value);
  const preset = role && presets.find(item => item.id === role.preset);
  return <div className="otf-field otf-profile">
    <label htmlFor={id}>Saved role for {task.id}</label>
    <select id={id} name={task.id+'-profile'} value={value || ''} disabled={disabled} autoComplete="off"
      aria-describedby={role ? id+'details' : undefined} onChange={event => choose(task.id, event.target.value)}>
      <option value="">Standard {task.role}</option>
      {options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>
    {role && <div id={id+'details'} className="otf-permissions">
      <strong><bdi>{role.name}</bdi> · {origins[role.origin]}</strong>
      <p>{preset.label} · {preset.tools.join(', ')}</p>
      <p>{preset.description}</p>
      <div className="otf-brief" dir="auto">{role.instructions}</div>
    </div>}
  </div>;
}

function Preview({ review, profiles, bindings, choose, starting, children }) {
  const { plan, source, waves, shared, commands } = review;
  return <div className="otf-stack otf-preview">
    <div>
      <h2>{plan.title}</h2>
      <p>{source.label}</p>
    </div>
    <div className="otf-budget">
      <strong>{plan.requestLimit} total requests · {plan.minutes} min · Up to {plan.concurrency} at once</strong>
      <p>All tasks share these limits. Retries, context compaction and any repair count toward the total.</p>
    </div>
    {children}
    <div>
      <h3>Expected order</h3>
      <p>Tasks in a group can run together. Independent work finishes before QomposerChat pauses for approval. A failed check blocks dependent tasks.</p>
    </div>
    <ol className="otf-waves" role="list">
      {waves.map((wave, index) => <li key={index}>
        <h4>Group {index+1}{wave.length > 1 && ' · Parallel'}</h4>
        {wave.map(task => <div key={task.id} className="otf-result">
          <strong>{task.id} · {task.title}</strong>
          <p>{roles[task.role]} · {gates[task.gate]}
            {!!task.dependsOn.length && ' · After '+task.dependsOn.join(', ')}</p>
          {task.files.map(file => <code key={file} dir="ltr">{file}</code>)}
          {profiles.has(task.id) && <ProfileField task={task} options={profiles.get(task.id)}
            value={bindings.get(task.id)} choose={choose} disabled={starting}/>}
          {task.check && <code className="otf-command" dir="ltr">{commands.get(task.check)}</code>}
          <details><summary>Brief<span className="otf-sr"> for task {task.id}</span></summary>
            <div className="otf-brief">{task.brief}</div>
          </details>
        </div>)}
      </li>)}
    </ol>
    {shared.length ? <div>
      <h3>Shared files · Edits run in order</h3>
      <SharedFiles shared={shared}/>
    </div> : <p>No overlapping file assignments.</p>}
    {!commands.size && <p className="otf-warning">No automated checks. The final review still needs your approval.</p>}
    {commands.has('package-json') && <p>The package.json check only verifies the manifest. It does not run the test suite.</p>}
    {!!commands.size && <p className="otf-warning">Tests can run untrusted project code and read local files. Only run checks in a workspace you trust.</p>}
  </div>;
}

export function TeamForm({ rows, snapshot, onStart, onCancel }) {
  const id = React.useId();
  const form = React.useRef(null), focus = React.useRef(null), inFlight = React.useRef(false);
  const choices = sourceChoices(rows, snapshot.sources);
  const checks = availableChecks(snapshot.checks);
  const limit = Math.min(4, snapshot.concurrency);
  const [draft, setDraft] = React.useState(() => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const teamId = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
    return newTeamDraft(teamId, choices, limit);
  });
  const [expanded, setExpanded] = React.useState('t1');
  const [review, setReview] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [approval, setApproval] = React.useState(null);
  const liveApproval = React.useRef(null);
  const [starting, setStarting] = React.useState(false);
  const profileClient = React.useRef(null);
  const [library, setLibrary] = React.useState(null);
  const [bindings, setBindings] = React.useState(() => new Map());
  const { tasks } = draft;
  const source = choices.find(item => item.id === draft.sourceId);
  const issue = review && previewProblem(review, choices, checks, snapshot);
  const enabled = !!review && teamProfilesEnabled();
  const options = teamProfileChoices(review?.plan, enabled && library);
  const profileSource = options.size ? library.sources.find(item => item.id === review.plan.sourceId) : undefined;
  const bound = !!profileSource && bindings.size > 0 && [...bindings].every(([taskId, roleId]) =>
    options.get(taskId)?.some(role => role.id === roleId));
  const canApprove = !issue && !starting && (!library || bound);
  const approved = !!approval && approval.review === review && approval.bindings === bindings &&
    approval.profiles?.revision === library?.revision && approval.profiles?.sourceRevision === profileSource?.revision &&
    approval.route === profileSource?.route;
  const canStart = review && approved && canApprove && !snapshot.pending;
  const full = tasks.length === 8;

  function consent(checked) {
    // Capture exactly what was reviewed. Invalidate even a queued click
    // immediately when the selection changes or the library reloads.
    const next = checked && canApprove ? { review, bindings } : null;
    if (next && library) {
      next.route = profileSource.route;
      next.profiles = { revision:library.revision, sourceRevision:profileSource.revision,
        bindings:[...bindings].map(([taskId, roleId]) => ({ taskId, roleId })) };
    }
    liveApproval.current = next;
    setApproval(next);
  }

  function disconnectProfiles() {
    const client = profileClient.current;
    profileClient.current = null;
    client?.dispose();
  }
  React.useEffect(() => disconnectProfiles, []);
  React.useLayoutEffect(() => {
    if (approval && (!canApprove || !approved)) consent(false);
    if (focus.current) {
      form.current.querySelector(focus.current)?.focus();
      focus.current = null;
    }
  });

  function toggleProfiles(on) {
    disconnectProfiles();
    consent(false);
    setBindings(new Map());
    setLibrary(null);
    if (!on || !enabled) return;
    const client = createProfileClient(next => {
      if (profileClient.current !== client) return;
      setLibrary(next);
      setBindings(new Map());
      consent(false);
    });
    profileClient.current = client;
    client.connect();
  }
  function choose(taskId, roleId) {
    const next = new Map(bindings);
    if (roleId) next.set(taskId, roleId);
    else next.delete(taskId);
    setBindings(next);
    consent(false);
  }

  function change(patch) {
    setError(null);
    setDraft({ ...draft, ...patch });
  }
  function field(name) {
    return { name, value:draft[name], onValue:value => change({ [name]:value }) };
  }
  function add(role) {
    if (full) return;
    const next = addTask(tasks, role);
    const added = next.find(task => !tasks.includes(task));
    change({ tasks:next });
    setExpanded(added.id);
    focus.current = '[name="'+added.id+(role === 'tester' ? '-check' : '-title')+'"]';
  }
  function showStep(next) {
    toggleProfiles(false);
    setReview(next);
    setError(null);
    focus.current = '.otf-steps';
  }
  function preview(event) {
    event.preventDefault();
    if (review || inFlight.current) return;
    const editor = event.currentTarget;
    if (!editor.checkValidity()) {
      const invalid = editor.querySelector('input:invalid,textarea:invalid,select:invalid');
      const task = invalid?.closest('[data-task]')?.dataset.task;
      if (task && task !== expanded) {
        focus.current = '[name="'+invalid.name+'"]';
        setExpanded(task);
      } else invalid?.focus();
      return;
    }
    try {
      showStep(previewTeam(draft, choices, checks, limit));
    } catch (failure) {
      setError(failure);
      focus.current = '.otf-problem';
    }
  }
  async function start() {
    if (!canStart || liveApproval.current !== approval || inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setError(null);
    const { profiles } = approval;
    consent(false);
    try {
      if (await (profiles ? onStart(review.plan, profiles) : onStart(review.plan))) return;
    } catch {
      // An interrupted response is ambiguous. Never retry on the owner's behalf.
    }
    inFlight.current = false;
    setStarting(false);
    if (profiles) {
      setBindings(new Map());
      setLibrary({ error:'unconfirmed' });
    }
    setError(Error('Could not confirm the start. Check team activity before trying again.'));
  }

  return <form className="otf-form otf-stack" ref={form} method="dialog" noValidate
    aria-label="Team plan" onSubmit={preview}>
    <ol className="otf-steps" role="list" aria-label="Team setup" tabIndex={-1}>
      <li aria-current={!review ? 'step' : undefined}>1 · Tasks</li>
      <li aria-current={review ? 'step' : undefined}>2 · Preview</li>
    </ol>
    {!review ? <>
      <div className="otf-pair">
        <Field as="select" label="Source session" {...field('sourceId')} value={source?.id ?? ''}>
          <option value="" disabled>Choose a session</option>
          {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </Field>
        <Field label="Team title" {...field('title')} maxLength={100} placeholder="Name this run"/>
      </div>
      {!choices.length ? <p role="status">Open an idle Standard session with Workspace Write in a clean Git project.</p>
        : draft.sourceId && !source && <p role="status">This session is unavailable. Choose another source.</p>}
      <div className="otf-list">
        <div>
          <h2>Tasks · {tasks.length} of 8</h2>
          <p>Independent tasks can run in parallel. Add dependencies for shared files or handoffs.</p>
        </div>
        {tasks.map(task => <TaskEditor key={task.id} task={task} tasks={tasks} checks={checks}
          expanded={expanded === task.id} toggle={() => setExpanded(expanded === task.id ? '' : task.id)}
          update={patch => change({ tasks:tasks.map(item => item === task ? { ...item, ...patch } : item) })}
          remove={() => {
            change({ tasks:removeTask(tasks, task.id) });
            setExpanded('');
            focus.current = '.otf-add';
          }}/>)}
        <div className="otf-actions">
          <button type="button" className="otf-add" disabled={full} onClick={() => add('implementer')}>Add task</button>
          <button type="button" disabled={full || !checks.length} onClick={() => add('tester')}>Add check</button>
          {!checks.length && <span className="otf-hint">No checks available</span>}
        </div>
      </div>
      <fieldset className="otf-limits">
        <legend>Shared limits</legend>
        <div className="otf-columns">
          <Field label="Total requests" {...field('requestLimit')} type="number" inputMode="numeric" min={2*tasks.length} max={100}/>
          <Field label="Minutes" {...field('minutes')} type="number" inputMode="numeric" min={1} max={60}/>
          <Field label="Concurrency" {...field('concurrency')} type="number" inputMode="numeric" min={1} max={limit}/>
        </div>
        <p>Allow at least {2*tasks.length} requests, two per task. This host can run up to {limit} at once.</p>
      </fieldset>
    </> : <>
      <Preview review={review} profiles={options} bindings={bindings} choose={choose} starting={starting}>
        {enabled && <div>
          <div className="otf-actions">
            <label className="otf-choice" htmlFor={id+'roles'}>
              <input id={id+'roles'} name="useRoles" type="checkbox" checked={!!library} disabled={starting}
                autoComplete="off" onChange={event => toggleProfiles(event.target.checked)}/>
              Use saved roles
            </label>
            {library && library.error !== 'forbidden' && <button type="button" disabled={starting || library.pending}
              onClick={() => profileClient.current.refresh()}>Reload roles</button>}
          </div>
          {library && <p role="status">{library.pending ? 'Loading roles…' :
            library.error === 'forbidden' ? 'Sign in again as the owner to use saved roles.' :
            library.error || library.unavailable ? 'Reload roles or turn off saved roles to continue.' :
            !options.size ? 'No enabled roles fit these tasks and source permissions. Turn off saved roles to continue.' :
            'Choose a role for at least one task below. Editing the plan or reloading roles clears your selections.'}</p>}
          {profileSource && <p id={id+'billing'}>Model requests will use <strong>
            {profileSource.route === 'account' ? 'your signed-in account' : 'the configured API key'}
          </strong>.</p>}
        </div>}
      </Preview>
      <p id={id+'scope'}>QomposerChat uses one isolated worktree from committed files. Keep the source chat idle and leave its model and permissions unchanged until the team finishes. Changing them can end the run. Nothing merges automatically. Model requests may incur charges.</p>
      <label className="otf-choice otf-consent" htmlFor={id+'confirm'}>
        <input id={id+'confirm'} name="confirm" type="checkbox" checked={approved} required
          disabled={!canApprove} aria-describedby={profileSource ? id+'scope '+id+'billing' : id+'scope'}
          onChange={event => consent(event.target.checked)}/>
        I approve this plan{bound ? ', the selected roles and permissions' : ''}{review.commands.size ? ', the commands shown' : ''} and up to {review.plan.requestLimit} model requests.
      </label>
    </>}
    {(error || issue) && <div className="otf-problem otf-error" role="alert" tabIndex={-1}>
      {issue || error.message}
      {error?.code === 'file_conflict' && <SharedFiles shared={sharedFiles(draftTasks(tasks))}/>}
    </div>}
    <div className="otf-actions otf-footer">
      <button type="button" disabled={starting} onClick={() => onCancel()}>Cancel</button>
      {review ? <>
        <button type="button" disabled={starting} onClick={() => showStep(null)}>Back to edit</button>
        <button className="otf-primary" type="button" onClick={start} disabled={!canStart}>
          {starting ? 'Starting…' : 'Start team'}
        </button>
      </> : <button className="otf-primary" type="submit">Preview plan</button>}
    </div>
  </form>;
}
