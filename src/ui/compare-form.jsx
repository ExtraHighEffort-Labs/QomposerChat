import { minimumRequests, validateComparison } from '../compare-plan.js';
import { isTeamFile } from '../team-plan.js';
import { availableChecks, fileLines, sourceChoices } from './team-draft.js';

const models = { flash:'Flash', architect:'Architect + Flash' };
const steps = ['Task', 'Approaches', 'Preview'];
const letters = 'abcd';

function newDraft(sources, limit) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    id:Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join(''),
    sourceId:sources.length === 1 ? sources[0].id : '', title:'', brief:'', files:'', check:'',
    requestLimit:24, minutes:20, concurrency:Math.min(2, limit), review:false,
    paired:false, sharedFocus:'Meet the task requirements with a focused, easy-to-test change.',
    variants:[
      {id:'a', name:'Simplest', mode:'flash', focus:'Make the smallest clear change.'},
      {id:'b', name:'Fastest', mode:'flash', focus:'Minimize runtime on large inputs.'},
      {id:'c', name:'Maintainable', mode:'flash', focus:'Keep the logic easy to test and extend.'},
    ],
  };
}

// Keep custom edits when switching experiments. The pair always shares one focus.
function toPlan({ paired, sharedFocus, variants, ...draft }, limit) {
  const alternatives = paired
    ? Object.entries(models).map(([mode,name]) => ({ mode, name, focus:sharedFocus }))
    : variants;
  return {
    ...draft, files:fileLines(draft.files), requestLimit:Number(draft.requestLimit),
    minutes:Number(draft.minutes), concurrency:Math.min(Number(draft.concurrency), limit, alternatives.length),
    variants:alternatives.map((item,i) => ({ ...item, id:letters[i] })),
  };
}

function previewIssue(preview, source, check, snapshot) {
  if (snapshot.comparisons.some(item => item.id === preview.plan.id))
    return 'This comparison was already submitted. Return to the results to check its progress.';
  if (snapshot.historyUnavailable || snapshot.historyFull || snapshot.error)
    return 'Refresh to check comparison activity before starting.';
  if (snapshot.busy) return 'Wait for the active work to finish before starting a comparison.';
  if (!source || source.revision!==preview.source.revision || source.route!==preview.source.route ||
      source.id !== preview.source.id || source.workspace !== preview.source.workspace ||
      source.label !== preview.source.label) return 'The source session changed. Go back and check the source.';
  if (!check || check.id !== preview.check.id || check.command !== preview.check.command ||
      check.label !== preview.check.label) return 'The check changed. Go back and review the new command.';
  if (preview.plan.concurrency > snapshot.concurrency) return 'The host limit changed. Go back and review the limits.';
  return '';
}

function fileProblem(value) {
  const files = fileLines(value);
  if (!files.length || files.length > 16) return 'Enter 1–16 files, one per line.';
  const index = files.findIndex(file => !isTeamFile(file));
  if (index >= 0) return 'Check path '+(index+1)+'. Use a safe relative path with forward slashes.';
  if (new Set(files).size !== files.length) return 'List each file only once.';
}

function Field({ as:Control = 'input', label, hint, onValue, validate, ...props }) {
  const id = React.useId();
  const ref = React.useRef(null);
  const [error, setError] = React.useState('');
  const described = [hint && id+'hint', error && id+'error'].filter(Boolean).join(' ');
  // A preset switch can restore an edited field or change a limit without typing.
  React.useLayoutEffect(() => {
    const input = ref.current;
    const problem = validate?.(input.value) || (input.value && !input.value.trim() && 'Enter more than spaces.');
    input.setCustomValidity(problem || '');
    if (error && error !== input.validationMessage) setError(input.validationMessage);
  }, [props.value, props.min, props.max, validate, error]);
  return <div className="otf-field">
    <label htmlFor={id}>{label}</label>
    {hint && <span className="otf-hint" id={id+'hint'}>{hint}</span>}
    <Control {...props} ref={ref} id={id} required aria-invalid={!!error} aria-describedby={described || undefined}
      onInvalid={event => setError(event.currentTarget.validationMessage)}
      onBlur={event => {
        const input = event.currentTarget;
        if (input.matches(':user-invalid')) setError(input.validationMessage);
      }}
      onChange={event => onValue(event.currentTarget.value)}/>
    {error && <span className="otf-error" id={id+'error'}>{error}</span>}
  </div>;
}

