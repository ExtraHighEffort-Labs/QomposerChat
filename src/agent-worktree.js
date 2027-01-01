// Owner-initiated, local only. The caller supplies the registered project and
// trusted pool. Never reclaim an allocation, even on cancellation or failure.
import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';

const windows = process.platform === 'win32';
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const stat = path => lstatSync(path, { bigint:true, throwIfNoEntry:false });
const invalid = () => { throw Error('Unsafe or unregistered agent worktree'); };
const identity = info => [info.dev,info.ino,info.birthtimeNs].join('-');
const version = info => [identity(info),info.size,info.mtimeNs,info.ctimeNs].join('-');
const gitPath = path => windows ? path.replaceAll('\\','/') : path;

function location(path) {
  // A drive letter alone cannot distinguish a mapped share. Limit Windows
  // to the system volume and reject UNC, device and drive-relative names.
  if (typeof path !== 'string' || !path.isWellFormed() || path.length > 4096 ||
      (windows ? !/^[A-Za-z]:\\/.test(path) || path[0] !== process.env.SystemRoot[0] : !/^\/[^/]/.test(path)) ||
      /[\p{Cc}<>:"|?*]/u.test(path.slice(windows ? 2 : 0)) ||
      (!windows && path.includes('\\')) || resolve(path) !== path ||
      path.split(sep).some(part => /[. ]$|^\.git$/i.test(part) ||
        (windows && /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)))) invalid();
}

function entry(path, directory, optional = false) {
  const info = stat(path);
  if (!info && optional) return;
  if (!info || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n) ||
      realpathSync.native(path) !== path) invalid();
  return info;
}

function ownedDirectory(path) {
  // Check ancestors too, including links which resolve back to the same tree.
  for (let dir = path; dir !== parse(dir).root; dir = dirname(dir)) {
    if (!stat(dir)?.isDirectory()) invalid();
  }
  const info = entry(path,true);
  if (!windows && (info.uid !== BigInt(process.getuid()) || info.mode & 0o022n)) invalid();
  return identity(info);
}

function smallFile(path) {
  const info = entry(path,false);
  if (info.size > 16384n) invalid();
  const value = readFileSync(path,'utf8');
  if (version(entry(path,false)) !== version(info)) invalid();
  return value;
}

// Do not resolve git through the project, the current directory or PATH.
// Use the real Git for Windows binary so cancellation targets Git directly.
function executable() {
  const candidates = windows
    ? ['ucrt64','mingw64'].map(prefix => join(process.env.ProgramFiles,'Git',prefix,'bin','git.exe'))
    : ['/usr/bin/git','/usr/local/bin/git'];
  const git = candidates.find(file => stat(file)?.isFile());
  if (!git) throw Error('A local Git installation is required');
  return git;
}

function runner(git,signal) {
  const env = {
    ...(windows && { SystemRoot:process.env.SystemRoot }),
    PATH:dirname(git), HOME:dirname(git), XDG_CONFIG_HOME:dirname(git), LC_ALL:'C',
    GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:windows ? 'NUL' : '/dev/null',
    GIT_ATTR_NOSYSTEM:'1', GIT_NO_REPLACE_OBJECTS:'1', GIT_OPTIONAL_LOCKS:'0',
    GIT_NO_LAZY_FETCH:'1', GIT_ALLOW_PROTOCOL:'', GIT_TERMINAL_PROMPT:'0'
  };
  // A regular file cannot contain hooks, including on Windows.
  const options = ['--no-pager','-c','core.hooksPath=' + gitPath(git),
    '-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','protocol.allow=never',
    '-c','submodule.recurse=false','-c','gc.auto=0','-c','maintenance.auto=false',
    '-c','checkout.workers=1','-c','core.protectNTFS=true','-c','core.protectHFS=true'];
  return async (cwd, ...args) => {
    signal.throwIfAborted();
    // Wait for close on abort before returning control to the caller.
    const result = await new Promise((done,fail) => {
      const child = execFile(git,[...options,'-C',cwd,...args],{
        cwd:dirname(git), env, windowsHide:true, shell:false, timeout:15000,
        maxBuffer:8 * 1024 * 1024, killSignal:'SIGKILL', encoding:'buffer'
      },(error,stdout,stderr) => {
        signal.removeEventListener('abort',abort);
        if (signal.aborted) fail(signal.reason);
        // A successful status can still warn about inaccessible directories.
        else if (error || stderr.length) fail(Error('Agent worktree Git command failed: ' + args[0]));
        else done(stdout);
      });
      const abort = () => child.kill('SIGKILL');
      signal.addEventListener('abort',abort,{once:true});
      child.stdin.end();
    });
    return new TextDecoder('utf-8',{fatal:true}).decode(result);
  };
}

