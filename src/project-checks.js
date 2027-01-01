import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { privateDirectory } from './project-memory.js';
import { verificationFilters, verificationPlan } from './verify-rules.js';

const windows = process.platform === 'win32';
// A separate data-only smoke check for one small file, never an automatic
// fallback from a blocked runner. Do not interpolate paths or emit file text.
export const manifestCheck = windows ? [
  "try { $f = Get-Item -LiteralPath package.json -Force -ErrorAction Stop;",
  "if ($f.PSIsContainer -or $f.LinkType -or $f.Length -gt 262144) { throw 'Unavailable' };",
  "$text = Get-Content -LiteralPath package.json -Raw -Encoding utf8 -ErrorAction Stop;",
  "if ($text -notmatch '^\\s*\\{') { throw 'Expected object' };",
  "$text | ConvertFrom-Json -ErrorAction Stop | Out-Null",
  "} catch { Write-Output 'not ok 1 - package manifest' '# tests 1' '# pass 0' '# fail 1'; exit 1 };",
  "Write-Output 'ok 1 - package manifest' '# tests 1' '# pass 1' '# fail 0'",
].join(' ') : `node -e 'try {
  const fs=require("node:fs"), p="package.json", stat=fs.lstatSync(p);
  if(!stat.isFile() || stat.nlink!==1 || stat.size>262144) throw Error();
  const data=JSON.parse(fs.readFileSync(p,"utf8"));
  if(!data || typeof data!=="object" || Array.isArray(data)) throw Error();
  console.log("ok 1 - package manifest\\n# tests 1\\n# pass 1\\n# fail 0");
} catch { console.log("not ok 1 - package manifest\\n# tests 1\\n# pass 0\\n# fail 1"); process.exitCode=1; }'`.replace(/\n */g,' ');
// Keep the owner preview and the actual shell arguments on one allowlist.
// Never persist a command, executable path or working directory from a client.
const presets = [
  {id:'off',label:'Off',command:''},
  {id:'node-test',label:'Node.js',command:windows ? 'node.exe --test' : 'node --test'},
  {id:'npm-test',label:'npm',command:windows ? 'npm.cmd test' : 'npm test'},
  {id:'pytest',label:'pytest',command:(windows ? 'python.exe' : 'python3')+' -m pytest -p no:cacheprovider'},
  {id:'package-json',label:'Load package.json only',command:manifestCheck},
];

export function teamCheckPresets() {
  return presets.filter(item=>item.id!=='off').map(item=>({...item}));
}

const locked = () => process.env.DSH_PRO_VERIFY_RULES !== undefined;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stat = path => lstatSync(path,{bigint:true,throwIfNoEntry:false});
const handle = fd => fstatSync(fd,{bigint:true});
const identity = info => [info.dev,info.ino,info.birthtimeNs].join('-');
const stamp = info => info && [identity(info),info.size,info.mtimeNs,info.ctimeNs,info.nlink].join('-');
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const maxBytes = 16384;

class ChecksError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code='unavailable') { throw new ChecksError(code); }

function settings({preset,include,timeoutMs}) {
  if (!presets.some(item=>item.id===preset) || !verificationFilters(include,timeoutMs) ||
      new Set(include).size!==include.length ||
      include.some(glob=>!glob.isWellFormed() || glob.trim()!==glob || controls.test(glob))) fail('invalid');
  return {preset,include:[...include],timeoutMs};
}

function request(value) {
  if (!value || Object.getPrototypeOf(value)!==Object.prototype || Reflect.ownKeys(value).length!==4 ||
      !['preset','include','timeoutMs','revision'].every(key=>Object.hasOwn(value,key)) ||
      typeof value.revision!=='string' || !/^[a-f0-9]{64}$/.test(value.revision)) fail('invalid');
  return {...settings(value),revision:value.revision};
}

