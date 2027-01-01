import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, openSync, readSync, renameSync,
  unlinkSync, writeFileSync } from 'node:fs';
import { demoStorage } from './project-checks.js';
import { defaults, demoSettings, fail, hash } from './demo-target.js';

// One bounded, atomic record per workspace. Settings and the evidence they
// authorized move together, so a stale writer cannot revive a disabled target.
const maxStore=12<<20;
const identity=fd=>fstatSync(fd,{bigint:true});
const nonce=()=>randomBytes(16).toString('hex');
function encode(store,info,value) {
  const payload={version:1,scope:store.scope,source:store.identity(info),...value};
  return Buffer.from(JSON.stringify({...payload,digest:hash(JSON.stringify(payload))}));
}

async function read(store) {
  const {file,stamp,path}=store;
  const info=store.scope && file(path);
  if (!info) return {configuration:hash(store.home+store.key),settings:defaults(),history:[]};
  if (!info.size || info.size>maxStore) fail();
  const version=stamp(info);
  await store.checkAccess(path);
  if (!store.current()) fail();
  const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try {
    const bytes=Buffer.alloc(Number(info.size));
    if (stamp(identity(fd))!==version || readSync(fd,bytes,0,bytes.length,0)!==bytes.length ||
        stamp(identity(fd))!==version || stamp(file(path))!==version) fail();
    const {configuration,settings,history}=JSON.parse(bytes);
    const value={configuration,settings:demoSettings(settings),history};
    if (!/^[a-f0-9]{64}$/.test(configuration) || !Array.isArray(history) || history.length>4 ||
        !encode(store,info,value).equals(bytes)) fail();
    return {...value,version};
  } finally {closeSync(fd)}
}

export async function loadDemos(scope) {
  try {
    const store=await demoStorage(scope);
    const {configuration,settings,history,version}=await read(store);
    const key=hash(JSON.stringify([scope.sessionId,scope.turn]));
    return {configuration,settings,record:history.find(item=>item.key===key),
      current:()=>store.current() && (!store.scope || store.stamp(store.file(store.path))===version)};
  } catch { fail(); }
}

export async function publishDemo(scope,expected,change,guard) {
  if (!guard()) fail('stale');
  const store=await demoStorage(scope,true);
  if (!store.scope || !store.current() || !guard()) fail('stale');
  let fd,done=false;
  try { fd=openSync(store.lock,'wx',0o600); }
  catch(e) { fail(e.code==='EEXIST'?'conflict':'unavailable'); }
  const owned=()=>store.current() && store.identity(store.file(store.lock))===store.identity(identity(fd));
  try {
    await store.checkAccess(store.lock);
    const previous=await read(store);
    if (previous.configuration!==expected || !owned()) fail('conflict');
    const value=change.settings ?
      {configuration:hash(nonce()),settings:demoSettings(change.settings),history:[]} :
      {configuration:expected,settings:previous.settings,history:[]};
    if (!change.settings) {
      if (previous.settings.mode==='off') fail('unavailable');
      const key=hash(JSON.stringify([scope.sessionId,scope.turn]));
      value.history=[{key,id:nonce(),...change.bundle},
        ...previous.history.filter(item=>item.key!==key)].slice(0,4);
    }
    const info=identity(fd);
    if (info.size!==0n) fail();
    let bytes=encode(store,info,value);
    while (bytes.length>maxStore && value.history.length>1) {
      value.history.pop();
      bytes=encode(store,info,value);
    }
    if (bytes.length>maxStore) fail('limit');
    writeFileSync(fd,bytes);
    fsyncSync(fd);
    if (!guard()) fail('stale');
    if (!owned() || store.stamp(store.file(store.path))!==previous.version) fail('conflict');
    renameSync(store.lock,store.path);
    done=true;
    return {settings:value.settings,configuration:value.configuration,record:value.history[0]};
  } finally {
    try { if (!done && owned()) unlinkSync(store.lock); }
    finally {closeSync(fd)}
  }
}