// Inspect only local keys, from outside the project, before Git ever enters
// the repository. Includes, filters, drivers, worktree overrides, external
// monitors, partial clones and unknown settings are deliberately unsupported.
const safeKeys = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|eol|longpaths|safecrlf|fscache|protectntfs|protecthfs)$/,
  /^extensions\.objectformat$/, /^user\.(name|email|signingkey)$/, /^commit\.gpgsign$/,
  /^remote\..+\.(url|pushurl|fetch)$/, /^branch\..+\.(remote|merge|pushremote|vscode-merge-base)$/
];

async function project({root,id,pool,signal}) {
  signal?.throwIfAborted();
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) invalid();
  location(root);
  location(pool);
  if (!relative(root,pool).startsWith('..' + sep) || !relative(pool,root).startsWith('..' + sep)) invalid();
  const source = ownedDirectory(root);
  const parent = ownedDirectory(pool);
  const common = join(root,'.git');
  const repo = ownedDirectory(common);
  const name = 'orbit-' + id;
  const tree = join(pool,name);
  const admin = join(common,'worktrees',name);
  const branch = 'orbit/' + id;
  const config = join(common,'config');
  const configInfo = entry(config,false);
  if (configInfo.size > 1024n * 1024n) invalid();
  const stamp = version(configInfo);
  entry(join(common,'HEAD'),false);
  for (const dir of ['objects','refs']) entry(join(common,dir),true);
  for (const dir of ['objects/info','objects/pack','info','refs/heads','refs/heads/orbit',
    'logs','logs/refs','logs/refs/heads','logs/refs/heads/orbit','worktrees']) entry(join(common,dir),true,true);
  for (const file of ['index','packed-refs','info/attributes','info/exclude','refs/heads/' + branch,
    'logs/refs/heads/' + branch]) entry(join(common,file),false,true);
  for (const file of ['commondir','config.worktree','objects/info/alternates','objects/info/http-alternates',
    'info/grafts','info/sparse-checkout']) if (stat(join(common,file))) invalid();

  const timeout = AbortSignal.timeout(45000);
  const control = signal ? AbortSignal.any([signal,timeout]) : timeout;
  const binary = executable();
  const run = runner(binary,control);
  const keys = await run(dirname(binary),'config','--file',config,'--no-includes','--null','--name-only','--list');
  if (keys.split('\0').some(key => key && !safeKeys.some(pattern => pattern.test(key))))
    throw Error('Unsupported local Git configuration for agent worktrees');
  function guard() {
    control.throwIfAborted();
    if (version(entry(config,false)) !== stamp || source !== ownedDirectory(root) ||
        parent !== ownedDirectory(pool) || repo !== ownedDirectory(common)) invalid();
  }
  const git = async (...args) => {
    guard();
    const result = await run(...args);
    guard();
    return result;
  };
  if (await git(root,'rev-parse','--show-toplevel','--absolute-git-dir') !==
      gitPath(root) + '\n' + gitPath(common) + '\n') invalid();
  return {root,tree,admin,common,branch,git,guard,source,parent,repo};
}

