// Shared by the plan editor and the host. The host validates again on admission.
export const teamRoles = Object.freeze(['researcher', 'implementer', 'integrator', 'tester', 'reviewer']);
export const teamChecks = Object.freeze(['package-json', 'node-test', 'npm-test', 'pytest']);

const planKeys = ['id', 'sourceId', 'title', 'requestLimit', 'minutes', 'concurrency', 'tasks'];
const taskKeys = ['id', 'title', 'role', 'brief', 'files', 'dependsOn', 'gate', 'check'];
const taskId = id => typeof id === 'string' && /^t[1-8]$/.test(id);
const writer = task => task.role === 'implementer' || task.role === 'integrator';
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

// Read each required own data property once. Reject inherited fields, sparse
// lists, accessors and extra keys, including keys lost during JSON encoding.
function field(input, key) {
  const entry = Object.getOwnPropertyDescriptor(input, key);
  if (!entry?.enumerable || !Object.hasOwn(entry, 'value')) throw new TypeError();
  return entry.value;
}

function record(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== keys.length) throw new TypeError();
  return Object.fromEntries(keys.map(key => [key, field(input, key)]));
}

function list(input, max) {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) throw new TypeError();
  const length = Object.getOwnPropertyDescriptor(input, 'length').value;
  if (!integer(length, 0, max) || Reflect.ownKeys(input).length !== length + 1) throw new TypeError();
  return Array.from({ length }, (_, i) => field(input, i));
}

function copyPlan(input) {
  try {
    const plan = record(input, planKeys);
    plan.tasks = list(plan.tasks, 8).map(value => {
      const task = record(value, taskKeys);
      task.files = list(task.files, 16);
      task.dependsOn = list(task.dependsOn, 7);
      return task;
    });
    return plan;
  } catch {
    fail('invalid_plan', 'Check the plan fields, task list, file lists and dependencies.');
  }
}

function text(value, max, multiline = false) {
  return typeof value === 'string' && value.length <= max && value.isWellFormed() &&
    /[^\s\p{Cf}]/u.test(value) && !/\p{Bidi_Control}/u.test(value) &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(multiline ? value.replace(/[\r\n\t]/g, '') : value);
}

// Mirror agent-review.js without importing its Node dependencies. Team paths
// also need one unambiguous spelling. The host checks actual directory entries,
// links and file types inside the worktree before granting file access.
const sensitive = /(?:^|[._-])(?:secrets?|credentials?|private[-_]?key|api[-_]?key|passwords?|tokens?|env|id_(?:rsa|dsa|ecdsa|ed25519)|pem|key|p12|pfx|jks|kdbx)(?:[._-]|$)/i;
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;
// Lowercase first so both forms of sharp S expand to SS on the uppercase pass.
const fold = part => part.toLowerCase().toUpperCase().normalize();

