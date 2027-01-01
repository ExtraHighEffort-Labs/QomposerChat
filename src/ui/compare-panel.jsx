import { createCompareClient, initialCompareSnapshot } from './compare-client.js';
import { CompareForm } from './compare-form.jsx';
import { duration } from './performance-view.js';
import { evidenceLabel, timeLeft } from './team-view.js';

const messages = {
  forbidden:'Comparisons require an owner session. Sign in again to reconnect.',
  unavailable:'Couldn’t load comparisons. Refresh to try again.',
  unconfirmed:'Couldn’t confirm the action. Refresh and check the result before trying again.',
  busy:'Wait for the current comparison, team, delegation or fix to finish.',
  stale_revision:'This comparison changed. Refresh and review the latest results.',
  stale:'QomposerChat could not verify this worktree again. Its earlier result is no longer eligible.',
  inactive:'This run is no longer active. Refresh to see the result.',
  invalid_choice:'This approach is unavailable. Refresh and check the results.',
  already_chosen:'A choice was already recorded. Refresh to see it.',
  invalid_plan:'Review the plan and its limits before starting.',
  id_conflict:'This comparison was already submitted. Check recent runs.',
  stale_id:'This comparison ID was already used. Check recent runs.',
  history_full:'Comparison history is full. New runs are unavailable.',
  history_unavailable:'Comparison history is unavailable. New runs and choices are disabled.',
  source_unavailable:'The source session or its model settings changed. Refresh, then review the source and billing route again.',
  dirty_source:'The source project has uncommitted changes.',
  worktree_failed:'Couldn’t prepare the isolated worktrees. Check the project and Git settings.',
  request_limit:'Request limit reached.',
  timeout:'Time limit reached.',
  tests_failed:'The check did not pass.',
  review_failed:'The review could not be verified.',
  review_incomplete:'The review is incomplete.',
  worker_failed:'The worker could not finish.',
  task_failed:'A required step failed.',
  execution_failed:'A session could not finish.',
  invalid_session:'The session could not be verified.',
  blocked:'The task was blocked.',
  permission_denied:'Permission denied.',
};
const message = code => Object.hasOwn(messages,code) ? messages[code] : 'Check the sessions and refresh for updates.';
const count = value => Number.isSafeInteger(value) && value>=0;
const number = value => count(value) ? value.toLocaleString() : 'Unknown';
const label = text => text[0].toUpperCase()+text.slice(1);
const title = run => !run.historical && run.title || 'Comparison #'+run.id.slice(0,8);
const active = run => !run.historical && ['preparing','running'].includes(run.status);
const state = (run,status=run.status) => run.historical && ['preparing','waiting','running'].includes(status)
  ? 'interrupted' : status;
const name = (variant,historical=false) => variant.id.toUpperCase()+(!historical && variant.name ? ' · '+variant.name : '');
const singleCheck = evidence => evidence.checks===undefined || evidence.checks===1;
const passed = ({status,evidence}) => status==='passed' && evidence?.status==='passed' && singleCheck(evidence) &&
  count(evidence.passed) && evidence.passed>0 && evidence.failed===0 && !evidence.stale;

// Missing usage for even one attempt makes the corresponding total unknown.
function tokens(stages,requests) {
  const used = stages.filter(stage=>stage.requests>0);
  if (!used.length || stages.some(stage=>!count(stage.requests)) ||
      used.reduce((sum,stage)=>sum+stage.requests,0)!==requests) return 'Unknown';
  function total(key) {
    return used.every(stage=>count(stage[key])) ? used.reduce((sum,stage)=>sum+stage[key],0) : null;
  }
  const input = total('inputTokens'), output = total('outputTokens');
  return input===null && output===null ? 'Unknown' : number(input)+' in · '+number(output)+' out';
}

function elapsed(start,end) {
  return count(start) && count(end) && end>=start ? duration(end-start) : 'Unknown';
}

