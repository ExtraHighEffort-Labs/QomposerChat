import { createTeamClient, initialTeamSnapshot } from './team-client.js';
import { TeamForm } from './team-form.jsx';
import { teamTitle, teamView, taskState, evidenceLabel, timeLeft } from './team-view.js';

const errors = {
  forbidden:'Team access requires an owner session. Sign in again to reconnect.',
  unavailable:'Couldn’t load the team board. Refresh to try again.',
  unconfirmed:'Couldn’t confirm the action. Refresh and check the team before trying again.',
  stale_revision:'Someone updated the team. Refresh and review the latest changes.',
  stale:'The worktree or source changed. Check the files and permissions. Cancel the run if the reviewed state cannot be restored.',
  invalid_approval:'This task is no longer awaiting approval. Refresh to check its status.',
  invalid_feedback:'Enter repair feedback of up to 1,600 characters.',
  invalid_note:'Enter a note of up to 500 characters.',
  repair_unavailable:'This team can’t start a repair. Check the remaining limits and review status.',
  inactive:'This team is no longer active. Refresh to see the result.',
  source_unavailable:'Check that the source is an idle Standard session with Workspace Write access.',
  profile_unavailable:'A saved role or preset changed. Reload roles and review your selections.',
  storage_unavailable:'The role library is unavailable. Try again later or turn off saved roles.',
  permission_denied:'Check that the source session permits the selected roles and files.',
  busy:'Wait for the current team, delegation or fix to finish.',
  id_conflict:'This team was already submitted. Check the board before starting another.',
  stale_id:'This team ID has already been used. Check recent runs before trying again.',
  history_full:'Team history is full. New teams are unavailable.',
  history_unavailable:'Team history is unavailable. New teams cannot start.',
  worktree_failed:'Couldn’t prepare the isolated worktree. Check the project and Git settings.',
  invalid_plan:'Check the plan and preview it again.',
};
const reasons = {
  request_limit:'Request limit reached.', timeout:'Time limit reached.',
  worktree_failed:'Couldn’t prepare the isolated worktree.', permission_denied:'Permission denied.',
  review_failed:'The review could not be verified.', tests_failed:'The test gate did not pass.',
  worker_failed:'The worker could not finish.', dependency_failed:'A prerequisite failed.',
  execution_failed:'A task could not finish.', task_failed:'A task failed.', blocked:'The task was blocked.',
  dirty_source:'The source project has uncommitted changes.', source_unavailable:errors.source_unavailable,
  history_unavailable:'Team history could not be saved.', review_incomplete:'The review is incomplete.',
  invalid_session:'The worker session could not be verified.',
  profile_unavailable:'A saved role or permission preset is no longer available.',
};
function reason(code) {
  return code && (Object.hasOwn(reasons,code) ? reasons[code] : 'Check the session for details.');
}

