// Read-only repository facts. Git only ever lists the index, trees, ignore
// rules and attributes. It never compares a working file, because that can
// start a clean filter chosen by the project. Anything unusual is unknown.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { lstat, open, readlink } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const windows = process.platform==='win32';
const nothing = windows ? 'NUL' : '/dev/null';
const maxEntries = 20000, maxReads = 256, maxFile = 8n<<20n, maxBytes = 32<<20;
const unknown = () => { throw Error('Repository details unavailable'); };
const info = path => lstatSync(path,{bigint:true,throwIfNoEntry:false});
const stamp = s => s && [s.dev,s.ino,s.birthtimeNs,s.size,s.mtimeNs,s.ctimeNs].join('/');

function real(path,kind) {
  const stat=info(path);
  if (!stat || !(kind==='file' ? stat.isFile() : stat.isDirectory()) || realpathSync.native(path)!==path) unknown();
  return stat;
}

async function text(path,signal,limit=4096) {
  const before=real(path,'file');
  if (before.size>BigInt(limit)) unknown();
  const handle=await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try {
    if (stamp(await handle.stat({bigint:true}))!==stamp(before)) unknown();
    const bytes=Buffer.alloc(Number(before.size));
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    signal.throwIfAborted();
    if (bytesRead!==bytes.length) unknown();
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  } finally { await handle.close(); }
}

// A pointer file may name a local directory. Never touch a network share or
// a device, since merely opening one can disclose credentials.
function pointer(base,value) {
  const line=value.replace(/\r?\n$/,'');
  if (!line || /\p{Cc}/u.test(line) || /^[\\/]{2}/.test(line) ||
      (windows && (/^[\\/]/.test(line) || (/:/.test(line.replace(/^[a-z]:[\\/]/i,'')))))) unknown();
  return resolve(base,line);
}

// Only a repository rooted at the workspace itself, or a linked worktree that
// its own repository registers. A parent repository stays out of scope.
export async function locateRepository(root,signal) {
  real(root);
  const dot=join(root,'.git');
  const stat=info(dot);
  if (!stat) return;
  let dir=dot, common=dot;
  if (stat.isFile()) {
    const link=/^gitdir: (.+)$/s.exec(await text(dot,signal))?.[1];
    if (!link) unknown();
    dir=pointer(root,link);
    real(dir);
    common=pointer(dir,await text(join(dir,'commondir'),signal));
    if (pointer(dir,await text(join(dir,'gitdir'),signal))!==dot || dirname(dir)!==join(common,'worktrees')) unknown();
  }
  real(common);
  return {root,dir,common,head:join(dir,'HEAD')};
}

