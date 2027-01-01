import { teamChecks, teamRoles, validateTeam } from '../team-plan.js';
import { validateTeamProfiles } from '../team-route.js';
import { remoteRoot } from './remote-path.js';

const errors = new Set([
  'invalid','invalid_plan','forbidden','stale','stale_revision','invalid_approval','invalid_feedback',
  'invalid_note','repair_unavailable','inactive','stale_id','id_conflict','unavailable','busy',
  'history_full','source_unavailable','history_unavailable','worktree_failed',
  'profile_unavailable','storage_unavailable','permission_denied',
]);
const active = new Set(['preparing','running','waiting']);
const teamStates = new Set([...active,'completed','failed','cancelled','interrupted']);
const taskStates = new Set(['waiting','running','approval','passed','failed','blocked','cancelled','interrupted']);
const checkStates = new Set(['unknown','passed','failed','blocked','timeout','skipped']);
const text = value => typeof value==='string' && !!value.trim();
const strings = value => Array.isArray(value) && value.every(text);
const message = (value,max) => text(value) && value.length<=max && value.isWellFormed() &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);

export function initialTeamSnapshot() {
  return {teams:[],sources:[],checks:[],concurrency:1,busy:false,historyUnavailable:false,pending:false};
}

export function teamProfilesEnabled() {
  return !!globalThis.document?.querySelector?.('meta[name="orbit-profiles"][content="on"]');
}

// Only carry board fields into the view. Worker prompts, handoffs and repair
// feedback have no place in a status update, even on a successful response.
function pick(row,fields) {
  const result = {};
  for (const key of fields) {
    if (!Object.hasOwn(row,key)) continue;
    const value = row[key];
    if (key==='code' && (typeof value!=='string' || !/^[a-z_]{1,32}$/.test(value))) continue;
    if (key==='files' || key==='dependsOn') {
      if (!strings(value)) throw Error();
    } else if (value!==null && typeof value==='object') throw Error();
    result[key] = value;
  }
  return result;
}

function snapshot({teams,sources,checks,concurrency,busy,historyUnavailable},previous) {
  if (!Array.isArray(teams) || !strings(sources) ||
      !Array.isArray(checks) || !Number.isSafeInteger(concurrency) || concurrency<1 ||
      typeof busy!=='boolean' || typeof historyUnavailable!=='boolean') throw Error();
  const seen = new Set();
  const rows = teams.map(team=>{
    const {id,revision,tasks,notes} = team;
    const prior = previous.find(row=>row.id===id);
    // A restarted server may have persisted an earlier, read-only summary.
    // A retired ID must never become actionable again.
    if (typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id) || seen.has(id) ||
        !Number.isSafeInteger(revision) || revision<0 || !teamStates.has(team.status) ||
        !Array.isArray(tasks) || !tasks.length || new Set(tasks.map(task=>task.id)).size!==tasks.length ||
        (!team.historical && (prior?.historical || prior?.revision>revision))) throw Error();
    seen.add(id);
    const row = pick(team,['id','sourceId','title','status','code','revision','requestLimit','requests',
      'minutes','concurrency','createdAt','updatedAt','deadline','finishedAt','branch','tree','round',
      'canRepair','historical']);
    row.tasks = tasks.map(task=>{
      if (typeof task.id!=='string' || !/^(?:t[1-8]|repair)$/.test(task.id) ||
          !teamRoles.includes(task.role) || !taskStates.has(task.status)) throw Error();
      const item = pick(task,['id','title','role','files','dependsOn','gate','check','status','code',
        'sessionId','requests','round']);
      if (task.evidence) {
        item.evidence = pick(task.evidence,['status','passed','failed','stale','checks']);
        if (!checkStates.has(item.evidence.status)) item.evidence.status = 'unknown';
      }
      return item;
    });
    if (notes!==undefined) row.notes = notes.map(({text,at})=>{
      if (!message(text,500) || !Number.isSafeInteger(at)) throw Error();
      return {text,at};
    });
    return row;
  });
  const options = checks.map(({id,label,command})=>{
    if (!teamChecks.includes(id) || !text(label) || !text(command)) throw Error();
    return {id,label,command};
  });
  return {teams:rows,sources,checks:options,concurrency,busy,historyUnavailable,pending:false};
}

function actionError(body,view) {
  const {action,id,taskId,revision} = body;
  if (action==='start') {
    if (view.busy) return 'busy';
    if (view.historyUnavailable) return 'history_unavailable';
    if (body.profiles!==undefined && !teamProfilesEnabled()) return 'profile_unavailable';
    try {
      body.plan = validateTeam(body.plan,view.concurrency);
      if (body.profiles!==undefined) body.profiles = validateTeamProfiles(body.profiles,body.plan);
    }
    catch { return 'invalid_plan'; }
    if (!view.sources.includes(body.plan.sourceId)) return 'source_unavailable';
    if (view.teams.some(team=>team.id===body.plan.id)) return 'id_conflict';
    return;
  }
  const team = view.teams.find(row=>row.id===id);
  if (!team || team.historical || !active.has(team.status)) return 'inactive';
  if (action==='cancel') return;
  if (team.revision!==revision) return 'stale_revision';
  if (action==='approve' && !team.tasks.some(task=>task.id===taskId && task.status==='approval' && task.gate==='approval'))
    return 'invalid_approval';
  if (action==='note' && !message(body.text,500)) return 'invalid_note';
  if (action==='repair') {
    if (team.canRepair!==true || team.round!==0) return 'repair_unavailable';
    if (!message(body.feedback,1600)) return 'invalid_feedback';
  }
}

async function post(body,signal,poll) {
  const response = await fetch(remoteRoot()+'orbit/teams',{
    method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
    cache:'no-store',referrerPolicy:'no-referrer',priority:poll?'low':'auto',signal,
    headers:{'content-type':'application/json','x-orbit-teams':'1'},body:JSON.stringify(body),
  });
  if (response.status===401 || response.status===403) return {error:'forbidden'};
  const data = await response.json();
  if (!response.ok || data?.error!==undefined) {
    if (!errors.has(data?.error)) throw Error();
    return {error:data.error};
  }
  return data;
}

export function createTeamClient(onChange) {
  let view = initialTeamSnapshot(), connection, request, timer;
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
    show(error ? {...initialTeamSnapshot(),error} : initialTeamSnapshot());
  }
  function signOut() { stop('forbidden'); }

  // A deliberate action may supersede a background read. Never queue or
  // replay a write, even if the connection drops before its reply arrives.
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
      else next = snapshot(data,view.teams);
    } catch {
      error = write ? 'unconfirmed' : 'unavailable';
    }
    if (request!==current) return false;
    request = undefined;
    if (error==='forbidden') {
      signOut();
      return false;
    }
    if (body.profiles && error==='stale_revision') error = 'profile_unavailable';
    if (error) next = {...view,pending:false,error};
    else if (poll && view.error && view.error!=='unavailable') next.error = view.error;
    timer = setTimeout(()=>send({action:'list'},true),next.busy ? 2000 : 12000);
    show(next);
    return !error;
  }

  const refresh = () => send({action:'list'});
  return {
    refresh,
    start:(plan,profiles)=>send(profiles===undefined ? {action:'start',plan} : {action:'start',plan,profiles}),
    cancel:id=>send({action:'cancel',id}),
    approve:(id,taskId,revision)=>send({action:'approve',id,taskId,revision}),
    repair:(id,revision,feedback)=>send({action:'repair',id,revision,feedback}),
    note:(id,revision,text)=>send({action:'note',id,revision,text}),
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
