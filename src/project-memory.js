// Only explicit user operations create notes. Nothing is collected from sessions or files.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const kinds = new Set(['decision', 'convention', 'command', 'lesson']);
const maxNotes = 32;
const maxBytes = 512;
const validId = id => typeof id === 'string' && /^[0-9a-f]{12}$/.test(id);
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const sensitive = [
  /-----BEGIN [^-]*PRIVATE KEY-----/i,
  /\bbearer\s+\S+|\bbasic\s+[a-z0-9+/]{12,}={0,2}/i,
  /(?:api[-_ ]?key|token|password|passwd|pwd|secret|authorization|cookie|private[-_ ]?key|credential|session[-_ ]?id|access[-_ ]?key)["']?\s*[:=]/i,
  /\b(?:api[-_ ]?key|(?:access|refresh|auth)[-_ ]?token|password|client[-_ ]?secret)\s+(?:is\s+)?\S+/i,
  /--(?:api[-_]?key|[\w-]*token|password|secret|auth|cookie)\s/i,
  /\b(?:sk[-_]|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|AIza|AKIA|ASIA|ya29\.|hf_|pypi-)[a-z0-9_.-]{6,}/i,
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/,
  /:\/\/[^\s/]*@|:\/\/\S*(?:log[-_]?in|sign[-_]?in|auth|activate|verify|magic[-_]?link|[?&#](?:key|code|sig|signature|session|ticket)=)/i,
];

function invalid() { throw Error('Invalid project memory'); }

export function normalizeNote(text,kind) {
  if (typeof text !== 'string' || text.length > 4096 || !text.isWellFormed() || controls.test(text)) invalid();
  const note = kind==='command' ? text.trim() : text.normalize().trim().replace(/\s+/gu,' ');
  if (!note || Buffer.byteLength(note) > maxBytes || sensitive.some(pattern => pattern.test(note))) invalid();
  return note;
}

function fields(value, names) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== names.length || !names.every(name => Object.hasOwn(value,name))) invalid();
}

function operation(op) {
  const action = op.action;
  if (action === 'clear') {
    fields(op,['action']);
    return {action};
  }
  if (action === 'forget') {
    fields(op,['action','id']);
    const {id} = op;
    if (!validId(id)) invalid();
    return {action,id};
  }
  fields(op,['action','kind','text']);
  const {kind,text} = op;
  if (action !== 'add' || !kinds.has(kind)) invalid();
  return {action,kind,text:normalizeNote(text,kind)};
}

function apply(notes, {action,id,kind,text}) {
  if (action === 'clear') return notes.length ? [] : notes;
  if (action === 'forget') {
    if (!notes.some(note => note.id === id)) invalid();
    return notes.filter(note => note.id !== id);
  }
  if (notes.some(note => note.kind === kind && note.text === text)) return notes;
  if (notes.length >= maxNotes) invalid();
  do { id = randomBytes(6).toString('hex'); } while (notes.some(note => note.id === id));
  return [...notes,{id,kind,text,at:new Date().toISOString()}];
}

const windows = process.platform === 'win32';
const digest = value => createHash('sha256').update(value).digest('hex');
const stat = path => lstatSync(path,{bigint:true,throwIfNoEntry:false});
const handle = fd => fstatSync(fd,{bigint:true});
const identity = s => [s.dev,s.ino,s.birthtimeNs].join('-');
const stamp = s => s && [identity(s),s.size,s.mtimeNs,s.ctimeNs,s.nlink].join('-');

function syncDirectory(path) {
  if (windows) return;
  const fd = openSync(path,constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function absolute(path) {
  if (!isAbsolute(path) || !path.isWellFormed() || controls.test(path) ||
      path.split(windows ? /[\\/]/ : '/').includes('..') ||
      (windows && (!/^[a-z]:[\\/]/i.test(path) || /[:*?"<>|]|[. ](?:[\\/]|$)/.test(path.slice(2))))) invalid();
  const name = resolve(path);
  if (dirname(name) === name) invalid();
  return name;
}

function directory(path, create = false) {
  if (create && !stat(path)) {
    try { mkdirSync(path,{mode:0o700}); syncDirectory(dirname(path)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = stat(path);
  if (info && (!info.isDirectory() || realpathSync.native(path) !== path)) invalid();
  return info;
}

function contains(parent, path) {
  const rel = relative(parent,path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep);
}

function storage({home,root}, create = false) {
  root = absolute(root);
  home = absolute(home);
  const workspace = directory(root);
  const dir = join(home,'pro','memory');
  if (!workspace || contains(root,dir) || contains(dir,root) || !directory(dirname(home))) invalid();
  const key = digest(JSON.stringify([root,identity(workspace)]));
  const chain = [];
  let folder;
  for (const path of [home,join(home,'pro'),dir]) {
    if (windows && create && path === dir && !stat(dir)) return {home,root,dir,key,initialize:true};
    const info = directory(path,create);
    if (!info) return;
    if (!windows && (info.uid !== BigInt(process.getuid()) ||
        (info.mode & (path === dir ? 0o077n : 0o022n)))) invalid();
    chain.push(identity(info));
    if (path === dir) folder = info;
  }
  const scope = digest(JSON.stringify([key,...chain]));
  return {home,root,dir,key,scope,folder,path:join(dir,key+'.json'),lock:join(dir,key+'.lock')};
}

function checkScope(store) {
  const current = storage(store);
  if (current?.scope !== store.scope) invalid();
  return current;
}

// Windows mode bits alone do not protect the staging file. Remove inherited
// grants while it is empty and verify the only grant before reading a record.
const run = promisify(execFile);
let user;
async function windowsAccess(path, {create = false, folder = false} = {}) {
  const system = join(process.env.SystemRoot,'System32');
  const options = {windowsHide:true,timeout:5000};
  if (!user) {
    const {stdout} = await run(join(system,'whoami.exe'),['/user','/fo','csv','/nh'],options);
    const match = stdout.trim().match(/^"([^"]+)","(S-1-[0-9-]+)"$/);
    if (!match) invalid();
    user = {name:match[1],sid:match[2]};
  }
  const tool = join(system,'icacls.exe');
  const rights = folder ? '(OI)(CI)' : '';
  if (create) {
    // A freshly created directory may already have explicit grants. Only
    // reset the unpublished, still-empty directory we just created.
    if (folder) await run(tool,[path,'/reset','/Q'],options);
    await run(tool,[path,'/inheritance:r','/grant:r','*'+user.sid+':'+rights+'F','/Q'],options);
  }
  const {stdout} = await run(tool,[path,'/L'],options);
  const acl = stdout.split(/\r?\n\r?\n/)[0].trimEnd();
  if (acl.toLowerCase() !== (path+' '+user.name+':'+rights+'(F)').toLowerCase()) invalid();
}

// Publish an empty, owner-only directory. A pre-existing directory is
// checked, never re-permissioned. The release launcher uses this too.
export async function privateDirectory(path,create=false) {
  const dir = absolute(path);
  if (!directory(dirname(dir))) invalid();
  if (windows && create && !stat(dir)) {
    const temp = mkdtempSync(dir+'-');
    const source = identity(directory(temp));
    let published = false;
    try {
      await windowsAccess(temp,{create:true,folder:true});
      if (identity(directory(temp)) !== source) invalid();
      try { renameSync(temp,dir); published = true; }
      catch (error) { if (!directory(dir)) throw error; }
    } finally {
      if (!published && identity(directory(temp)) === source) rmdirSync(temp);
    }
  }
  const info = directory(dir,!windows && create);
  if (!info || (!windows && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n)))) invalid();
  if (windows) await windowsAccess(dir,{folder:true});
  if (identity(directory(dir)) !== identity(info)) invalid();
  return dir;
}

async function prepare(options) {
  const store = storage(options,true);
  if (!windows) return store;
  await privateDirectory(store.dir,store.initialize);
  const ready = storage(store);
  if (!ready || ready.key !== store.key) invalid();
  return ready;
}

function file(path) {
  const info = stat(path);
  if (info && (!info.isFile() || info.nlink !== 1n || realpathSync.native(path) !== path ||
      (!windows && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n))))) invalid();
  return info;
}

// Bind the checksum to the directory chain and the published file identity.
// Re-encoding also rejects duplicate keys, malformed UTF-8 and unexpected fields.
function encode(store, info, notes) {
  const record = {version:1,scope:store.scope,source:identity(info),notes};
  return Buffer.from(JSON.stringify({...record,checksum:digest(JSON.stringify(record))}));
}

function decode(store, info, data) {
  const {notes} = JSON.parse(data);
  if (!Array.isArray(notes) || notes.length > maxNotes || !encode(store,info,notes).equals(data)) invalid();
  const ids = new Set(), seen = new Set();
  for (const note of notes) {
    fields(note,['id','kind','text','at']);
    const {id,kind,text,at} = note;
    if (!validId(id) || ids.has(id) || !kinds.has(kind) || normalizeNote(text,kind) !== text ||
        seen.has(kind+':'+text) || typeof at !== 'string' || new Date(at).toISOString() !== at) invalid();
    ids.add(id);
    seen.add(kind+':'+text);
  }
  return notes;
}

async function load(store) {
  const {path} = store;
  const info = file(path);
  if (!info) return {notes:[]};
  if (info.size > 40n * 1024n) invalid();
  const version = stamp(info);
  if (windows) await windowsAccess(path);
  checkScope(store);
  const fd = openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const data = Buffer.alloc(Number(info.size));
    if (stamp(handle(fd)) !== version || readSync(fd,data,0,data.length,0) !== data.length ||
        stamp(handle(fd)) !== version || stamp(file(path)) !== version) invalid();
    return {version,notes:decode(store,info,data)};
  } finally { closeSync(fd); }
}

// Automatic recall can skip a repeated miss, never a permission check for
// a file lookup. Keep just one absence, bounded even on coarse filesystems.
let lastMiss;
const emptySnapshot = () => ({notes:[],current:()=>false});

// The exclusive staging file is also the writer lock. Rename publishes and
// releases it in one step. Never steal an abandoned or slow writer's lock.
async function acquire(store) {
  for (let attempt = 0; attempt < 200; attempt++) {
    checkScope(store);
    try { return openSync(store.lock,'wx',0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const info = stat(store.lock);
      if (info && (!info.isFile() || info.nlink !== 1n)) invalid();
      await delay(20 + Math.random()*40);
    }
  }
  invalid();
}

async function update(store, op) {
  const fd = await acquire(store);
  const owned = () => {
    checkScope(store);
    const info = file(store.lock);
    return info && identity(info) === identity(handle(fd));
  };
  let published = false;
  try {
    const {notes,version} = await load(store);
    const next = apply(notes,op);
    if (!owned() || stamp(file(store.path)) !== version) invalid();
    if (next === notes) return notes;
    if (windows) await windowsAccess(store.lock,{create:true});
    if (!owned() || handle(fd).size !== 0n) invalid();
    writeFileSync(fd,encode(store,handle(fd),next));
    fsyncSync(fd);
    if (!owned() || stamp(file(store.path)) !== version) invalid();
    renameSync(store.lock,store.path);
    if (lastMiss?.scope === store.scope) lastMiss = undefined;
    published = true;
    syncDirectory(store.dir);
    return next;
  } finally {
    try { if (!published && owned()) unlinkSync(store.lock); }
    finally { closeSync(fd); }
  }
}

// Do not expose paths, invalid JSON fragments, note text or subprocess output.
export async function readMemorySnapshot(options,authorize) {
  try {
    const store = storage(options);
    if (!store) return emptySnapshot();
    // Check the entire canonical chain on every step. Until the directory
    // ACL passes, do not even probe the workspace-specific filename.
    const revision = windows && authorize ? stamp(store.folder) : undefined;
    if (revision && lastMiss?.scope === store.scope && lastMiss.revision === revision &&
        performance.now() < lastMiss.until) return emptySnapshot();
    if (windows) await windowsAccess(store.dir,{folder:true});
    const current = checkScope(store);
    if (!file(store.path)) {
      if (revision && revision === stamp(current.folder))
        lastMiss = {scope:store.scope,revision,until:performance.now()+5000};
      return emptySnapshot();
    }
    const allowed=authorize ? await authorize(store.path) : undefined;
    if (authorize && !allowed) invalid();
    const {notes,version}=await load(store);
    // Publication uses rename. A concurrent edit/forget replaces the file
    // identity even when the record happens to have the same size.
    return {notes,current(){
      try {
        checkScope(store);
        return !!version && stamp(file(store.path))===version && (!allowed || allowed());
      } catch { return false; }
    }};
  } catch { invalid(); }
}

export async function readMemory(options) {
  return (await readMemorySnapshot(options)).notes;
}

export async function updateMemory(options, op) {
  try {
    const request = operation(op);
    return await update(await prepare(options),request);
  } catch { invalid(); }
}
