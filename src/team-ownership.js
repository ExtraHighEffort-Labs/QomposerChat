import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { isTeamFile } from './team-plan.js';
import { preflightTeamFiles } from './team-workspace.js';

const writer = task => task?.role === 'implementer' || task?.role === 'integrator';
const refused = () => { throw Error('Unavailable in this team session.'); };

function localWriter(role, exec) {
  return writer(role?.team) && !!role.agent && role.agent === exec?.agent &&
    !role.review && !role.beforeStart && !role.end && !role.control?.signal?.aborted &&
    !exec.signal?.aborted && exec.host === undefined && exec.parent === undefined &&
    exec.arguments?.sandbox_permissions === undefined;
}

// The assigned spelling, the directory entries and the native target must all
// agree. Repeat the wave's component and alias checks for each use, including
// for new files whose missing directories the native write tool will create.
function inspect(role, exec) {
  if (!localWriter(role, exec) || (exec.name !== 'edit' && exec.name !== 'write')) refused();
  const { tree, team } = role;
  const file = exec.arguments?.file_path;
  if (!isTeamFile(file) || !Array.isArray(team.files) || !team.files.includes(file) ||
      role.agent.session?.header?.cwd !== tree ||
      (role.current !== undefined && role.current() !== true) ||
      (process.platform === 'win32' && !/^[A-Za-z]:\\/.test(tree)) ||
      !isAbsolute(tree) || tree === parse(tree).root || resolve(tree) !== tree) refused();
  const root = lstatSync(tree, { bigint: true });
  if (!root.isDirectory() || realpathSync.native(tree) !== tree ||
      [root.dev, root.ino, root.birthtimeNs].join('/') !== role.identity) refused();

  const path = resolve(tree, file);
  if (relative(tree, path).split(sep).join('/') !== file) refused();
  preflightTeamFiles(tree, [file]);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry && exec.name !== 'write') refused();
  if (entry && (!entry.isFile() || entry.nlink !== 1 || realpathSync.native(path) !== path)) refused();
  return { path, exists: !!entry };
}

// A positive answer only lets the normal delegation guard continue. The
// execution still needs the native approval, sandbox and intent decisions.
export function canMutateTeamFile(role, exec) {
  try { inspect(role, exec); return true; } catch { return false; }
}

export function installTeamOwnership(ctx, active) {
  const pending = new WeakMap(), versions = new WeakMap();
  const roleOf = exec => active.get(exec?.agent?.id);

  // The stock base disables fs-observation-policy. Keep a separate record of
  // successful native reads and the writer's own committed after-images. A
  // failed or suppressed read must never turn into permission to overwrite.
  ctx.on('fs/observed', (target, observation, exec) => {
    const role = roleOf(exec);
    if (localWriter(role, exec) && ['read', 'edit', 'write'].includes(exec.name))
      pending.set(exec, { role, target, observation });
  });
  ctx.on('tools/result', (exec, result) => {
    const seen = pending.get(exec);
    if (!seen) return;
    pending.delete(exec);
    const { role, target, observation } = seen;
    if (roleOf(exec) !== role || !localWriter(role, exec)) return;
    const path = ctx.fs.processPath(target);
    const file = relative(role.tree, path).split(sep).join('/');
    if (!role.team.files.includes(file) || resolve(role.tree, file) !== path ||
        (exec.name !== 'read' && exec.arguments?.file_path !== file)) return;
    let known = versions.get(role);
    if (!known) versions.set(role, known = new Map());
    known.delete(path);
    if (result.isError !== false || result.value?.path !== path || target.displayPath !== path ||
        observation.kind !== 'present' || typeof observation.version !== 'string' || !observation.version ||
        !exec.definition || exec.definition !== ctx.tools.get(exec.name, exec.agent)) return;
    if (exec.name === 'read' && (!Array.isArray(result.value.lines) || result.content?.length !== 1 ||
        result.content[0].type !== 'text' ||
        result.content[0].text !== exec.definition.output.render(exec.arguments, result.value)[0].text)) return;
    known.set(path, observation.version);
    // Keep the last committed version separate from later reads. Only the
    // former is evidence of what this writer actually left in the worktree.
    if (exec.name !== 'read') role.observations.set(file, observation.version);
  });

  function check(role, name, target, exec) {
    try {
      if (roleOf(exec) !== role || name === 'delete' || exec.name !== name) refused();
      const { path, exists } = inspect(role, exec);
      if (target.displayPath !== path || ctx.fs.processPath(target) !== path) refused();
      return { path, exists, version: versions.get(role)?.get(path) };
    } catch { refused(); }
  }

  // Wrap the native single-slot decisions. Never swallow a refusal, replace
  // another policy's version or let an absent policy mean unconditional I/O.
  for (const name of ['write', 'edit', 'delete']) {
    ctx.on('fs/' + name + '-intent', async (target, exec, next) => {
      const role = roleOf(exec);
      if (role?.team === undefined) return next();
      const { path, exists, version } = check(role, name, target, exec);
      if (exists !== !!version) throw Error('Read the assigned file before editing or overwriting it.');
      const intent = await next();
      const current = check(role, name, target, exec);
      if (current.path !== path || current.exists !== exists || current.version !== version) refused();
      const kind = name === 'edit' ? undefined : exists ? 'replaceIfVersion' : 'createIfAbsent';
      if (intent !== undefined) {
        if (!intent || intent.kind !== kind || intent.version !== version) refused();
        return intent;
      }
      if (name === 'edit') return { version };
      return exists ? { kind, version } : { kind };
    }, { prepend: true });
  }
}
