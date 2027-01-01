const activeStates = new Set(['preparing', 'running', 'waiting']);
const count = value => Number.isSafeInteger(value) && value >= 0;
const labels = {
  preparing:'Preparing worktree', running:'Running', waiting:'Waiting', failed:'Failed',
  cancelled:'Cancelled', interrupted:'Interrupted', blocked:'Blocked', approval:'Needs approval',
  passed:'Finished', completed:'Ended',
};
const label = status => Object.hasOwn(labels,status) ? labels[status] : 'Unknown';

export function teamTitle(team) {
  return team.historical || !team.title ? 'Team #' + team.id.slice(0,8) : team.title;
}

export function teamView(team) {
  const tasks = team.tasks;
  const active = !team.historical && activeStates.has(team.status);
  const reviewer = tasks.find(task=>task.role==='reviewer');
  // A finished chat or passing check cannot make the run successful.
  const approved = team.status==='completed' && reviewer?.status==='passed' &&
    tasks.every(task=>task.status==='passed');
  const finished = tasks.filter(task=>task.status==='passed' && (task!==reviewer || approved)).length;
  const remaining = count(team.requests) && count(team.requestLimit)
    ? Math.max(0,team.requestLimit-team.requests) : null;
  const canRepair = active && team.round===0 && team.canRepair===true && remaining>0 &&
    !tasks.some(task=>task.status==='running') &&
    (reviewer?.status==='approval' || tasks.some(task=>task.role==='tester' && task.status==='failed'));
  const state = team.historical && activeStates.has(team.status) ? 'Interrupted' :
    approved ? 'Owner approved' :
    active && tasks.some(task=>task.status==='approval') ? 'Needs owner approval' :
    canRepair ? 'Tests need attention' : label(team.status);
  return {active,approved,finished,remaining,canRepair,state,historical:team.historical};
}

export function taskState(task,view) {
  if (view.historical && ['waiting','running','approval'].includes(task.status)) return 'Interrupted';
  if (task.role==='reviewer' && task.status==='passed') return view.approved ? 'Owner approved' : 'Review finished';
  if (task.gate==='approval' && task.status==='passed') return 'Owner approved';
  return label(task.status);
}

export function evidenceLabel(evidence) {
  if (!evidence) return 'No results yet';
  const {status,passed,failed,checks,stale} = evidence;
  const current = status==='passed' && count(passed) && passed>0 && failed===0;
  const parts = [stale ? 'Outdated results' : current ? 'Check passed' :
    status==='failed' || count(failed) && failed>0 ? 'Check failed' :
    status==='blocked' ? 'Check blocked' : status==='timeout' ? 'Check timed out' :
    status==='skipped' ? 'Check skipped' : 'Unverified'];
  if (count(checks)) parts.push(checks+(checks===1?' check':' checks'));
  if (count(passed)) parts.push(passed+' passed');
  if (count(failed)) parts.push(failed+' failed');
  return parts.join(' · ');
}

export function timeLeft(deadline,now) {
  if (!count(deadline)) return '—';
  const seconds = Math.max(0,Math.ceil((deadline-now)/1000));
  return Math.floor(seconds/60)+'m '+String(seconds%60).padStart(2,'0')+'s';
}