function absolute(path) {
  if (!isAbsolute(path) || !path.isWellFormed() || controls.test(path) || resolve(path)!==path ||
      dirname(path)===path || (windows && (!/^[a-z]:\\/i.test(path) ||
        /[:*?"<>|]|[. ](?:\\|$)/.test(path.slice(2))))) fail();
}

function contains(parent,path) {
  const rel = relative(parent,path);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
}

function directory(path) {
  const info = stat(path);
  if (info && (!info.isDirectory() || realpathSync.native(path)!==path)) fail();
  return info;
}

// Reject aliases and overlapping profile/workspace trees. Replacing the
// workspace at the same path must never inherit the old owner's selection.
function storage({home,root},create=false,folder='project-checks') {
  absolute(root);
  absolute(home);
  const workspace = directory(root);
  if (!workspace || !directory(dirname(home)) || contains(root,home) || contains(home,root)) fail();
  const key = digest([root,identity(workspace)]);
  const dir = join(home,'pro',folder);
  const store = {home,root,key,dir,path:join(dir,key+'.json'),lock:join(dir,key+'.lock')};
  const chain = [];
  for (const path of [home,join(home,'pro'),dir]) {
    if (create && path!==dir && !stat(path)) {
      try { mkdirSync(path,{mode:0o700}); }
      catch (error) { if (error.code!=='EEXIST') throw error; }
    }
    const info = directory(path);
    if (!info) return store;
    if (!windows && (info.uid!==BigInt(process.getuid()) || (info.mode & (path===dir ? 0o077n : 0o022n)))) fail();
    chain.push(identity(info));
  }
  return {...store,scope:digest([key,...chain])};
}

async function prepare(options,create=false,folder='project-checks') {
  const store = storage(options,create,folder);
  if (!create && !store.scope) return store;
  await privateDirectory(store.dir,create);
  const ready = storage(store,false,folder);
  if (!ready.scope || ready.key!==store.key || (store.scope && ready.scope!==store.scope)) fail();
  return ready;
}

function file(path) {
  const info = stat(path);
  if (info && (!info.isFile() || info.nlink!==1n || realpathSync.native(path)!==path ||
      (!windows && (info.uid!==BigInt(process.getuid()) || (info.mode & 0o077n))))) fail();
  return info;
}

// privateDirectory gives only this user inheritable full access. Require
// exactly that inherited grant on the new staging file and on every read.
const run = promisify(execFile);
let account;
async function inheritedAccess(path) {
  const system = join(process.env.SystemRoot,'System32');
  const options = {windowsHide:true,timeout:5000};
  account ??= (await run(join(system,'whoami.exe'),[],options)).stdout.trim();
  const {stdout} = await run(join(system,'icacls.exe'),[path,'/L'],options);
  const acl = stdout.split(/\r?\n\r?\n/)[0].trimEnd();
  if (!account || acl.toLowerCase()!==(path+' '+account+':(I)(F)').toLowerCase()) fail();
}

// Keep the same canonical workspace, private ACL and file identity rules for
// evidence as for test presets. The directory name never comes from a client.
export async function demoStorage(options,create=false) {
  const store=await prepare(options,create,'demos');
  return {...store,file,stamp,identity,
    checkAccess:async path=>{ if (windows) await inheritedAccess(path); },
    current:()=>{
      const now=storage(options,false,'demos');
      return now.key===store.key && now.scope===store.scope;
    }};
}

function empty(store,isLocked=false) {
  return {preset:'off',include:['**'],timeoutMs:15000,revision:digest([store.home,store.key,isLocked])};
}

function present(value,isLocked=false) {
  return {...value,locked:isLocked,presets:presets.map(item=>({...item}))};
}

// Bind each revision to its publication, even on a change back to the
// original settings. Canonical encoding rejects duplicate keys and extras.
function encode(store,info,{preset,include,timeoutMs},nonce) {
  if (typeof nonce!=='string' || !/^[a-f0-9]{32}$/.test(nonce)) fail();
  const record = {version:1,scope:store.scope,source:identity(info),nonce,preset,include,timeoutMs};
  const revision = digest(record);
  return {value:{preset,include,timeoutMs,revision},bytes:Buffer.from(JSON.stringify({...record,revision}))};
}

async function load(store) {
  const info = store.scope && file(store.path);
  if (!info) return {value:empty(store)};
  if (info.size>maxBytes) fail();
  const version = stamp(info);
  if (windows) await inheritedAccess(store.path);
  if (storage(store).scope!==store.scope) fail();
  const fd = openSync(store.path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try {
    const data = Buffer.alloc(Number(info.size));
    if (stamp(handle(fd))!==version || readSync(fd,data,0,data.length,0)!==data.length ||
        stamp(handle(fd))!==version || stamp(file(store.path))!==version) fail();
    const record = JSON.parse(data);
    const {value,bytes} = encode(store,info,settings(record),record.nonce);
    if (!bytes.equals(data)) fail();
    return {value,version};
  } finally { closeSync(fd); }
}

export async function readProjectChecks(options) {
  try {
    if (locked()) return present(empty(storage(options),true),true);
    const {value} = await load(await prepare(options));
    return present(value,locked());
  } catch { fail(); }
}

function authorize(guard) {
  if (typeof guard!=='function' || guard()!==true) fail('forbidden');
  if (locked()) fail('locked');
}

// The exclusive staging file serializes independent writers. Never steal a
// lock. Compare the client's revision under the lock and recheck authority
// synchronously at publication, after all asynchronous permission checks.
async function publish(store,next,guard) {
  let fd;
  try { fd = openSync(store.lock,'wx',0o600); }
  catch (error) { fail(error.code==='EEXIST' ? 'conflict' : 'unavailable'); }
  const owned = () => {
    const info = file(store.lock);
    return info && identity(info)===identity(handle(fd));
  };
  let published = false;
  try {
    if (windows) await inheritedAccess(store.lock);
    const {value,version} = await load(store);
    if (next.revision!==value.revision) fail('conflict');
    const check = () => {
      if (!owned() || storage(store).scope!==store.scope || stamp(file(store.path))!==version) fail('conflict');
    };
    check();
    const encoded = encode(store,handle(fd),next,randomBytes(16).toString('hex'));
    if (encoded.bytes.length>maxBytes || handle(fd).size!==0n) fail();
    writeFileSync(fd,encoded.bytes);
    fsyncSync(fd);
    authorize(guard);
    check();
    renameSync(store.lock,store.path);
    published = true;
    if (!windows) {
      const dir = openSync(store.dir,constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
    return present(encoded.value);
  } finally {
    try { if (!published && owned()) unlinkSync(store.lock); }
    finally { closeSync(fd); }
  }
}

export async function saveProjectChecks(options,value,guard) {
  try {
    authorize(guard);
    const next = request(value);
    const store = await prepare(options,true);
    authorize(guard);
    return await publish(store,next,guard);
  } catch (error) {
    if (error instanceof ChecksError) throw error;
    fail();
  }
}

// Re-read for every mutation. An update or a different directory at the
// same path invalidates a pending check, including during native approval.
export async function projectCheckPlan(options,files) {
  if (locked()) return;
  try {
    const store = await prepare(options);
    const {value,version} = await load(store);
    const {preset,include,timeoutMs} = value;
    if (preset==='off') return;
    const {command} = presets.find(item=>item.id===preset);
    const raw = JSON.stringify({root:store.root,rules:[{command,include,timeoutMs}]});
    const plan = verificationPlan(raw,store.root,files);
    if (plan.length) return {plan,current() {
      try { return !locked() && storage(store).scope===store.scope && stamp(file(store.path))===version; }
      catch { return false; }
    }};
  } catch { /* An unreadable profile can never authorize execution. */ }
}
