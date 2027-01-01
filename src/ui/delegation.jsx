import { ReviewPanel } from './review-panel.jsx';
import { ProfilePanel } from './profile-panel.jsx';
import { presets } from '../profile-schema.js';

const active = new Set(['preparing','running','reviewing']);
const cancellable = run => active.has(run.status) || run.status==='queued';
const measured = n => Number.isSafeInteger(n) && n>=0;
const sourceName = row => (row.project?.title || 'Other')+' · '+row.title;
const reasons = {
  source_unavailable:'The original session, workspace or model changed. Open the source and try again.',
  dirty_source:'The source has local changes. Commit or set them aside before delegating.',
  worktree_failed:'Check the project, Git configuration and configured worktree folder.',
  worker_failed:'Implementation did not finish. Review the worker session before retrying.',
  review_failed:'Review could not be verified. Check the worker’s changes before using them.',
  review_incomplete:'The changes could not be fully listed for review. Inspect the worktree manually.',
  permission_denied:'The workspace no longer meets the permission requirements.',
  request_limit:'The shared request limit was reached.',
  timeout:'The time limit was reached.',
};

function TaskDialog({dialog,choices,ready,locked,starting,error,submit}) {
  const id=React.useId();
  const [sourceId,setSourceId]=React.useState('');
  const [task,setTask]=React.useState('');
  const source=choices.find(row=>row.id===sourceId);
  const names=new Map();
  for(const row of choices) {
    const name=sourceName(row);
    names.set(name,(names.get(name)??0)+1);
  }
  function optionLabel(row) {
    const name=sourceName(row);
    return names.get(name)>1?[name,row.project?.workspaceId,row.id].filter(Boolean).join(' · '):name;
  }

  async function send(event) {
    event.preventDefault();
    if(locked || !ready || !source)return;
    const form=event.currentTarget;
    const {requestLimit,minutes,review}=form.elements;
    if(!task.trim()){
      form.elements.task.setCustomValidity('Describe what the worker should do.');
      form.elements.task.reportValidity();
      return;
    }
    const accepted=await submit({
      sourceId:source.id,task:task.trim(),review:review.checked,
      requestLimit:requestLimit.valueAsNumber,minutes:minutes.valueAsNumber,
    });
    if(accepted){
      dialog.current?.close();
      form.reset();
      setTask('');
      setSourceId('');
    }
  }

  return <dialog ref={dialog} aria-labelledby={id+'title'} aria-describedby={id+'isolation'}>
    <form method="dialog" aria-labelledby={id+'title'} onSubmit={send}>
      <div>
        <h2 id={id+'title'}>Delegate task</h2>
        <p id={id+'isolation'}>A clean Git project is required. The worker starts from committed HEAD on an isolated branch in a separate worktree. Nothing merges automatically.</p>
      </div>
      <div>
        <label htmlFor={id+'source'}>Source session</label>
        <select id={id+'source'} name="sourceId" required autoFocus disabled={starting||!ready}
          value={source?.id??''} onChange={event=>setSourceId(event.target.value)}>
          <option value="" disabled>Choose a project and session</option>
          {choices.map(row=><option key={row.id} value={row.id}>{optionLabel(row)}</option>)}
        </select>
        {!ready || !choices.length || (sourceId&&!source)
          ? <p role="status">{!ready?'Waiting for the host to reconnect…':!choices.length?'Open an idle Standard chat in a Git project with Workspace Write access, outside plan mode.':'That session is unavailable. Choose another.'}</p>
          : source&&<p className="od-identity">{optionLabel(source)}</p>}
      </div>
      <div>
        <div className="od-line">
          <label htmlFor={id+'task'}>Task</label>
          <span id={id+'length'}>{task.length} / 4000</span>
        </div>
        <textarea id={id+'task'} name="task" rows={4} required minLength={1} maxLength={4000}
          aria-describedby={id+'length'} disabled={starting} value={task}
          onChange={event=>{event.target.setCustomValidity('');setTask(event.target.value)}}/>
      </div>
      <div className="od-limits">
        <div>
          <label htmlFor={id+'requests'}>Request limit <span>(1–50)</span></label>
          <input id={id+'requests'} name="requestLimit" type="number" inputMode="numeric" required
            min={1} max={50} step={1} defaultValue={12} disabled={starting}/>
        </div>
        <div>
          <label htmlFor={id+'minutes'}>Minutes <span>(1–60)</span></label>
          <input id={id+'minutes'} name="minutes" type="number" inputMode="numeric" required
            min={1} max={60} step={1} defaultValue={20} disabled={starting}/>
        </div>
      </div>
      <div>
        <label className="od-review" htmlFor={id+'review'}>
          <input id={id+'review'} name="review" type="checkbox" defaultChecked disabled={starting}/>
          Run a read-only review automatically
        </label>
        <p id={id+'usage'}>This uses real model requests. The worker and reviewer share the same request and time limits.</p>
      </div>
      {error&&<p role="alert">{error}</p>}
      <div className="od-actions">
        <button type="button" onClick={()=>dialog.current.close()}>Close</button>
        <button type="submit" className="od-primary" aria-describedby={id+'usage'}
          disabled={locked||!ready||!choices.length}>{starting?'Starting…':'Start task'}</button>
      </div>
    </form>
  </dialog>;
}