function Budget({team,view}) {
  const [now,setNow] = React.useState(Date.now);
  React.useEffect(()=>{
    if (!view.active) return;
    const timer = setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[view.active]);
  return <dl className="otp-budget">
    <div><dt>Tasks finished</dt><dd>{view.finished} / {team.tasks.length}</dd></div>
    <div><dt>Requests used</dt><dd>{team.requests??'—'} / {team.requestLimit??'—'}</dd></div>
    <div><dt>{view.active?'Time left':'Time limit'}</dt>
      <dd>{view.active?timeLeft(team.deadline,now):(team.minutes??'—')+' min'}</dd></div>
    <div><dt>Parallel limit</dt><dd>{team.concurrency??'—'}</dd></div>
  </dl>;
}

function Files({files}) {
  if (!files?.length) return null;
  if (files.length===1) return <code>{files[0]}</code>;
  return <details>
    <summary>{files.length} assigned files</summary>
    <ul>{files.map(file=><li key={file}><code>{file}</code></li>)}</ul>
  </details>;
}

function Task({task,team,view,row,open,client,locked}) {
  const reviewer = task.role==='reviewer';
  const pending = view.active && row?.pending;
  const session = !row?.canOpen ? (reviewer?'Review unavailable':'Session unavailable') :
    pending ? 'Respond' : reviewer ? 'Open review' : 'Open session';
  const approve = reviewer ? 'Approve team' : 'Approve task';
  const decision = view.active && task.status==='approval' && task.gate==='approval';
  const name = team.historical || !task.title ? task.role : task.title;
  return <li className="otp-task" data-state={task.status}>
    <div className="otp-task-info">
      <div className="otp-line">
        <span className="otp-id">{task.id}</span>
        <h3>{name}</h3>
        <span className="otp-status">{taskState(task,view)}</span>
      </div>
      <p className="otp-meta">
        {name!==task.role && <span>{task.role}</span>}
        {task.round===1 && <span>Repair round</span>}
        {task.requests!=null && <span>{task.requests} {task.requests===1?'request':'requests'}</span>}
        {!team.historical && !!task.dependsOn?.length && <span>Depends on {task.dependsOn.join(', ')}</span>}
        {!team.historical && task.gate==='approval' && task.status==='waiting' && <span>Owner approval required</span>}
      </p>
      {!team.historical && <Files files={task.files}/>}
      {(task.role==='tester' || task.evidence) && <p className="otp-evidence">
        {!team.historical && task.check && <code>{task.check} · </code>}{evidenceLabel(task.evidence)}
      </p>}
      {task.code && <p className="otp-warning">{reason(task.code)}</p>}
      {pending && <p className="otp-warning">Inbox · {row.state==='approval'?'Approval requested':
        row.state==='plan-review'?'Plan review requested':'Input requested'}</p>}
      {decision && team.status!=='waiting' && <p>Approval opens when independent tasks finish.</p>}
      {decision && reviewer && <p>Inspect the reviewer’s decision before approving. Nothing merges automatically.</p>}
    </div>
    {!team.historical && (task.sessionId || decision) && <div className="otp-actions">
      <button type="button" disabled={!row?.canOpen} aria-label={session+' for '+task.id+' '+name}
        onClick={()=>open(row)}>{session}</button>
      {decision && <button type="button" disabled={locked || pending || team.status!=='waiting'} className="otp-primary"
        aria-label={approve+' for '+task.id+' '+name}
        onClick={()=>client.approve(team.id,task.id,team.revision)}>{approve}</button>}
    </div>}
  </li>;
}

function Message({team,client,locked,repair=false,remaining}) {
  const id = React.useId();
  const limit = repair ? 1600 : 500;
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const {message,consent} = form.elements;
    if (locked || (repair && !consent.checked)) return;
    const text = message.value.trim();
    if (!text || message.value.length>limit) {
      message.setCustomValidity('Enter 1 to '+limit+' characters.');
      message.reportValidity();
      return;
    }
    if (repair) consent.checked = false;
    const sent = repair ? await client.repair(team.id,team.revision,text)
      : await client.note(team.id,team.revision,text);
    if (sent) form.reset();
  }
  return <form className="otp-message" aria-labelledby={id} method="post" onSubmit={submit}>
    <label id={id} htmlFor={id+'text'}>{repair?'Repair feedback':'Team note'} (required)</label>
    <p id={id+'help'}>{repair ? 'One repair can edit the assigned files, rerun planned checks and repeat review. It uses the same deadline and up to '+remaining+' more requests.'
      : 'Later tasks receive your note as context. It grants no permissions.'} Up to {limit} characters.</p>
    <textarea id={id+'text'} name="message" rows={repair?4:2} required maxLength={limit}
      readOnly={locked} aria-describedby={id+'help'} autoComplete="off"
      onChange={event=>event.target.setCustomValidity('')}/>
    {repair && <div className="otp-consent">
      <input key={team.revision} type="checkbox" name="consent" id={id+'consent'} autoComplete="off" required disabled={locked}/>
      <label htmlFor={id+'consent'}>I approve paid model requests within the remaining limits.</label>
    </div>}
    <button type="submit" disabled={locked} className={repair?'otp-primary':undefined}>
      {repair?'Start repair':'Add note'}
    </button>
  </form>;
}

