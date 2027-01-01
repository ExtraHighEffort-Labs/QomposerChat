// Owner-only, checksummed records under DSH_HOME/pro/groups. This follows
// project-memory.js: canonical directories, a verified ACL, an exclusive
// staging file that is also the writer lock, then one atomic rename.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { privateDirectory } from './project-memory.js';

export const maxRecord=1<<20;
const windows=process.platform==='win32';
const controls=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stat=path=>lstatSync(path,{bigint:true,throwIfNoEntry:false});
const handle=fd=>fstatSync(fd,{bigint:true});
const identity=info=>[info.dev,info.ino,info.birthtimeNs].join('-');
const stamp=info=>info && [identity(info),info.size,info.mtimeNs,info.ctimeNs,info.nlink].join('-');

// Never expose paths, record fragments or subprocess output in an error.
export function fail(code='unavailable') { throw Object.assign(Error(code),{code,group:true}); }

function absolute(path) {
  if (typeof path!=='string' || !isAbsolute(path) || !path.isWellFormed() || controls.test(path) ||
      path.split(windows ? /[\\/]/ : '/').includes('..') ||
      (windows && (!/^[a-z]:[\\/]/i.test(path) || /[:*?"<>|]|[. ](?:[\\/]|$)/.test(path.slice(2))))) fail();
  const name=resolve(path);
  if (dirname(name)===name) fail();
  return name;
}

function directory(path) {
  const info=stat(path);
  if (info && (!info.isDirectory() || realpathSync.native(path)!==path)) fail();
  return info;
}

function file(path) {
  const info=stat(path);
  if (info && (!info.isFile() || info.nlink!==1n || realpathSync.native(path)!==path ||
      (!windows && (info.uid!==BigInt(process.getuid()) || (info.mode & 0o077n))))) fail();
  return info;
}

function contains(parent,path) {
  const rel=relative(parent,path);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
}

// privateDirectory gives only this user an inheritable grant. Require exactly
// that inherited grant on the empty staging file and on each new publication.
const run=promisify(execFile);
let account;
async function privateFile(path) {
  if (!windows) return;
  const system=join(process.env.SystemRoot,'System32');
  const options={windowsHide:true,timeout:5000};
  account??=(await run(join(system,'whoami.exe'),[],options)).stdout.trim();
  const {stdout}=await run(join(system,'icacls.exe'),[path,'/L'],options);
  const acl=stdout.split(/\r?\n\r?\n/)[0].trimEnd();
  if (!account || acl.toLowerCase()!==(path+' '+account+':(I)(F)').toLowerCase()) fail();
}

// One queue per record in this process. Other processes meet at the lock.
const queues=new Map();
function serialize(path,work) {
  const result=(queues.get(path)??Promise.resolve()).then(work);
  const tail=result.catch(()=>{}).then(()=>{ if (queues.get(path)===tail) queues.delete(path); });
  queues.set(path,tail);
  return result;
}

// canonical(value) must return a fresh, validated value with a fixed field
// order. rootOf, when given, maps a workspace ID to its folder.
export function groupFiles(home,{canonical,empty,rootOf}) {
  home=absolute(home);
  const dir=join(home,'pro','groups');
  const cache=new Map();
  let checkedFolder;

  function locate(id,create=false) {
    if (!directory(dirname(home))) fail();
    if (rootOf) {
      const root=realpathSync.native(absolute(rootOf(id)));
      if (contains(root,dir) || contains(dir,root)) fail();
    }
    const key=digest(['group',id]);
    const store={id,key,path:join(dir,key+'.json'),lock:join(dir,key+'.lock')};
    const chain=[];
    for (const path of [home,join(home,'pro'),dir]) {
      if (create && path!==dir && !stat(path)) {
        try { mkdirSync(path,{mode:0o700}); }
        catch (error) { if (error.code!=='EEXIST') throw error; }
      }
      const info=directory(path);
      if (!info) return store;
      if (!windows && (info.uid!==BigInt(process.getuid()) ||
          (info.mode & (path===dir ? 0o077n : 0o022n)))) fail();
      chain.push(identity(info));
      if (path===dir) store.folder=stamp(info);
    }
    return {...store,scope:digest([key,...chain])};
  }

  function current(store) {
    if (locate(store.id).scope!==store.scope) fail();
  }

  async function prepare(id,create=false) {
    const store=locate(id,create);
    if (!create && !store.scope) return store;
    // An ACL edit changes ctime, so an unchanged folder needs no new check.
    if (store.scope && store.folder===checkedFolder) return store;
    await privateDirectory(dir,create);
    const ready=locate(id);
    if (!ready.scope || (store.scope && ready.scope!==store.scope)) fail();
    if (ready.folder===store.folder) checkedFolder=ready.folder;
    return ready;
  }

  // Bind the checksum to the directory chain and the published file. Encoding
  // again on load also rejects duplicate keys, bad UTF-8 and extra fields.
  function encode(store,info,value) {
    const record={version:1,scope:store.scope,source:identity(info),...value};
    return Buffer.from(JSON.stringify({...record,checksum:digest(record)}));
  }

  function remember(store,version,value) {
    cache.delete(store.key);
    cache.set(store.key,{scope:store.scope,version,value});
    if (cache.size>8) cache.delete(cache.keys().next().value);
  }

  async function load(store) {
    for (let attempt=0;attempt<10;attempt++) {
      const info=store.scope && file(store.path);
      if (!info) return {value:empty()};
      if (!info.size || info.size>BigInt(maxRecord)) fail();
      const version=stamp(info);
      const known=cache.get(store.key);
      if (known?.version===version && known.scope===store.scope) return known;
      try { await privateFile(store.path); }
      catch (error) {
        if (stamp(stat(store.path))!==version) continue;
        throw error;
      }
      current(store);
      // A publication during the check replaced the file. Read the new one.
      if (stamp(file(store.path))!==version) continue;
      const fd=openSync(store.path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
      try {
        const bytes=Buffer.alloc(Number(info.size));
        if (stamp(handle(fd))!==version) continue;
        if (readSync(fd,bytes,0,bytes.length,0)!==bytes.length || stamp(handle(fd))!==version) fail();
        const value=canonical(JSON.parse(bytes));
        if (!encode(store,info,value).equals(bytes)) fail();
        remember(store,version,value);
        return {version,value};
      } finally { closeSync(fd); }
    }
    fail();
  }

  // Never steal a lock. A slow writer may still own it.
  async function acquire(store) {
    for (let attempt=0;attempt<200;attempt++) {
      current(store);
      try { return openSync(store.lock,'wx',0o600); }
      catch (error) {
        // Windows reports EPERM while a released lock is still closing.
        if (error.code!=='EEXIST' && !(windows && error.code==='EPERM')) throw error;
        const info=stat(store.lock);
        if (info && (!info.isFile() || info.nlink!==1n)) fail();
        await delay(15+Math.random()*30);
      }
    }
    fail('busy');
  }

  async function publish(store,change) {
    const fd=await acquire(store);
    let done=false;
    const owned=()=>{
      current(store);
      const info=file(store.lock);
      return !!info && identity(info)===identity(handle(fd));
    };
    try {
      const {value,version}=await load(store);
      const next=change(value);
      if (next===value) return value;
      await privateFile(store.lock);
      if (!owned() || handle(fd).size!==0n) fail();
      const saved=canonical(next);
      const bytes=encode(store,handle(fd),saved);
      if (bytes.length>maxRecord) fail('limit');
      writeFileSync(fd,bytes);
      fsyncSync(fd);
      for (let attempt=0;!done;attempt++) {
        if (!owned() || stamp(file(store.path))!==version) fail();
        try { renameSync(store.lock,store.path); done=true; }
        catch (error) {
          // Another process can briefly hold the old file open on Windows.
          if (!windows || attempt===9 || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
          await delay(20);
        }
      }
      if (!windows) {
        const parent=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
        try { fsyncSync(parent); } finally { closeSync(parent); }
      }
      const info=file(store.path);
      if (info && identity(info)===identity(handle(fd))) remember(store,stamp(info),saved);
      return saved;
    } finally {
      try { if (!done && owned()) unlinkSync(store.lock); }
      finally { closeSync(fd); }
    }
  }

  async function guarded(work) {
    try { return await work(); }
    catch (error) { fail(error?.group ? error.code : 'unavailable'); }
  }

  return {
    read:id=>guarded(async()=>(await load(await prepare(id))).value),
    // change(value) returns the same object when there is nothing to save.
    update:(id,change)=>guarded(()=>serialize(join(dir,digest(['group',id])),async()=>{
      // Invalid requests and no-ops never create storage or take the lock.
      const {value}=await load(await prepare(id));
      if (change(value)===value) return value;
      return publish(await prepare(id,true),change);
    })),
  };
}
