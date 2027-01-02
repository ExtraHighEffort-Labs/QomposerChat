#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const release = dirname(import.meta.dirname);

export function standaloneHome(env, profile = homedir(), cwd = process.cwd()) {
  const override = env.QOMPOSERCHAT_HOME?.trim() || env.DSH_HOME?.trim();
  if (!override) return join(profile, '.qomposerchat');
  if (/^~[\\/]/.test(override)) return resolve(profile, override.slice(2));
  return resolve(cwd, override);
}

function contains(parent, path) {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

async function initializeHome() {
  const home = standaloneHome(process.env);
  const root = existsSync(join(release, 'manifest.json')) && dirname(dirname(release));
  const install = root && existsSync(join(root, 'current.json')) ? root : release;
  if (dirname(home) === home || contains(install, home) || contains(home, install))
    throw Error('Choose a separate QomposerChat data directory outside the installation.');
  const isDefault = !process.env.QOMPOSERCHAT_HOME?.trim() && !process.env.DSH_HOME?.trim();
  const exists = existsSync(home);
  if (isDefault || !exists) {
    const { privateDirectory } = await import('../runtime/node_modules/@deepseek-ai/dsh-base/project-memory.js');
    if (!exists) mkdirSync(dirname(home), { recursive: true, mode: 0o700 });
    await privateDirectory(home, true);
    // Only a new, dedicated home can be opted into removal later. Never mark
    // a pre-existing folder, including an existing upstream DSH_HOME.
    if (!exists) writeFileSync(join(home, '.qomposerchat-home'), home, { flag: 'wx', mode: 0o600 });
  } else if (!lstatSync(home).isDirectory() || realpathSync.native(home) !== home) {
    throw Error('Use a local data directory without links.');
  }
  process.env.DSH_HOME = home;
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const { appVersion, buildId } = JSON.parse(readFileSync(join(release, 'manifest.json'), 'utf8'));
  if (action === '--version' || action === '-V') {
    console.log('QomposerChat v' + appVersion + ' (build ' + buildId + ')');
    return;
  }
  if (!action || action === '-h' || action === '--help') {
    console.log('QomposerChat v' + appVersion + '\n' +
      'Usage: qomposerchat <command> [options]\n\n' +
      '  web [options]                  Start the web workspace\n' +
      '  headless <prompt>              Run one task\n' +
      '  --profile <name> [options]     Start a named profile\n' +
      '  plugin --profile <name> ...    Manage profile plugins\n' +
      '  memory list|add|forget|clear   Manage project memory\n' +
      '  checkpoints list|show|restore  Inspect or restore changes\n' +
      '  update [--version vX.Y.Z] [--from-local <directory>]\n' +
      '  rollback                       Switch to the previous installation\n' +
      '  uninstall [--purge-data]       Keep your data unless explicitly purged\n' +
      '  --version                      Print the app version and build ID');
    return;
  }
  if (['update','rollback','uninstall'].includes(action))
    throw Error('Use the installed qomposerchat command to manage this installation.');
  await initializeHome();
  if (action === 'memory' || action === 'checkpoints') {
    const scope = {home: process.env.DSH_HOME, root: process.cwd()};
    if (action === 'memory') {
      const { memoryCommand } = await import('../runtime/node_modules/@deepseek-ai/dsh-base/memory-commands.js');
      console.log(await memoryCommand(args, scope));
    } else {
      const { checkpoints } = await import('../runtime/node_modules/@deepseek-ai/dsh-base/checkpoint-commands.js');
      await checkpoints(args, scope);
    }
    return;
  }
  // This is the app process's PATH only. Plugin scripts can invoke node
  // without a system installation or a global package manager.
  process.env.PATH = join(release, 'node') + delimiter + (process.env.PATH ?? '');
  const { runCli } = await import('../runtime/lib/bin.js');
  await runCli({packageManager: {command: join(release, 'node', 'pnpm', 'pnpm.exe')}});
}

if (import.meta.main) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