function Run({team,rows,client,open,locked}) {
  const view = teamView(team);
  const [confirm,setConfirm] = React.useState(false);
  const byId = new Map(rows.map(row=>[row.id,row]));
  return <section className="otp-run">
    <div className="otp-line">
      <h2>{teamTitle(team)}</h2>
      <span className="otp-status" role="status" data-state={view.approved?'approved':team.status}>{view.state}</span>
    </div>
    {team.historical && <p>Previous server session · Read-only summary. Interrupted work does not resume.</p>}
    {team.code && <p className="otp-warning">{reason(team.code)}</p>}
    <Budget team={team} view={view}/>
    {!!team.tasks.length && <progress aria-label="Tasks finished" value={view.finished} max={team.tasks.length}/>}
    <div className="otp-columns">
      <div>
        <h2>Tasks</h2>
        {!team.tasks.some(task=>task.role==='tester') && <p>No test gate in this plan.</p>}
        <ul role="list" className="otp-list">
          {team.tasks.map(task=><Task key={task.id} task={task} team={team} view={view}
            row={byId.get(task.sessionId)} client={client} open={open} locked={locked}/>)}
        </ul>
      </div>
      <div className="otp-side">
        <section>
          <h2>Run details</h2>
          {!team.historical && <p>Source · {byId.get(team.sourceId)?.title || team.sourceId}</p>}
          {view.active && view.remaining!==null && <p>{view.remaining} requests left · {team.minutes} min limit</p>}
          {team.round===1 && <p>Repair pass used</p>}
          {team.updatedAt!=null && <p>Updated {new Date(team.updatedAt).toLocaleString()}</p>}
          {!team.historical && team.branch && <p>Branch <code>{team.branch}</code></p>}
          {!team.historical && team.tree && <p>Worktree <code>{team.tree}</code></p>}
          <p>Run <code>{team.id}</code></p>
          {view.active && (confirm ? <div className="otp-actions">
            <button type="button" onClick={()=>setConfirm(false)}>Keep running</button>
            <button type="button" className="otp-danger" disabled={locked}
              onClick={()=>client.cancel(team.id)}>Confirm cancellation</button>
          </div> : <button type="button" className="otp-danger" disabled={locked}
            onClick={()=>setConfirm(true)}>Cancel team</button>)}
        </section>
        {view.canRepair && <details className="otp-repair">
          <summary>Request repair</summary>
          <Message team={team} client={client} locked={locked} repair remaining={view.remaining}/>
        </details>}
        {!team.historical && (view.active || !!team.notes?.length) && <section>
          <h2>Notes</h2>
          {team.notes?.map(({text,at},index)=><div className="otp-note" key={at+'-'+index}>
            <small>{new Date(at).toLocaleString()}</small>
            <p dir="auto">{text}</p>
          </div>)}
          {view.active && <Message team={team} client={client} locked={locked}/>}
        </section>}
      </div>
    </div>
  </section>;
}

