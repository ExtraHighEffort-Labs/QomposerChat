import { duration, percent, performanceView } from './performance-view.js';
import { remoteRoot } from './remote-path.js';

const number = value => value === null ? '—' : value.toLocaleString();
const label = value => value === null ? '—' : value[0].toUpperCase()+value.slice(1);
const samples = n => n+' '+(n===1 ? 'turn' : 'turns');

function Metric({name,value,detail}) {
  return <div><dt>{name}</dt><dd>{value}{detail && <small>{detail}</small>}</dd></div>;
}

function Breakdown({name,groups}) {
  return <div><dt>{name}</dt><dd>{groups.map(({value,samples})=>
    <span key={value??'unknown'}>{value===null ? 'Unknown' : label(value)} <strong>{samples}</strong></span>
  )}</dd></div>;
}

function Ended({ms}) {
  if (ms === null) return '—';
  const date = new Date(ms);
  return <time dateTime={date.toISOString()}>
    {date.toLocaleTimeString()} <small>{date.toLocaleDateString(undefined,{month:'short',day:'numeric'})}</small>
  </time>;
}

const columns = [
  ['Outcome',row=>label(row.outcome)],
  ['Model / effort',row=>label(row.model)+' / '+label(row.effort)],
  ['Elapsed',row=>duration(row.elapsedMs)],
  ['Last pass',row=>duration(row.verifiedMs)],
  ['First check',row=>label(row.firstCheck)],
  ['Requests',row=>number(row.requests)],
  ['Escalations',row=>number(row.escalations)],
];

function RecentTurns({turns}) {
  const id = React.useId();
  return <>
    <h2 id={id}>Recent turns</h2>
    <div className="oc-perf-history" tabIndex={0} role="region" aria-labelledby={id}>
      <table>
        <caption className="oc-sr">Newest turns first, with local end times</caption>
        <thead><tr>
          <th scope="col">Ended</th>
          {columns.map(([name])=><th key={name} scope="col">{name}</th>)}
        </tr></thead>
        <tbody>{turns.map((row,i)=><tr key={i}>
          <th scope="row"><Ended ms={row.endedAt}/></th>
          {columns.map(([name,format])=><td key={name}><span>{name}</span>{format(row)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </>;
}

function Results({view}) {
  const {turns,verified,elapsed,firstCheck,cache,totals} = view;
  const coverage = n => !n ? 'Unknown' : n===turns.length ? null : 'From '+samples(n);
  return <>
    <dl className="oc-perf-highlights">
      <Metric name="Time to verification" value={duration(verified.value)}
        detail={verified.samples ? 'Median · '+samples(verified.samples) : 'No verified turns'}/>
      <Metric name="First check passed" value={percent(firstCheck.value)}
        detail={firstCheck.samples ? firstCheck.passed+' passed · '+samples(firstCheck.samples)+' checked' : 'No first-check results'}/>
      <Metric name="Cache reuse" value={percent(cache.value)}
        detail={cache.samples ? number(cache.cached)+' of '+number(cache.input)+' input tokens · '+samples(cache.samples) : 'No eligible token counts'}/>
    </dl>
    <p>Verification time runs from the start of a turn to its last valid passing check.
      A completed turn can have no checks. A dash means no measurement.</p>
    <h2>Turn activity</h2>
    <dl className="oc-perf-activity">
      <Metric name="Median elapsed" value={duration(elapsed.value)} detail={coverage(elapsed.samples)}/>
      {[
        ['requests','Requests'],['inputTokens','Input tokens'],['outputTokens','Output tokens'],
        ['tools','Tool calls'],['repeatedTools','Repeated tools'],['failedEdits','Failed edits'],['escalations','Escalations'],
      ].map(([key,name])=><Metric key={key} name={name} value={number(totals[key].value)}
        detail={coverage(totals[key].samples)}/>)}
    </dl>
    <dl className="oc-perf-mix">
      <Breakdown name="Turns by model" groups={view.models}/>
      <Breakdown name="Turns by effort" groups={view.efforts}/>
    </dl>
    <RecentTurns turns={turns}/>
  </>;
}

export function PerformancePanel() {
  const title = React.useId();
  const dialog = React.useRef(null), request = React.useRef(null);
  const [{view,message,loading,updated},setState] = React.useState({});

  function cancel() {
    request.current?.abort();
    request.current = null;
  }
  React.useEffect(()=>{
    function signOut() {
      cancel();
      setState({});
      dialog.current?.close();
    }
    window.addEventListener('orbit:signout',signOut);
    return ()=>{
      window.removeEventListener('orbit:signout',signOut);
      cancel();
    };
  },[]);

  // Event-driven reads only. A refresh replaces the entire snapshot, including
  // on failure, so a prior server run cannot be mistaken for current results.
  async function refresh() {
    if (!dialog.current?.open) return;
    cancel();
    const controller = new AbortController();
    request.current = controller;
    setState({loading:true});
    const timer = setTimeout(()=>controller.abort(),10000);
    let next = {message:'Couldn’t load performance data. Select Refresh to try again.'};
    try {
      const response = await fetch(remoteRoot()+'orbit/performance',{
        method:'GET',mode:'same-origin',credentials:'same-origin',redirect:'error',
        cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal,
      });
      if (response.status===401 || response.status===403) {
        next = {message:'Access unavailable. Sign in again or check your permissions.'};
      } else if (response.ok) {
        const view = performanceView(await response.json());
        if (view) next = {view,updated:new Date().toLocaleTimeString()};
      }
    } catch {
      // Do not surface raw server errors or response bodies.
    } finally {
      clearTimeout(timer);
      if (request.current===controller && dialog.current?.open) {
        request.current = null;
        setState(controller.signal.aborted ? {message:'The request timed out. Select Refresh to try again.'} : next);
      }
    }
  }

  return <>
    <button className="oc-perf-open" type="button" aria-haspopup="dialog"
      onClick={()=>{dialog.current.showModal();refresh()}}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M4 19v-5m5 5V9m6 10V5m5 14v-8"/>
      </svg>
      Performance
    </button>
    <dialog ref={dialog} className="oc-perf" aria-labelledby={title} closedby="any"
      onClose={()=>{if (!dialog.current?.open) {cancel();setState({})}}}>
      <header>
        <h1 id={title}>Performance</h1>
        <button type="button" onClick={loading ? undefined : refresh} aria-disabled={!!loading}>Refresh</button>
        <form method="dialog"><button type="submit">Close</button></form>
      </header>
      <div className="oc-perf-body">
        <p role="status">{message || (loading ? 'Loading performance data…' : view &&
          <>This server run · {view.turns.length ? 'Latest '+samples(view.turns.length) : 'No turns yet'}
            {' · '}Adaptive reasoning {view.adaptive?'on':'off'} · Escalation {view.escalate?'on':'off'}
            {' · '}Updated {updated}</>)}</p>
        {view && (view.turns.length ? <Results view={view}/> :
          <p>When a turn ends, select Refresh to see its measurements here.</p>)}
      </div>
    </dialog>
  </>;
}