function RunCard({run,byId,ready,api,locked,cancelling,cancel}) {
  const source=byId.get(run.sourceId);
  const name=source?sourceName(source):'Session '+run.sourceId;
  const label=name+' · '+run.id;
  const evidence=run.evidence;
  const updated=new Date(run.updatedAt);
  return <li className="od-card">
    <div className="od-line">
      <strong>{name}</strong>
      <code className="od-id">#{run.id.slice(0,8)}</code>
      <span className="od-state" data-status={run.status}>{run.status}</span>
    </div>
    <div className="od-stats">
      <span>{measured(run.requests)?run.requests:'—'} / {run.requestLimit} requests</span>
      <span>{run.minutes} min limit</span>
      <span>{measured(run.total)?run.total+(run.total===1?' file changed':' files changed'):'File count unavailable'}</span>
      {run.historical&&<span>Previous server session</span>}
      {evidence?.status&&<span>Last check {evidence.status}{evidence.stale?' (outdated)':''}</span>}
    </div>
    {run.status==='completed'&&<p>Workflow ended. Check the changes{run.review?' and review findings':''} before merging.</p>}
    {reasons[run.code]&&<p>{reasons[run.code]}</p>}
    <div className="od-line">
      <details>
        <summary>Run details<span className="oc-sr"> for {label}</span></summary>
        <dl>
          {run.preset&&<><dt>Role permissions</dt><dd>{presets.find(p=>p.id===run.preset)?.label}</dd></>}
          <dt>Run</dt><dd><code>{run.id}</code></dd>
          <dt>Source</dt><dd>{source?name+' · '+run.sourceId:run.sourceId}</dd>
          {Number.isFinite(updated.getTime())&&<><dt>Updated</dt><dd>{updated.toLocaleString()}</dd></>}
          <dt>Review</dt><dd>{run.review?'Read-only requested':'Off'}</dd>
          {run.code&&<><dt>Reason</dt><dd>{run.code.replaceAll('_',' ')}</dd></>}
          {run.branch&&<><dt>Branch</dt><dd><code>{run.branch}</code></dd></>}
          {run.tree&&<><dt>Worktree</dt><dd><code>{run.tree}</code></dd></>}
          {measured(evidence?.edits)&&<><dt>Edits</dt><dd>{evidence.edits}</dd></>}
          {measured(evidence?.failures)&&<><dt>Tool failures</dt><dd>{evidence.failures}</dd></>}
          {measured(evidence?.checks)&&<><dt>Checks</dt><dd>{evidence.checks}</dd></>}
          {measured(evidence?.passed)&&<><dt>Tests passed</dt><dd>{evidence.passed}</dd></>}
          {measured(evidence?.failed)&&<><dt>Tests failed</dt><dd>{evidence.failed}</dd></>}
          {!!run.files?.length&&<>
            <dt>Files</dt><dd><ul>{run.files.map(file=><li key={file}><code>{file}</code></li>)}</ul>
              {run.total>run.files.length&&<span>+ {run.total-run.files.length} more</span>}
            </dd>
          </>}
        </dl>
      </details>
      <div className="od-actions">
        {api.review&&run.status==='completed'&&run.workerId&&
          <ReviewPanel rows={[...byId.values()]} sessionId={run.workerId}/>}
        {[['Worker',run.workerId],['Reviewer',run.reviewerId]].map(([role,id])=>{
          const row=byId.get(id);
          return id&&<button key={role} type="button" disabled={!ready||!row?.canOpen}
            aria-label={role+' for '+label} onClick={()=>api.open(row)}>{role}</button>;
        })}
        {cancellable(run)&&<button type="button" className="od-cancel" disabled={locked||!ready}
          aria-label={'Cancel run for '+label} onClick={()=>cancel(run.id)}>{cancelling?'Cancelling…':'Cancel run'}</button>}
      </div>
    </div>
  </li>;
}