export function isTeamFile(path) {
  if (typeof path !== 'string' || !path || path.length > 512 || !path.isWellFormed() ||
      path !== path.normalize('NFKC') || /^[-~]/.test(path) ||
      /[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"|?*]|~[0-9]/u.test(path)) return false;
  return path.split('/').every(part => {
    if (!part || part.length > 255 || part !== part.trim() || part.endsWith('.')) return false;
    if (part.startsWith('.') && !['.gitignore', '.gitattributes', '.github'].includes(part)) return false;
    const name = fold(part);
    return name !== 'NODE_MODULES' && !sensitive.test(name) && !device.test(name);
  });
}

function validateTask(task) {
  if (!taskId(task.id)) fail('invalid_task_id', 'Use a task ID from t1 through t8.');
  if (!teamRoles.includes(task.role)) fail('invalid_role', 'Choose a supported role for each task.');
  if (!text(task.title, 80)) fail('invalid_task_title', 'Give each task a title of 1 to 80 characters.');
  if (!text(task.brief, 2000, true)) fail('invalid_brief', 'Give each task a brief of 1 to 2,000 characters.');
  task.title = task.title.trim();
  task.brief = task.brief.trim();

  if (writer(task)) {
    if (!task.files.length || !task.files.every(isTeamFile))
      fail('invalid_files', 'Assign 1 to 16 safe relative file paths to each writer.');
  } else if (task.files.length) {
    fail('invalid_files', 'Only implementers and integrators can own files.');
  }
  if (task.dependsOn.some(id => !taskId(id)) || new Set(task.dependsOn).size !== task.dependsOn.length)
    fail('invalid_dependency', 'List each prerequisite once using its task ID.');
  if (task.role === 'tester') {
    if (task.gate !== 'tests' || !teamChecks.includes(task.check))
      fail('invalid_check', 'Each tester needs a tests gate and a built-in check.');
  } else if (task.check !== null || !['completion', 'approval'].includes(task.gate)) {
    fail('invalid_gate', 'Only testers can run checks. Choose completion or approval for other roles.');
  }
}

// Compute every prerequisite by ID, independent of the displayed task order.
function dependencies(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (byId.size !== tasks.length) fail('duplicate_task', 'Give each task a unique ID.');
  const ancestors = new Map(), visiting = new Set();
  function visit(id) {
    if (!byId.has(id)) fail('invalid_dependency', 'Each prerequisite must refer to a task in this plan.');
    if (visiting.has(id)) fail('dependency_cycle', 'Remove circular task dependencies.');
    if (ancestors.has(id)) return ancestors.get(id);
    visiting.add(id);
    const prior = new Set();
    for (const dependency of byId.get(id).dependsOn) {
      prior.add(dependency);
      for (const parent of visit(dependency)) prior.add(parent);
    }
    visiting.delete(id);
    ancestors.set(id, prior);
    return prior;
  }
  for (const task of tasks) visit(task.id);
  return ancestors;
}

function ownership(writers, ancestors) {
  // Track spelling and file/directory use at every component, even when the
  // leaves differ. Compare all writers so a later join cannot hide a conflict.
  const root = new Map();
  for (const { id, files } of writers) {
    for (const file of files) {
      let directory = root;
      const parts = file.split('/');
      for (const [index, part] of parts.entries()) {
        const key = fold(part);
        const leaf = index === parts.length - 1;
        if (!directory.has(key)) directory.set(key, { part, leaf, children: new Map(), owners: [] });
        const entry = directory.get(key);
        if (entry.part !== part || entry.leaf !== leaf)
          fail('ambiguous_path', 'Use consistent path spelling and keep file names separate from directories.');
        if (leaf) {
          if (entry.owners.includes(id)) fail('duplicate_file', 'List each file only once per task.');
          if (entry.owners.some(other => !ancestors.get(id).has(other) && !ancestors.get(other).has(id)))
            fail('file_conflict', 'Add a dependency to order every pair of writers sharing a file.');
          entry.owners.push(id);
        }
        directory = entry.children;
      }
    }
  }
}

export function validateTeam(input, maxConcurrency = 4) {
  const plan = copyPlan(input);
  const { id, sourceId, title, tasks, requestLimit, minutes, concurrency } = plan;
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) fail('invalid_id', 'Use a valid team ID.');
  if (!text(sourceId, 256) || sourceId !== sourceId.trim()) fail('invalid_source', 'Choose a source session.');
  if (!text(title, 100)) fail('invalid_title', 'Give the plan a title of 1 to 100 characters.');
  plan.title = title.trim();
  if (tasks.length < 2) fail('invalid_tasks', 'Include 2 to 8 tasks.');
  if (!integer(requestLimit, 2 * tasks.length, 100))
    fail('invalid_request_limit', 'Allow at least two requests per task and at most 100 in total.');
  if (!integer(minutes, 1, 60)) fail('invalid_minutes', 'Choose a whole number of minutes from 1 to 60.');
  if (!Number.isSafeInteger(maxConcurrency) || !integer(concurrency, 1, Math.min(4, maxConcurrency)))
    fail('invalid_concurrency', 'Choose 1 to 4 concurrent tasks within the host limit.');

  tasks.forEach(validateTask);
  const ancestors = dependencies(tasks);
  const writers = tasks.filter(writer);
  if (!writers.length) fail('missing_writer', 'Include an implementer or integrator.');
  for (const task of tasks) {
    if (task.role === 'tester' && writers.some(writer => !ancestors.get(task.id).has(writer.id)))
      fail('test_order', 'Make every tester depend on all writers, directly or through other tasks.');
  }
  const reviewers = tasks.filter(task => task.role === 'reviewer');
  if (reviewers.length !== 1 || reviewers[0].gate !== 'approval' ||
      ancestors.get(reviewers[0].id).size !== tasks.length - 1)
    fail('invalid_reviewer', 'Include one final reviewer who waits for every other task and requires approval.');
  ownership(writers, ancestors);
  return plan;
}