function CheckCommand({ check }) {
  return <div className="ocf-check">
    <code dir="ltr">{check.command}</code>
    {check.id === 'package-json'
      ? <p className="otf-warning">This only checks that package.json loads. It skips the project test suite.</p>
      : <p className="otf-warning">Tests can run project code and read local files. Only use a trusted project.</p>}
  </div>;
}

function Task({ field, sources, source, checks, check }) {
  return <>
    <div className="otf-pair">
      <Field as="select" label="Source session" {...field('sourceId')} value={source?.id ?? ''}>
        <option disabled value="">Choose a session</option>
        {sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </Field>
      <Field label="Comparison title" {...field('title')} maxLength={100} placeholder="Name this experiment"/>
    </div>
    {!sources.length ? <p role="status">Open an idle Standard session with Workspace Write and Ask in a clean Git project, then refresh.</p>
      : !source && field('sourceId').value && <p role="status">The selected session is unavailable. Choose another source.</p>}
    <Field as="textarea" label="Shared task" {...field('brief')} rows={3} maxLength={2000}
      hint="Give every approach the same goal and acceptance criteria. Keep secrets out."
      placeholder="What should change, and how will you know it works?"/>
    <Field as="textarea" label="Editable files" {...field('files')} rows={2} className="otf-paths" validate={fileProblem}
      hint="One exact project-relative path per line, up to 16. Use forward slashes and no wildcards."
      placeholder="src/example.js" dir="ltr" spellCheck={false} autoCorrect="off" autoCapitalize="none"/>
    <div className="ocf-check">
      <Field as="select" label="Shared check" {...field('check')} value={check?.id ?? ''}>
        <option value="" disabled>Choose a check</option>
        {checks.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
      </Field>
      {check && <CheckCommand check={check}/>}
      {!checks.length && <p role="status">No checks available. Refresh to try again.</p>}
    </div>
    <p>Each approach gets a separate Git worktree at the same clean commit. Setup uses no model requests.</p>
  </>;
}

function Approaches({ draft, field, change, focus }) {
  const id = React.useId();
  const { paired, variants } = draft;
  function add() {
    const key = [...letters].find(key => !variants.some(item => item.id === key));
    if (!key) return;
    focus.current = '[name="'+key+'-name"]';
    change({ variants:[...variants, { id:key, name:'', focus:'', mode:'flash' }] });
  }
  return <>
    <fieldset>
      <legend className="otf-sr">Experiment</legend>
      <div className="otf-pair">
        {[false,true].map(pair => <label className="ocf-preset" key={String(pair)} htmlFor={id+pair}>
          <input type="radio" id={id+pair} name="experiment" value={pair ? 'paired' : 'custom'}
            checked={paired === pair} onChange={() => change({ paired:pair })}/>
          <span>{pair ? 'Flash vs Architect + Flash' : 'Custom approaches'}
            <span className="otf-hint">{pair ? 'Same focus, with and without a V4 Pro plan.' : 'Try 2–4 priorities, such as speed or simplicity.'}</span>
          </span>
        </label>)}
      </div>
    </fieldset>
    {paired ? <Field label="Shared focus" {...field('sharedFocus')} maxLength={300}/> :
      <div className="otf-list">
        {variants.map((item,i) => {
          const letter = letters[i].toUpperCase();
          const input = key => ({
            name:item.id+'-'+key, value:item[key],
            onValue:value => change({ variants:variants.map(other => other === item ? {...item,[key]:value} : other) }),
          });
          const label = text => <>{text}<span className="otf-sr"> for approach {letter}</span></>;
          return <fieldset key={item.id} className="ocf-row">
            <legend className="otf-sr">Approach {letter}</legend>
            <Field label={<><span className="ocf-letter">{letter} · </span>Name</>} {...input('name')} maxLength={40}/>
            <Field as="select" label={label('Model')} {...input('mode')}>
              {Object.entries(models).map(([mode,name]) => <option key={mode} value={mode}>{name}</option>)}
            </Field>
            <Field label={label('Focus')} {...input('focus')} maxLength={300} placeholder="What should this approach prioritize?"/>
            {variants.length > 2 && <button type="button" className="ocf-remove" aria-label={'Remove approach '+letter}
              onClick={() => {
                focus.current = '.ocf-add';
                change({ variants:variants.filter(other => other !== item) });
              }}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
                <path d="m4 4 8 8M4 12l8-8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
              </svg>
            </button>}
          </fieldset>;
        })}
        <div className="otf-actions">
          <button type="button" className="ocf-add" disabled={variants.length >= 4} onClick={add}>Add approach</button>
          <span className="otf-hint">{variants.length} of 4</span>
        </div>
      </div>}
    <div>
      <p>Flash edits and tests each approach. Architect adds a read-only V4 Pro planning step before editing.</p>
      <label className="otf-choice" htmlFor={id+'review'}>
        <input type="checkbox" name="review" id={id+'review'} checked={draft.review}
          onChange={event => change({review:event.target.checked})}/>
        Add independent V4 Pro reviews and a recommendation if at least two approaches pass.
      </label>
    </div>
  </>;
}

function Limits({ plan, field, limit }) {
  const minimum = minimumRequests(plan), max = Math.min(limit, plan.variants.length);
  return <fieldset className="otf-limits">
    <legend>Shared limits</legend>
    <div className="otf-columns">
      <Field label="Total requests" {...field('requestLimit')} type="number" inputMode="numeric" min={minimum} max={100}/>
      <Field label="Minutes" {...field('minutes')} type="number" inputMode="numeric" min={1} max={60}/>
      <Field label="Concurrency" as="select" {...field('concurrency')} value={plan.concurrency}>
        {Array.from({length:max}, (_,i) => <option value={i+1} key={i}>{i+1} at once</option>)}
      </Field>
    </div>
    <p role="status">Allow {minimum}–100 requests across all approaches. Failed attempts and retries count.</p>
  </fieldset>;
}

function Preview({ preview }) {
  const { plan, source, check } = preview;
  const architect = plan.variants.some(item => item.mode === 'architect');
  return <div className="otf-stack otf-preview">
    <div>
      <h2>{plan.title}</h2>
      <p>{source.label}</p>
      <p>Model requests will use {source.route==='account'?'your signed-in account':'the configured API key'}.</p>
    </div>
    <div className="otf-budget">
      <strong>{plan.requestLimit} total requests · {plan.minutes} min · Up to {plan.concurrency} at once</strong>
      <p>All approaches share these limits, including failed attempts and retries. Model requests may incur charges.</p>
    </div>
    <div>
      <h3>Shared task</h3>
      <div className="otf-brief">{plan.brief}</div>
    </div>
    <div>
      <h3>Editable files</h3>
      <code dir="ltr">{plan.files.join('\n')}</code>
      <p>Each approach starts at the same clean commit in a separate Git worktree. Flash can edit only the files above.</p>
    </div>
    <ol className="ocf-summary" role="list" aria-label="Approaches">
      {plan.variants.map(item => <li key={item.id}>
        <span className="otf-number">{item.id.toUpperCase()}</span>
        <div><strong>{item.name}</strong><div className="otf-brief">{item.focus}</div></div>
        {item.name !== models[item.mode] && <span className="ocf-model">{models[item.mode]}</span>}
      </li>)}
    </ol>
    <div>
      <h3>Shared check · {check.label}</h3>
      <p>Each Flash tester can run this command once in a read-only sandbox. Windows has limited read isolation.</p>
      <CheckCommand check={check}/>
    </div>
    <div>
      {architect && <p>For Architect + Flash, V4 Pro plans in read-only mode before Flash edits.</p>}
      <p>{plan.review
        ? 'V4 Pro reviews each passing change in a separate read-only session. If two or more pass, a V4 Pro judge uses the results and reviews to recommend one without tools.'
        : 'Independent reviews and the V4 Pro recommendation are off.'}</p>
      <p>Keep the source chat idle. You choose the winner. QomposerChat leaves the worktrees in place and never merges automatically.</p>
    </div>
  </div>;
}

export function CompareForm({ rows, snapshot, onStart, onCancel }) {
  const id = React.useId();
  const form = React.useRef(null), focus = React.useRef(null), inFlight = React.useRef(false);
  const routes = new Map(snapshot.sources.map(s=>[s.id,s]));
  const sources = sourceChoices(rows, [...routes.keys()]).map(s=>({...s,...routes.get(s.id)}));
  const checks = availableChecks(snapshot.checks);
  const limit = Math.min(4, snapshot.concurrency);
  const [draft, setDraft] = React.useState(() => newDraft(sources, limit));
  const [step, setStep] = React.useState(0);
  const [preview, setPreview] = React.useState(null);
  const [error, setError] = React.useState('');
  const [approved, setApproved] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const plan = toPlan(draft, limit);
  const source = sources.find(item => item.id === plan.sourceId);
  const check = checks.find(item => item.id === plan.check);
  const issue = preview && previewIssue(preview, source, check, snapshot);
  const canStart = preview && approved && !issue && !snapshot.pending && !starting;

  React.useLayoutEffect(() => {
    if (issue && approved) setApproved(false);
    if (focus.current) {
      form.current.querySelector(focus.current)?.focus();
      focus.current = null;
    }
  });

  function change(patch) {
    setDraft({ ...draft, ...patch });
    setError('');
  }
  function field(name) {
    return { name, value:draft[name], onValue:value => change({ [name]:value }) };
  }
  function go(next, reviewed = null) {
    setStep(next);
    setPreview(reviewed);
    setApproved(false);
    setError('');
    focus.current = '[aria-current="step"]';
  }
  function problem(message) {
    setError(message);
    focus.current = '.ocf-problem';
  }
  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!event.currentTarget.checkValidity()) {
      event.currentTarget.querySelector('input:invalid,textarea:invalid,select:invalid')?.focus();
      return;
    }
    if (step === 0) return go(1);
    if (step === 1) {
      if (!source || !check) return problem('Go back and choose an available source and check.');
      try {
        go(2, { plan:validateComparison(plan, limit), source, check:{...check} });
      } catch (failure) {
        problem(failure.message);
      }
      return;
    }
    if (!canStart) return;
    inFlight.current = true;
    setStarting(true);
    setApproved(false);
    setError('');
    try {
      if (await onStart(preview.plan,preview.source.revision)) return;
    } catch {
      // A lost response can still mean the server admitted this exact ID.
    }
    inFlight.current = false;
    setStarting(false);
    problem('Could not confirm the start. Check comparison activity before trying again.');
  }

  return <form ref={form} className="otf-form otf-stack ocf-form" aria-label="Comparison plan"
    method="dialog" noValidate onSubmit={submit}>
    <ol className="otf-steps" role="list" aria-label="Comparison setup">
      {steps.map((name,i) => <li key={name} aria-current={step === i ? 'step' : undefined} tabIndex={-1}>
        {i+1} · {name}
      </li>)}
    </ol>
    {step === 0 && <Task field={field} sources={sources} source={source} checks={checks} check={check}/>}
    {step === 1 && <>
      <Approaches draft={draft} field={field} change={change} focus={focus}/>
      <Limits plan={plan} limit={limit} field={field}/>
    </>}
    {preview && <>
      <Preview preview={preview}/>
      <label className="otf-choice otf-consent" htmlFor={id}>
        <input id={id} type="checkbox" name="confirm" required checked={approved}
          disabled={!!issue || starting || snapshot.pending} onChange={event => setApproved(event.target.checked)}/>
        I approve this plan, the command shown and up to {preview.plan.requestLimit} model requests on my account.
      </label>
    </>}
    {(issue || error) && <div className="otf-error ocf-problem" role="alert" tabIndex={-1}>{issue || error}</div>}
    <div className="otf-actions otf-footer">
      <button type="button" disabled={starting} onClick={() => onCancel()}>Cancel</button>
      {step > 0 && <button type="button" disabled={starting} onClick={() => go(step-1)}>Back</button>}
      <button type="submit" className="otf-primary" disabled={step === 2 && !canStart}>
        {step === 0 ? 'Choose approaches' : step === 1 ? 'Preview comparison' : starting ? 'Starting…' : 'Start comparison'}
      </button>
    </div>
  </form>;
}