export function Delegation({rows,ready,recovering,runs,api,sources,concurrency,start,cancel,busy,error,team,comparing}) {
  const dialog=React.useRef(null), inFlight=React.useRef(false);
  const [pending,setPending]=React.useState(null), [failure,setFailure]=React.useState('');
  const [expanded,setExpanded]=React.useState(false);
  const byId=new Map(rows.map(row=>[row.id,row]));
  const eligible=new Set(sources);
  const choices=rows.filter(row=>eligible.has(row.id));
  const priority=run=>active.has(run.status)?2:run.status==='queued'?1:0;
  const sorted=[...runs].sort((a,b)=>priority(b)-priority(a)||b.updatedAt-a.updatedAt);
  const running=runs.filter(run=>active.has(run.status)).length;
  const queued=runs.filter(run=>run.status==='queued').length;
  const locked=busy||pending!==null||!!team||!!comparing;
  const visible=expanded?sorted:sorted.slice(0,3);

  async function perform(key,action) {
    if(!ready || busy || inFlight.current)return false;
    inFlight.current=true;
    setPending(key);
    setFailure('');
    try {
      await action();
      return true;
    } catch {
      setFailure(key==='start'?'Could not confirm the start. Check recent runs before retrying.':'Could not confirm cancellation. Check the run status.');
      return false;
    } finally {
      inFlight.current=false;
      setPending(null);
    }
  }

  return <section className="oc-delegation">
    <div className="od-line">
      <div>
        <h2>Delegated tasks</h2>
        <p role="status">{!ready?'Reconnecting…':comparing?'A comparison is using the workers.':team?'A team has reserved the worker slots.':running+' / '+concurrency+' active · '+queued+' queued'+
          (choices.length?'':' · No eligible source sessions')}</p>
      </div>
      <div className="od-actions">
        {api.profiles&&<ProfilePanel rows={rows} api={api} ready={ready||recovering}/>}
        <button type="button" className="od-primary" aria-haspopup="dialog" disabled={!!team||!!comparing}
          onClick={()=>dialog.current.showModal()}>Delegate task</button>
      </div>
    </div>
    <TaskDialog dialog={dialog} choices={choices} ready={ready} locked={locked} starting={pending==='start'}
      error={error||failure} submit={input=>perform('start',()=>start(input))}/>
    {(error||failure)&&<p role="alert">{error||failure}</p>}
    {visible.length>0&&<ul className="od-runs" role="list">
      {visible.map(run=><RunCard key={run.id} run={run} byId={byId} ready={ready} api={api}
        locked={locked} cancelling={pending===run.id} cancel={id=>perform(id,()=>cancel(id))}/>)}
    </ul>}
    {sorted.length>3&&<button className="od-more" type="button" aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}>{expanded?'Show fewer runs':'Show all '+sorted.length+' runs'}</button>}
  </section>;
}