// The client and all drafts belong to this particular opening of the dialog.
function TeamDialog({rows,api,dismiss}) {
  const id = React.useId();
  const dialog = React.useRef(null), heading = React.useRef(null);
  const [snapshot,setSnapshot] = React.useState(()=>({...initialTeamSnapshot(),pending:true}));
  const [client] = React.useState(()=>createTeamClient(setSnapshot));
  const [creating,setCreating] = React.useState(false);
  const [selected,setSelected] = React.useState('');
  React.useLayoutEffect(()=>{
    if (!dialog.current.open) dialog.current.showModal();
    heading.current.focus();
  },[creating]);
  React.useEffect(()=>{
    const disconnect = client.connect();
    return ()=>{disconnect();client.dispose()};
  },[client]);

  const {teams,pending,error,busy,historyUnavailable} = snapshot;
  const team = teams.find(item=>item.id===selected) ?? teams[0];
  const locked = pending || ['unavailable','unconfirmed','stale_revision','inactive'].includes(error);
  const canStart = !locked && !busy && !historyUnavailable;
  function open(row) {
    if (!row?.canOpen) return;
    dialog.current.close();
    api.open(row);
  }
  async function start(plan,...options) {
    if (!canStart || !await client.start(plan,...options)) return false;
    setSelected(plan.id);
    setCreating(false);
    return true;
  }
  return <dialog ref={dialog} className="otp-dialog" aria-labelledby={id} onClose={dismiss}>
    <header className="otp-bar">
      <h1 id={id} ref={heading} tabIndex={-1}>{creating && error!=='forbidden'?'New team':'Teams'}</h1>
      {error!=='forbidden' && <>
        <button type="button" disabled={pending} onClick={()=>client.refresh()}>Refresh</button>
        {!creating && <button type="button" className="otp-primary" disabled={!canStart}
          onClick={()=>setCreating(true)}>New team</button>}
      </>}
      <form method="dialog"><button type="submit">Close</button></form>
    </header>
    {error && <p role="alert" className="otp-error">{Object.hasOwn(errors,error) ? errors[error] :
      'Couldn’t update the team. Refresh to check its status.'}</p>}
    <div className="otp-body" key={creating?'plan':'board'}>
      {historyUnavailable && <p className="otp-warning">History unavailable. New teams are disabled and current results may be lost on restart.</p>}
      {error!=='forbidden' && (creating ?
        <TeamForm rows={rows} snapshot={snapshot} onStart={start} onCancel={()=>setCreating(false)}/> :
        <>
          {busy && !teams.some(item=>teamView(item).active) && <p className="otp-warning">{errors.busy}</p>}
          {teams.length>1 && <div className="otp-picker">
            <label htmlFor={id+'run'}>Team run</label>
            <select id={id+'run'} value={team.id} disabled={pending} onChange={event=>setSelected(event.target.value)}>
              {teams.map(item=><option key={item.id} value={item.id}>
                {teamTitle(item)} · {teamView(item).state}{!item.historical && ' · '+item.id.slice(0,8)}
              </option>)}
            </select>
          </div>}
          {team ? <Run key={team.id} team={team} rows={rows} client={client} open={open} locked={locked}/> :
            !error && <div className="otp-empty">{pending ? 'Loading teams…' :
              <><h2>No team runs yet</h2><p>Choose New team to assign tasks, set shared limits and plan a final review.</p></>}
            </div>}
        </>)}
    </div>
  </dialog>;
}

// The deadline is fixed. Unchanged board reads no longer render the launcher.
function DecisionCountdown({deadline}) {
  const [now,setNow] = React.useState(Date.now);
  React.useEffect(()=>{
    if (!(deadline > now)) return;
    const timer = setTimeout(()=>setNow(Date.now()),Math.min(1000,deadline-now));
    return ()=>clearTimeout(timer);
  },[deadline,now]);
  return <span> · Decision needed · {timeLeft(deadline,now)}</span>;
}

export function TeamPanel({rows,api,ready,attention}) {
  const [visible,setVisible] = React.useState(false);
  React.useEffect(()=>{if (!ready) setVisible(false)},[ready]);
  if (!api.teams) return null;
  return <>
    <button type="button" className="otp-open" aria-haspopup="dialog" data-waiting={attention?.status==='waiting'}
      disabled={!ready} onClick={()=>setVisible(true)}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a7 5 0 0 1 14 0v1M16 5a3 3 0 0 1 0 6m2 4q4 1 4 5"/>
      </svg>
      Teams
      {attention?.status==='waiting' && <DecisionCountdown deadline={attention.deadline}/>}
    </button>
    {visible && ready && <TeamDialog rows={rows} api={api} dismiss={()=>{setVisible(false);api.tasks?.refresh?.()}}/>}
  </>;
}
