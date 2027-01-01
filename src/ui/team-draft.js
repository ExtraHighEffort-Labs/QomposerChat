import { teamChecks, validateTeam } from '../team-plan.js';
import { compatibleProfile, presets } from '../profile-schema.js';

export const writer = task => task.role === 'implementer' || task.role === 'integrator';
export const fileLines = value => value.split(/\r?\n/).filter(Boolean);

export function sourceChoices(rows, sources) {
  const eligible = new Set(sources);
  const choices = rows.filter(row => eligible.has(row.id) && !row.parent && row.canOpen !== false)
    .map(row => ({
      id: row.id,
      workspace: row.project?.workspaceId,
      label: [row.project?.title, row.title].filter(Boolean).join(' · ') || row.id,
    }));
  const counts = new Map();
  for (const { label } of choices) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const item of choices) {
    if (counts.get(item.label) > 1) item.label += ' · ' + item.id;
  }
  return choices;
}

export function availableChecks(checks = []) {
  return checks.filter(item => teamChecks.includes(item.id) &&
    typeof item.command === 'string' && item.command.trim() &&
    checks.filter(other => other.id === item.id).length === 1);
}

// Build these choices only for the canonical preview. Editor keys can be
// reused, and insertion before a check can change every following task ID.
export function teamProfileChoices(plan, library) {
  const choices = new Map();
  if (!library || library.pending || library.error || library.unavailable) return choices;
  const source = library.sources.find(item => item.id === plan.sourceId);
  if (!source) return choices;
  const allowed = presets.filter(preset => !library.disabledPresets.includes(preset.id) &&
    (!preset.writable || source.writable) && preset.tools.every(tool => source.tools.includes(tool)));
  for (const task of plan.tasks) {
    const options = library.roles.filter(role => role.enabled && compatibleProfile(role.preset, task.role) &&
      allowed.some(preset => preset.id === role.preset));
    if (options.length) choices.set(task.id, options);
  }
  return choices;
}

function taskDraft(id, role) {
  const common = { id, role, files: '', dependsOn: [], gate: 'completion', check: null };
  if (role === 'reviewer') return {
    ...common, title: 'Final review', gate: 'approval',
    brief: 'Review the combined changes for correctness, regressions and missing tests. Report any blockers.',
  };
  if (role === 'tester') return {
    ...common, title: 'Verify changes', gate: 'tests', check: '',
    brief: 'Check the combined changes and report the result and any failures.',
  };
  return { ...common, title: '', brief: '' };
}

export function newTeamDraft(id, choices, maxConcurrency) {
  return {
    id, sourceId: choices.length === 1 ? choices[0].id : '', title: '',
    requestLimit: 24, minutes: 20, concurrency: Math.min(2, maxConcurrency),
    tasks: [taskDraft('t1', 'implementer'), taskDraft('t8', 'reviewer')],
  };
}

// Keep stable IDs when inserting before checks or removing a prerequisite.
export function addTask(tasks, role) {
  if (tasks.length >= 8) return tasks;
  let number = 1;
  while (tasks.some(task => task.id === 't' + number)) number++;
  const index = tasks.findIndex(task => task.role === 'reviewer' ||
    (role !== 'tester' && task.role === 'tester'));
  return tasks.toSpliced(index, 0, taskDraft('t' + number, role));
}

export function removeTask(tasks, id) {
  if (tasks.length <= 2 || tasks.find(task => task.id === id)?.role === 'reviewer') return tasks;
  return tasks.filter(task => task.id !== id).map(task => ({
    ...task, dependsOn: task.dependsOn.filter(other => other !== id),
  }));
}

// Keep editor keys stable, then number the plan exactly as it appears on the board.
// Derive mandatory edges here so adding writers also updates existing checks.
export function draftTasks(tasks) {
  const ids = new Map(tasks.map((task, index) => [task.id, 't' + (index + 1)]));
  return tasks.map(task => ({
    ...task,
    id: ids.get(task.id),
    files: writer(task) ? fileLines(task.files) : [],
    dependsOn: tasks.filter(other => other.id !== task.id && (task.role === 'reviewer' ||
      (task.role === 'tester' && writer(other)) || task.dependsOn.includes(other.id))).map(other => ids.get(other.id)),
  }));
}

export function sharedFiles(tasks) {
  const files = new Map();
  for (const task of tasks) {
    for (const file of new Set(task.files)) {
      if (!files.has(file)) files.set(file, []);
      files.get(file).push(task.id);
    }
  }
  return [...files].filter(([, ids]) => ids.length > 1);
}

// Project the all-success path only. The host decides when each gate actually opens.
function runOrder({ tasks, concurrency }) {
  const done = new Set(), approvals = new Set(), waves = [];
  while (done.size + approvals.size < tasks.length) {
    const ready = tasks.filter(task => !done.has(task.id) && !approvals.has(task.id) &&
      task.dependsOn.every(id => done.has(id)));
    const wave = ready.slice(0, concurrency);
    if (!wave.length && approvals.size) {
      for (const id of approvals) done.add(id);
      approvals.clear();
      continue;
    }
    if (!wave.length) throw Error('Check the order of the tasks.');
    waves.push(wave);
    for (const task of wave) (task.gate==='approval'?approvals:done).add(task.id);
  }
  return waves;
}

export function previewTeam(draft, choices, checks, maxConcurrency) {
  const plan = validateTeam({
    ...draft, tasks: draftTasks(draft.tasks), requestLimit: Number(draft.requestLimit),
    minutes: Number(draft.minutes), concurrency: Number(draft.concurrency),
  }, maxConcurrency);
  const source = choices.find(item => item.id === plan.sourceId);
  if (!source) throw Error('Choose an available source session.');
  const commands = new Map();
  for (const task of plan.tasks) {
    if (!task.check) continue;
    const preset = checks.find(item => item.id === task.check);
    if (!preset) throw Error('Choose an available check for each tester.');
    commands.set(task.check, preset.command);
  }
  const waves = runOrder(plan);
  return { plan, source, commands, waves, shared: sharedFiles(waves.flat()) };
}

export function previewProblem({ plan, source, commands }, choices, checks, snapshot) {
  if (snapshot.historyUnavailable) return 'Team history is unavailable. Refresh before starting a new team.';
  if (['forbidden','unavailable','unconfirmed','stale_revision','inactive'].includes(snapshot.error))
    return 'Refresh the team board to confirm its current status before starting.';
  const current = choices.find(item => item.id === plan.sourceId);
  if (!current || current.workspace !== source.workspace || current.label !== source.label)
    return 'The source session changed. Go back and check the source.';
  if (!(plan.concurrency <= snapshot.concurrency))
    return 'The host limit changed. Go back and lower concurrency.';
  for (const [id, command] of commands) {
    if (checks.find(item => item.id === id)?.command !== command)
      return 'A test command changed. Go back and preview the new command.';
  }
  if (snapshot.teams?.some(team => team.id === plan.id))
    return 'This team was already submitted. Close the preview to see its status.';
  if (snapshot.busy) return 'Wait for the active work to finish before starting a team.';
  return '';
}
