import { validateComparison } from '../compare-plan.js';
import { isTeamFile, teamChecks } from '../team-plan.js';
import { remoteRoot } from './remote-path.js';

const errors = new Set([
  'invalid','invalid_plan','forbidden','stale','stale_revision','invalid_choice','already_chosen','inactive','stale_id',
  'id_conflict','unavailable','busy','history_full','source_unavailable','history_unavailable','worktree_failed',
]);
const active = new Set(['preparing','running']);
const runStates = new Set([...active,'completed','failed','cancelled','interrupted']);
const states = new Set(['waiting','running','passed','failed','cancelled','interrupted']);
const checkStates = new Set(['unknown','passed','failed','blocked','timeout','skipped']);
const roles = new Set(['architect','editor','tester','reviewer']);
const text = value => typeof value==='string' && !!value.trim();
const count = value => Number.isSafeInteger(value) && value>=0;

export function initialCompareSnapshot() {
  return {comparisons:[],sources:[],checks:[],concurrency:1,busy:false,historyUnavailable:false,pending:false};
}

// Pick display fields at every level. Never forward the plan, handoffs, raw
// check output or model messages. Preserve unknown measurements as unknown.
function pick(row,fields,counts=[]) {
  const item = {};
  for (const key of fields) {
    if (!Object.hasOwn(row,key)) continue;
    const value = row[key];
    if (key==='code' && (typeof value!=='string' || !/^[a-z_]{1,32}$/.test(value))) continue;
    if (typeof value!=='string' || (['issueSummary','reason'].includes(key) && value.length>500)) throw Error();
    item[key] = value;
  }
  for (const key of counts) {
    if (!Object.hasOwn(row,key)) continue;
    if (row[key]!==null && !count(row[key])) throw Error();
    item[key] = row[key];
  }
  return item;
}

function stage(row,judge=false) {
  const item = pick(row,['role','status','sessionId'],['requests','inputTokens','outputTokens']);
  if (!states.has(item.status) || (judge ? item.role!=='judge' : !roles.has(item.role))) throw Error();
  if (item.sessionId!==undefined && (!/^session-orbit-[a-f0-9]{32}-(?:review|worker)$/.test(item.sessionId) ||
      item.sessionId.endsWith('-review')!==(item.role==='reviewer'))) throw Error();
  return item;
}

function variant(row,index) {
  const item = pick(row,['id','mode','name','status','code','tree','branch','issueSummary'],
    ['requests','startedAt','finishedAt','added','removed']);
  if (item.id!=='abcd'[index] || !['flash','architect'].includes(item.mode) || !states.has(item.status) ||
      !Array.isArray(row.stages) || new Set(row.stages.map(s=>s.role)).size!==row.stages.length) throw Error();
  item.stages = row.stages.map(s=>stage(s));
  if (row.files!==undefined) {
    if (!Array.isArray(row.files) || row.files.length>16 || !row.files.every(isTeamFile)) throw Error();
    item.files = row.files;
  }
  if (row.evidence!==undefined) {
    const evidence = pick(row.evidence,['status'],['passed','failed','checks']);
    if (!checkStates.has(evidence.status)) evidence.status = 'unknown';
    if (row.evidence.stale!==undefined) {
      if (typeof row.evidence.stale!=='boolean') throw Error();
      evidence.stale = row.evidence.stale;
    }
    item.evidence = evidence;
  }
  return item;
}

function snapshot({comparisons,sources,checks,concurrency,busy,historyUnavailable,historyFull},previous) {
  if (!Array.isArray(comparisons) || !Array.isArray(sources) || typeof historyFull!=='boolean' ||
      !Array.isArray(checks) || !count(concurrency) || concurrency<1 || concurrency>4 ||
      typeof busy!=='boolean' || typeof historyUnavailable!=='boolean') throw Error();
  const seen = new Set();
  const rows = comparisons.map(run=>{
    const {id,revision,historical,variants} = run;
    const prior = previous.find(row=>row.id===id);
    // Restarted hosts may only have an older, read-only journal entry.
    if (typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id) || seen.has(id) ||
        !count(revision) || !runStates.has(run.status) || typeof run.review!=='boolean' ||
        (historical!==undefined && typeof historical!=='boolean') ||
        !Array.isArray(variants) || variants.length<2 || variants.length>4 ||
        (!historical && (prior?.historical || prior?.revision>revision ||
          (prior?.winner && prior.winner!==run.winner)))) throw Error();
    seen.add(id);
    const row = pick(run,['id','sourceId','title','status','code','check','base','recommended','reason','winner'],
      ['revision','requestLimit','requests','minutes','concurrency','createdAt','updatedAt','deadline','finishedAt']);
    row.review = run.review;
    if (historical!==undefined) row.historical = historical;
    row.variants = variants.map(variant);
    if (run.judge!==undefined) row.judge = stage(run.judge,true);
    for (const choice of [row.winner,row.recommended]) {
      if (choice!==undefined && !row.variants.some(v=>v.id===choice && v.status==='passed')) throw Error();
    }
    return row;
  });
  const options = checks.map(({id,label,command})=>{
    if (!teamChecks.includes(id) || !text(label) || !text(command)) throw Error();
    return {id,label,command};
  });
  const identities=sources.map(({id,route,revision})=>{
    if (!text(id) || !['account','api-key'].includes(route) || typeof revision!=='string' ||
        !/^[a-f0-9]{32}$/.test(revision)) throw Error();
    return {id,route,revision};
  });
  return {comparisons:rows,sources:identities,checks:options,concurrency,busy,historyUnavailable,historyFull,pending:false};
}