export async function readBranch(repo,signal) {
  const name=/^ref: refs\/heads\/([^\r\n]+)\r?\n?$/.exec(await text(repo.head,signal))?.[1];
  // Detached heads and reftable placeholders have no branch to show.
  if (!name || name.length>255 || name==='.invalid' || /[\s\p{Cc}\p{Cf}~^:?*[\\]|\.\.|@\{/u.test(name)) return null;
  return name;
}

function executable() {
  const names=windows
    ? ['ucrt64','mingw64'].map(prefix=>join(process.env.ProgramFiles,'Git',prefix,'bin','git.exe'))
    : ['/usr/bin/git','/usr/local/bin/git'];
  return names.find(existsSync) ?? unknown();
}

function runner(repo,signal) {
  const binary=executable(), home=dirname(binary);
  const env={PATH:home,HOME:home,XDG_CONFIG_HOME:home,LC_ALL:'C',
    ...(windows && {SystemRoot:process.env.SystemRoot}),
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:nothing,GIT_ATTR_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',
    GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'};
  const fixed=['--no-pager','--git-dir='+repo.dir,'--work-tree='+repo.root,'-c','core.hooksPath='+nothing,
    '-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','core.excludesFile='+nothing,
    '-c','core.attributesFile='+nothing,'-c','protocol.allow=never'];
  async function execute(args,cwd,input) {
    const command=run(binary,args,{cwd,env,signal,windowsHide:true,timeout:8000,maxBuffer:8<<20,
      killSignal:'SIGKILL',encoding:'buffer'});
    command.child.stdin?.on('error',()=>command.child.kill()).end(input);
    const {stdout,stderr}=await command;
    if (stderr.length) unknown();
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(stdout);
  }
  return {
    git:(args,input)=>execute([...fixed,...args],repo.root,input),
    // Runs outside the repository, before Git loads any of its settings.
    names:file=>execute(['config','--file',file,'--no-includes','--null','--name-only','--list'],home),
  };
}

const rows=text=>{
  if (text && !text.endsWith('\0')) unknown();
  const list=text ? text.slice(0,-1).split('\0') : [];
  if (list.length>maxEntries) unknown();
  return list;
};

const record=/([A-Za-z?]) (\d{6}) ([a-f0-9]{40}(?:[a-f0-9]{24})?) ([0-3])\t([^\0]+)\0  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n  dev: \d+\tino: \d+\n  uid: \d+\tgid: \d+\n  size: (\d+)\tflags: ([a-f0-9]+)\n/y;
function index(value) {
  const list=[];
  let at=0;
  while (at<value.length) {
    record.lastIndex=at;
    const m=record.exec(value);
    if (!m || list.length>=maxEntries) unknown();
    at=record.lastIndex;
    list.push({tag:m[1],mode:m[2],oid:m[3],stage:m[4],file:m[5],
      ctime:BigInt(m[6])*1000000000n+BigInt(m[7]),mtime:BigInt(m[8])*1000000000n+BigInt(m[9]),
      size:BigInt(m[10]),added:!!(parseInt(m[11],16) & 0x20000000)});
  }
  return list;
}

const blob=(oid,bytes)=>createHash(oid.length===40?'sha1':'sha256')
  .update('blob '+bytes.length+'\0').update(bytes).digest('hex')===oid;

async function same(root,entry,stat,signal,budget) {
  const path=join(root,entry.file);
  if (--budget.files<0 || stat.size>maxFile || (budget.bytes-=Number(stat.size))<0) unknown();
  if (!await budget.allow(entry.file)) unknown();
  signal.throwIfAborted();
  if (stat.isSymbolicLink()) {
    const target=await readlink(path);
    return blob(entry.oid,Buffer.from(windows ? target.replaceAll('\\','/') : target));
  }
  if (realpathSync.native(path)!==path) unknown();
  const handle=await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try {
    if (stamp(await handle.stat({bigint:true}))!==stamp(stat)) unknown();
    const bytes=Buffer.alloc(Number(stat.size));
    for (let at=0; at<bytes.length;) {
      signal.throwIfAborted();
      const {bytesRead}=await handle.read(bytes,at,bytes.length-at,at);
      if (!bytesRead) unknown();
      at+=bytesRead;
    }
    if (blob(entry.oid,bytes)) return true;
    // Checkouts may expand line endings. That alone is not a change.
    return !bytes.includes(0) && bytes.includes('\r\n') &&
      blob(entry.oid,Buffer.from(bytes.toString('latin1').replaceAll('\r\n','\n'),'latin1'));
  } finally { await handle.close(); }
}

async function count(repo,signal,allow) {
  const {root,dir,common}=repo;
  const configs=[join(common,'config'),...[...new Set([common,dir])].map(d=>join(d,'config.worktree')).filter(info)];
  const staged=join(dir,'index');
  const state=()=>[...configs,staged,repo.head].map(path=>stamp(info(path))).join('|');
  const before=state();
  for (const file of configs) if (real(file,'file').size>1n<<20n) unknown();
  for (const path of ['objects','refs']) real(join(common,path));
  // Borrowed objects can live anywhere, including on a share.
  if (info(join(common,'objects/info/alternates'))) unknown();
  if (info(staged)) real(staged,'file');
  const {git,names}=runner(repo,signal);
  for (const file of configs)
    if ((await names(file)).split('\0').some(name=>/^include(?:if)?\./i.test(name))) unknown();

  const missing=error=>{
    if (error.code===1 && !error.stderr?.length && !signal.aborted) return '';
    throw error;
  };
  const [listing,others,commit]=await Promise.all([
    git(['ls-files','-v','--stage','--debug','-z']),
    git(['ls-files','--others','--exclude-standard','-z']),
    git(['rev-parse','--quiet','--verify','HEAD^{commit}']).catch(missing),
  ]);
  const entries=index(listing), changed=new Set(rows(others));
  // Nested repositories cannot be compared without entering them.
  if (entries.some(entry=>entry.mode==='160000')) unknown();
  if (!commit) for (const {file} of entries) changed.add(file);
  else for (const file of rows(await git(['diff-index','--cached','--name-only','--no-renames','--no-ext-diff',
    '--ignore-submodules=none','-z',commit.trim()]))) changed.add(file);

  const written=info(staged)?.mtimeNs ?? 0n;
  const fileMode=!windows &&
    (await git(['config','--type=bool','--default=true','--get','core.filemode'])).trim()==='true';
  const folders=new Map([['.',Promise.resolve(true)]]);
  // A tracked file behind a link is gone as far as this checkout goes.
  function folder(path) {
    if (!folders.has(path)) folders.set(path,(async()=>await folder(dirname(path)) &&
      !!(await lstat(join(root,path)).catch(absent))?.isDirectory())());
    return folders.get(path);
  }
  const absent=error=>{ if (!['ENOENT','ENOTDIR'].includes(error.code)) throw error; };
  const doubtful=[];
  async function inspect(entry) {
    const {file,mode,tag,stage,size}=entry;
    // Honor sparse checkouts and files the owner marked as unchanged.
    if (changed.has(file) || (tag!=='H' && stage==='0')) return;
    const stat=stage==='0' && !entry.added && await folder(dirname(file)) &&
      await lstat(join(root,file),{bigint:true}).catch(absent);
    const link=mode==='120000';
    if (!stat || !(stat.isFile() || (link && stat.isSymbolicLink())) || (link && !windows && !stat.isSymbolicLink()) ||
        (fileMode && !link && !!(stat.mode & 0o100n)!==(mode==='100755'))) return changed.add(file);
    // Git records size 0 when it could not trust the timestamp.
    if (size && size!==BigInt.asUintN(32,stat.size)) return changed.add(file);
    if (size!==BigInt.asUintN(32,stat.size) || stat.mtimeNs!==entry.mtime || stat.mtimeNs>=written ||
        (!windows && stat.ctimeNs!==entry.ctime)) doubtful.push({entry,stat});
  }
  for (let at=0; at<entries.length; at+=64) {
    signal.throwIfAborted();
    await Promise.all(entries.slice(at,at+64).map(inspect));
  }
  const budget={files:maxReads,bytes:maxBytes,allow}, differing=[];
  for (const {entry,stat} of doubtful)
    if (!await same(root,entry,stat,signal,budget)) differing.push(entry.file);
  if (differing.length) {
    // A converted file never matches its stored bytes. Do not call it changed.
    const values=(await git(['check-attr','-z','--stdin','filter','ident','working-tree-encoding'],
      differing.join('\0')+'\0')).split('\0');
    if (values.length!==differing.length*9+1) unknown();
    for (let i=2; i<values.length; i+=3) if (!['unspecified','unset'].includes(values[i])) unknown();
  }
  for (const file of differing) changed.add(file);
  signal.throwIfAborted();
  return state()===before ? changed.size : undefined;
}

// Paths that differ from HEAD: staged, unstaged and untracked. A rename is
// two paths. Try once more if Git moved underneath the first pass.
export async function countChanges(repo,signal,allow) {
  return await count(repo,signal,allow) ?? await count(repo,signal,allow) ?? null;
}

export const inside=(root,path)=>{
  const local=relative(root,path);
  return local && !/^\.\.(?:[\\/]|$)/.test(local) && !/^[a-z]:|^[\\/]/i.test(local) ? local.replaceAll('\\','/') : undefined;
};