function Budget({run,now}) {
  const stages = run.variants.flatMap(variant=>variant.stages);
  if (run.judge) stages.push(run.judge);
  return <dl className="ocmp-budget">
    <div><dt>Shared requests</dt><dd>{number(run.requests)} / {number(run.requestLimit)}
      {count(run.requests) && run.requestLimit>0 &&
        <progress aria-label="Shared requests used" max={run.requestLimit} value={run.requests}/>}</dd></div>
    <div><dt>Elapsed</dt><dd>{elapsed(run.createdAt,run.finishedAt ?? now)}
      <small>{active(run) ? timeLeft(run.deadline,now)+' left' : number(run.minutes)+' min limit'}</small></dd></div>
    <div><dt>Total tokens</dt><dd>{tokens(stages,run.requests)}</dd></div>
    <div><dt>Cost</dt><dd>Unknown<small>No billing data</small></dd></div>
  </dl>;
}

function Results({run,now}) {
  const id = React.useId();
  const columns = ['Approach','Status','Check evidence','Changes','Requests','Tokens','Elapsed'];
  return <div className="ocmp-results" tabIndex={0} role="region" aria-labelledby={id}>
    <table>
      <caption id={id} className="oc-sr">Results by approach</caption>
      <thead><tr>{columns.map(column=><th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{run.variants.map(variant=>{
        const {evidence,added,removed,files,stages,requests} = variant;
        const status = variant.status==='passed' && !passed(variant) ? 'unverified' : state(run,variant.status);
        const check = evidence?.status==='passed' && !singleCheck(evidence) ? {...evidence,status:'unknown'} : evidence;
        const cells = [
          <><strong data-state={status}>{label(status)}</strong>{variant.code && <small>{message(variant.code)}</small>}</>,
          check ? evidenceLabel(check) : active(run) && ['waiting','running'].includes(status) ? 'Pending' : 'No results',
          <>{count(added) && count(removed) ? <><span className="ocmp-add">+{number(added)}</span>{' '}
            <span className="ocmp-remove">−{number(removed)}</span></> : 'Unknown'}
            {!run.historical && files && <small>{files.length} {files.length===1?'file':'files'}</small>}</>,
          number(requests),
          tokens(stages,requests),
          elapsed(variant.startedAt,variant.finishedAt ?? (status==='running' ? now : null)),
        ];
        return <tr key={variant.id}>
          <th scope="row">{name(variant,run.historical)}<small>{variant.mode==='architect'?'V4 Pro architect + Flash':'Flash'}</small></th>
          {cells.map((cell,i)=><td key={columns[i+1]}><span className="ocmp-column">{columns[i+1]}</span>
            <div>{cell}</div></td>)}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function Stage({stage,context,sessions,open}) {
  const row = sessions.get(stage.sessionId);
  const action = !row?.canOpen ? 'Session unavailable' : row.pending ? 'Respond' : 'Open session';
  const model = ['editor','tester'].includes(stage.role) ? 'Flash' : 'V4 Pro';
  return <li>
    <span>{model} {stage.role}</span>
    <strong data-state={stage.status}>{stage.status==='passed' ? 'Finished' : label(stage.status)}</strong>
    <span>{number(stage.requests)} {stage.requests===1?'request':'requests'}</span>
    <span>Tokens · {tokens([stage],stage.requests)}</span>
    {stage.sessionId && <button type="button" disabled={!row?.canOpen} onClick={()=>open(row)}
      aria-label={action+' for '+context+' '+stage.role}>{action}</button>}
  </li>;
}

function Details({run,sessions,open}) {
  return <section className="ocmp-details">
    <h3>{run.review?'Reviews and sessions':'Worktrees and sessions'}</h3>
    {run.variants.map(variant=><div key={variant.id} className="ocmp-variant">
      <details>
        <summary><strong>{name(variant)}</strong> · Worktree and sessions
          {variant.stages.some(stage=>sessions.get(stage.sessionId)?.pending) &&
            <span className="ocmp-warn"> · Needs input</span>}
        </summary>
        {variant.branch && <p>Branch · <code>{variant.branch}</code></p>}
        {variant.tree && <p>Worktree · <code>{variant.tree}</code></p>}
        {!!variant.files?.length && <ul>{variant.files.map(file=><li key={file}><code>{file}</code></li>)}</ul>}
        <ul className="ocmp-stages" role="list">{variant.stages.map(stage=>
          <Stage key={stage.role} stage={stage} context={name(variant)} sessions={sessions} open={open}/>)}</ul>
      </details>
      {variant.issueSummary && <p dir="auto">{variant.issueSummary}</p>}
    </div>)}
  </section>;
}

function Advice({run,eligible,sessions,open}) {
  const recommendation = run.status==='completed' && run.judge?.status==='passed' &&
    eligible.length>=2 && eligible.find(variant=>variant.id===run.recommended);
  return <section className="ocmp-advice">
    <h3>V4 Pro recommendation · Advisory only</h3>
    {recommendation ? <>
      <strong>{name(recommendation)}</strong>
      {run.reason && <p dir="auto">{run.reason}</p>}
    </> : <p>{active(run) ? 'The judge compares approaches if at least two pass.' :
      eligible.length<2 ? 'Fewer than two approaches passed.' : 'No recommendation available.'}</p>}
    {run.judge && <ul className="ocmp-stages" role="list">
      <Stage stage={run.judge} context="the comparison" sessions={sessions} open={open}/>
    </ul>}
  </section>;
}

function Choice({run,eligible,client,locked}) {
  const id = React.useId();
  const [selected,setSelected] = React.useState('');
  const choice = eligible.find(variant=>variant.id===selected);
  return <section className="ocmp-choice">
    <h3><label htmlFor={id}>Your choice</label></h3>
    <p id={id+'help'}>Choose once. QomposerChat rechecks the worktree and records your decision. Nothing is merged.</p>
    <div className="ocmp-row">
      <select id={id} value={selected} disabled={locked} aria-describedby={id+'help'}
        onChange={event=>setSelected(event.target.value)}>
        <option value="">Select a passing approach</option>
        {eligible.map(variant=><option key={variant.id} value={variant.id}>{name(variant)}</option>)}
      </select>
      <button type="button" className="ocmp-primary" disabled={locked || !choice}
        onClick={()=>!locked && choice && client.choose(run.id,choice.id,run.revision)}>Confirm choice</button>
    </div>
  </section>;
}

function Cancel({run,client,locked}) {
  const [confirm,setConfirm] = React.useState(false);
  const id = React.useId();
  return <div className="ocmp-cancel">
    <button type="button" disabled={locked} className={confirm?undefined:'ocmp-danger'}
      aria-expanded={confirm} onClick={()=>setConfirm(!confirm)}>{confirm?'Keep running':'Cancel comparison'}</button>
    {confirm && <div className="ocmp-row">
      <p id={id}>This stops all approaches. Existing edits stay in their worktrees.</p>
      <button type="button" className="ocmp-danger" aria-describedby={id} disabled={locked}
        onClick={()=>!locked && client.cancel(run.id)}>Confirm cancellation</button>
    </div>}
  </div>;
}

function Comparison({run,rows,client,open,snapshot,locked}) {
  const running = active(run);
  const heading=React.useRef(null), previous=React.useRef(run);
  React.useLayoutEffect(()=>{
    if ((run.winner && !previous.current.winner) || (run.status==='cancelled' && active(previous.current)))
      heading.current.focus();
    previous.current=run;
  },[run]);
  const [now,setNow] = React.useState(Date.now);
  React.useEffect(()=>{
    if (!running) return;
    const timer = setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[running]);
  const sessions = new Map(rows.map(row=>[row.id,row]));
  const check = snapshot.checks.find(item=>item.id===run.check);
  const eligible = run.variants.filter(passed);
  const winner = run.variants.find(variant=>variant.id===run.winner);
  return <section className="ocmp-run">
    <div className="ocmp-row">
      <h2 ref={heading} tabIndex={-1}>{title(run)}</h2>
      <strong role="status" data-state={state(run)}>{label(state(run))}
        {winner && ' · You chose '+name(winner,run.historical)}</strong>
    </div>
    {run.historical ? <p>Read-only summary. Interrupted work won’t resume.</p> :
      <p>Shared check · {check?.label || run.check || 'Unknown'}{run.base && <> · Base <code>{run.base.slice(0,12)}</code></>}
        {' · '}{number(run.concurrency)} at a time{running && ' · Closing this dialog leaves the run active.'}</p>}
    {run.code && <p className="ocmp-warn">{message(run.code)}</p>}
    {running && <Cancel run={run} client={client} locked={locked}/>}
    <Budget run={run} now={running?now:null}/>
    <Results run={run} now={running?now:null}/>
    {!run.historical && <>
      <Details run={run} sessions={sessions} open={open}/>
      {run.review && <Advice run={run} eligible={eligible} sessions={sessions} open={open}/>}
      {run.status==='completed' && !run.winner && (eligible.length ?
        <Choice key={run.revision} run={run} eligible={eligible} client={client}
          locked={locked || snapshot.busy || snapshot.historyUnavailable}/> :
        <p>No approach has current passing evidence.</p>)}
      {winner && <p>Your choice is recorded. The changes remain in the worktree for manual integration.</p>}
    </>}
  </section>;
}

function CompareDialog({rows,api,dismiss}) {
  const id = React.useId();
  const dialog = React.useRef(null), heading = React.useRef(null);
  const [snapshot,setSnapshot] = React.useState(()=>({...initialCompareSnapshot(),pending:true}));
  const [client] = React.useState(()=>createCompareClient(setSnapshot));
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

  const {comparisons,pending,error,busy,historyUnavailable} = snapshot;
  const run = comparisons.find(item=>item.id===selected) ?? comparisons.find(active) ?? comparisons[0];
  const locked = pending || ['unavailable','unconfirmed','stale_revision','stale','already_chosen','invalid_choice',
    'inactive','forbidden','history_unavailable'].includes(error);
  const canStart = !locked && !busy && !historyUnavailable && !snapshot.historyFull;
  function open(row) {
    if (!row?.canOpen) return;
    dialog.current.close();
    api.open(row);
  }
  async function start(plan,sourceRevision) {
    if (!canStart || !await client.start(plan,sourceRevision)) return false;
    setSelected(plan.id);
    setCreating(false);
    return true;
  }
  return <dialog className="ocmp-dialog" ref={dialog} aria-labelledby={id} onClose={dismiss}>
    <header className="ocmp-row ocmp-bar">
      <h1 id={id} ref={heading} tabIndex={-1}>{creating && error!=='forbidden'?'New comparison':'Compare approaches'}</h1>
      {error!=='forbidden' && <>
        <button type="button" disabled={pending} onClick={()=>client.refresh()}>Refresh</button>
        {!creating && <button type="button" className="ocmp-primary" disabled={!canStart}
          onClick={()=>setCreating(true)}>New comparison</button>}
      </>}
      <form method="dialog"><button type="submit">Close</button></form>
    </header>
    {error && <p className="ocmp-error" role="alert">{message(error)}</p>}
    {error!=='forbidden' && <div className="ocmp-body" key={creating?'form':'results'}>
      {historyUnavailable && <p className="ocmp-warn">{messages.history_unavailable}</p>}
      {snapshot.historyFull && <p className="ocmp-warn">{messages.history_full}</p>}
      {busy && !comparisons.some(active) && <p className="ocmp-warn">{messages.busy}</p>}
      {creating ? <CompareForm rows={rows} snapshot={snapshot} onStart={start} onCancel={()=>setCreating(false)}/> : <>
        {comparisons.length>1 && <div className="ocmp-row ocmp-picker">
          <label htmlFor={id+'run'}>Comparison</label>
          <select id={id+'run'} value={run.id} disabled={pending} onChange={event=>setSelected(event.target.value)}>
            {comparisons.map(item=><option key={item.id} value={item.id}>
              {title(item)} · {label(state(item))}{!item.historical && ' · '+item.id.slice(0,8)}
            </option>)}
          </select>
        </div>}
        {run ? <Comparison key={run.id} run={run} rows={rows} client={client} open={open} snapshot={snapshot} locked={locked}/> :
          !error && <div className="ocmp-empty">{pending ? 'Loading comparisons…' : <>
            <h2>No comparisons yet</h2>
            <p>Try two to four approaches in separate worktrees with the same check and a shared request cap.
              Review the plan before spending. You decide which changes to keep.</p>
          </>}</div>}
      </>}
    </div>}
  </dialog>;
}

export function ComparePanel({rows,api,ready}) {
  const [visible,setVisible] = React.useState(false);
  React.useEffect(()=>{if (!ready) setVisible(false)},[ready]);
  if (!api.compare) return null;
  return <>
    <button type="button" className="ocmp-open" aria-haspopup="dialog" disabled={!ready} onClick={()=>setVisible(true)}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 6h16m-4-4 4 4-4 4M21 18H5m4 4-4-4 4-4"/>
      </svg>
      Compare
    </button>
    {visible && ready && <CompareDialog rows={rows} api={api} dismiss={()=>{setVisible(false);api.tasks?.refresh?.()}}/>}
  </>;
}