function registration(ctx,base) {
  const {tree,admin,common,branch,source,parent,repo,guard} = ctx;
  guard();
  const checkout = ownedDirectory(tree);
  const adminId = ownedDirectory(admin);
  if (smallFile(join(tree,'.git')) !== 'gitdir: ' + gitPath(admin) + '\n' ||
      smallFile(join(admin,'gitdir')) !== gitPath(join(tree,'.git')) + '\n' ||
      smallFile(join(admin,'commondir')) !== '../..\n' ||
      smallFile(join(admin,'HEAD')) !== 'ref: refs/heads/' + branch + '\n' ||
      stat(join(admin,'config.worktree')) || stat(join(admin,'locked'))) invalid();
  entry(join(common,'worktrees'),true);
  return JSON.stringify({branch,base,source,parent,repo,checkout,adminId});
}

async function verify(ctx,base,creating) {
  const {tree,admin,common,branch,git} = ctx;
  const marker = join(admin,'orbit-owner');
  const record = registration(ctx,base);
  entry(join(admin,'index'),false);
  if (!creating && smallFile(marker) !== record) invalid();
  const actual = await git(tree,'rev-parse','--path-format=absolute','--show-toplevel',
    '--absolute-git-dir','--git-common-dir','HEAD^{commit}','--symbolic-full-name','HEAD');
  if (actual !== [tree,admin,common,base,'refs/heads/' + branch].map(gitPath).join('\n') + '\n' ||
      registration(ctx,base) !== record) invalid();
  if (creating) writeFileSync(marker,record,{flag:'wx',mode:0o600});
  if (smallFile(marker) !== record) invalid();
  return true;
}

export async function createAgentWorktree({root,id,signal,pool}) {
  const ctx = await project({root,id,signal,pool});
  const {tree,admin,branch,git,guard} = ctx;
  if (stat(tree) || stat(admin)) invalid();
  const base = (await git(root,'rev-parse','--verify','HEAD^{commit}')).trimEnd();
  if (!oid.test(base)) invalid();
  const snapshot = await git(root,'ls-tree','-rz',base);
  if (snapshot.split('\0').some(line => line && !/^100(?:644|755) blob [a-f0-9]+\t/.test(line)))
    throw Error('Unsupported links or submodules in the committed project');
  // Also reject skip-worktree, assume-unchanged, unmerged, links and gitlinks.
  const index = await git(root,'ls-files','-v','--stage','-z');
  if (index.split('\0').some(line => line && !/^H 100(?:644|755) [a-f0-9]+ 0\t/.test(line)))
    throw Error('Unsupported Git index or linked files in source project');
  const status = cwd => git(cwd,'status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=all');
  if (await status(root)) throw Object.assign(Error('Commit or set aside source changes before starting an agent worktree'),
    {code:'dirty_source'});
  if (await git(root,'for-each-ref','--format=%(refname)','refs/heads/' + branch) ||
      await git(root,'rev-parse','--verify','HEAD^{commit}') !== base + '\n') invalid();
  guard();
  mkdirSync(tree,{mode:0o700});
  const reserved = ownedDirectory(tree);
  await git(root,'worktree','add','--quiet','--no-checkout','--no-track','-b',branch,'--',tree,base);
  registration(ctx,base);
  if (reserved !== ownedDirectory(tree) || stat(join(admin,'index'))) invalid();
  // Populate only the newly registered, still empty checkout. No reset, hooks
  // or implicit checkout of a remote-tracking branch.
  await git(tree,'read-tree','-m','-u',base);
  registration(ctx,base);
  if (await status(tree)) throw Error('Agent worktree checkout is incomplete');
  if (await status(root) || await git(root,'rev-parse','--verify','HEAD^{commit}') !== base + '\n')
    throw Error('Source changed during agent worktree creation');
  await verify(ctx,base,true);
  return {tree,base,branch};
}

export async function checkAgentWorktree({root,id,pool,tree,base,signal}) {
  if (typeof base !== 'string' || !oid.test(base)) invalid();
  const ctx = await project({root,id,pool,signal});
  if (tree !== ctx.tree) invalid();
  return verify(ctx,base,false);
}