function actionError(body,view) {
  if (view.error==='unconfirmed' || view.error==='unavailable') return view.error;
  if (body.action==='start') {
    if (view.busy) return 'busy';
    if (view.historyUnavailable) return 'history_unavailable';
    if (view.historyFull) return 'history_full';
    try { body.plan = validateComparison(body.plan,view.concurrency); }
    catch { return 'invalid_plan'; }
    if (!view.sources.some(s=>s.id===body.plan.sourceId && s.revision===body.sourceRevision)) return 'source_unavailable';
    if (!view.checks.some(check=>check.id===body.plan.check)) return 'invalid_plan';
    if (view.comparisons.some(row=>row.id===body.plan.id)) return 'id_conflict';
    return;
  }
  const run = view.comparisons.find(row=>row.id===body.id);
  if (!run || run.historical) return 'inactive';
  if (body.action==='cancel') return active.has(run.status) ? undefined : 'inactive';
  if (run.revision!==body.revision) return 'stale_revision';
  if (view.busy) return 'busy';
  if (view.historyUnavailable) return 'history_unavailable';
  if (run.winner) return 'already_chosen';
  if (run.status!=='completed') return 'inactive';
  const item = run.variants.find(v=>v.id===body.variantId);
  const evidence = item?.evidence;
  if (item?.status!=='passed' || evidence?.status!=='passed' || !(evidence.passed>0) ||
      evidence.failed!==0 || evidence.stale ||
      (evidence.checks!==undefined && evidence.checks!==1)) return 'invalid_choice';
}

// A well-formed but unrelated snapshot cannot acknowledge an owner action.
function acknowledged(body,next) {
  const run = next.comparisons.find(row=>row.id===(body.id ?? body.plan?.id));
  if (body.action==='start') return run && !run.historical;
  if (body.action==='cancel') return run?.status==='cancelled';
  return run?.winner===body.variantId && run.revision>body.revision;
}

async function post(body,signal,poll) {
  const response = await fetch(remoteRoot()+'orbit/compare',{
    method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
    cache:'no-store',referrerPolicy:'no-referrer',priority:poll?'low':'auto',signal,
    headers:{'content-type':'application/json','x-orbit-compare':'1'},body:JSON.stringify(body),
  });
  if (response.status===401 || response.status===403) return {error:'forbidden'};
  const data = await response.json();
  if (!response.ok || data?.error!==undefined) {
    if (!errors.has(data?.error)) throw Error();
    return {error:data.error};
  }
  return data;
}

export function createCompareClient(onChange) {
  let view = initialCompareSnapshot(), connection, request, timer;
  function show(next) {
    view = next;
    onChange(next);
  }
  function stop(error) {
    if (!connection) return;
    connection = undefined;
    globalThis.window?.removeEventListener('orbit:signout',signOut);
    clearTimeout(timer);
    request?.abort();
    request = undefined;
    show(error ? {...initialCompareSnapshot(),error} : initialCompareSnapshot());
  }
  function signOut() { stop('forbidden'); }

  // A click may supersede a poll. Never queue a mutation or retry it after
  // losing the reply, even across disconnects and Strict Mode remounts.
  async function send(body,poll=false) {
    if (!connection || view.pending || (poll && request)) return false;
    const write = body.action!=='list';
    const invalid = write && actionError(body,view);
    if (invalid) {
      show({...view,error:invalid});
      return false;
    }
    clearTimeout(timer);
    request?.abort();
    const current = request = new AbortController();
    if (!poll) show({...view,pending:true,error:undefined});
    if (request!==current) return false;
    let next, error;
    try {
      const signal = AbortSignal.any([current.signal,AbortSignal.timeout(15000)]);
      const data = await post(body,signal,poll);
      signal.throwIfAborted();
      if (data?.error) error = data.error;
      else {
        next = snapshot(data,view.comparisons);
        if (write && !acknowledged(body,next)) error = 'unconfirmed';
      }
    } catch {
      error = write ? 'unconfirmed' : 'unavailable';
    }
    if (request!==current) return false;
    request = undefined;
    if (error==='forbidden') {
      signOut();
      return false;
    }
    if (error) next = {...view,pending:false,error};
    else if (poll && view.error && !['busy','unavailable'].includes(view.error)) next.error = view.error;
    // Read while busy and reconcile a lost reply or newly busy host once.
    if (next.busy || (write && (error==='unconfirmed' || error==='busy'))) {
      timer = setTimeout(()=>send({action:'list'},true),error==='unavailable' ? 12000 : 2000);
    }
    show(next);
    return !error;
  }

  const refresh = () => send({action:'list'});
  return {
    refresh,
    start:(plan,sourceRevision)=>send({action:'start',plan,sourceRevision,confirmed:true}),
    cancel:id=>send({action:'cancel',id}),
    choose:(id,variantId,revision)=>send({action:'choose',id,variantId,revision}),
    connect() {
      if (connection) return connection;
      const disconnect = () => { if (connection===disconnect) stop(); };
      connection = disconnect;
      globalThis.window?.addEventListener('orbit:signout',signOut);
      void refresh();
      return disconnect;
    },
    dispose:()=>stop(),
  };
}
