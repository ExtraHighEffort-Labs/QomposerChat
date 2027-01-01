import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { releaseStore } from './releases.js';

// Only the tagged baseline predates version stamping. Give that exact build
// a display label without rewriting its receipt or guessing for older builds.
function displayVersion(record) {
  return record?.appVersion ?? (record?.build==='f96c848d4f2d4e1f' ? '0.1.0' : undefined);
}

// Same port, host and profile on every generation. Only the local operator
// supplies CLI arguments. Keep the browser-facing protocol choice-only.
export function managedPort(args) {
  const ports=args.filter(value=>value==='--port');
  const port=Number(args[args.indexOf('--port')+1]);
  if (ports.length!==1 || !Number.isInteger(port) || port<1 || port>65535 ||
      args.filter(value=>value==='--host').length!==1 || args[args.indexOf('--host')+1]!=='127.0.0.1' ||
      !args.includes('--no-open') || args.some(value=>/^--(?:host=|port=|tls-|open)/.test(value)))
    throw Error('Managed web requires --host 127.0.0.1 --port <fixed port> --no-open');
  return port;
}

// A local OS lock vanishes with the launcher. No protocol or work is
// accepted over the lock handle.
async function exclusive(root) {
  const name='orbit-release-'+createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,32);
  const address=process.platform==='win32'?'\\\\.\\pipe\\'+name:
    process.platform==='linux'?'\0'+name:join(root,'launcher.sock');
  const lock=createServer(socket=>socket.destroy());
  lock.listen(address);
  await once(lock,'listening');
  return lock;
}

async function health(port) {
  const response=await fetch('http://127.0.0.1:'+port+'/orbit/remote',{
    redirect:'error',signal:AbortSignal.timeout(3000),headers:{Connection:'close'},
  });
  if (response.status!==401 || (await response.text())!=='unauthorized') throw Error('Unhealthy QomposerChat server');
}

function startChild(dir,record,args,port,receive,exited) {
  const child=spawn(process.execPath,[join(dir,'lib','bin.js'),'web',...args],{
    windowsHide:true,stdio:['ignore','inherit','inherit','ipc'],
    env:{...process.env,ORBIT_MANAGED_BUILD:record.build},
  });
  const ready=Promise.withResolvers(),closed=Promise.withResolvers();
  let quitting;
  const send = data=>{
    if (child.connected) child.send({orbit:1,build:record.build,...data},()=>{});
  };
  const handle={
    ready:ready.promise,closed:closed.promise,send,
    async stop() {
      if (quitting) return false;
      quitting=Promise.withResolvers();
      send({type:'stop'});
      const outcome=await Promise.race([quitting.promise,delay(15000,false,{ref:false})]);
      if (!outcome) quitting=undefined;
      return outcome;
    },
    terminate() { if (child.exitCode===null && child.signalCode===null) child.kill(); },
  };
  const timeout=setTimeout(()=>ready.reject(Error('QomposerChat startup timed out')),45000);
  child.on('message',message=>{
    if (message?.orbit!==1 || message.build!==record.build) return;
    if (message.type==='ready' && message.port===port) {
      health(port).then(()=>ready.resolve(),ready.reject);
    } else if (message.type==='refused') quitting?.resolve(false);
    else if (message.type==='stopping' && quitting) quitting.accepted=true;
    else if (message.type==='status' || message.type==='switch') receive(handle,message);
  });
  child.once('error',()=>ready.reject(Error('Could not launch the QomposerChat server')));
  child.once('close',code=>{
    ready.reject(Error('QomposerChat stopped before confirming startup'));
    quitting?.resolve(!!quitting.accepted && code===0);
    closed.resolve(code);
    exited(handle,code);
  });
  void ready.promise.then(()=>clearTimeout(timeout),()=>clearTimeout(timeout));
  return handle;
}

export async function serveManaged(root,args) {
  const port=managedPort(args);
  const store=await releaseStore(root);
  const lock=await exclusive(store.root);
  const done=Promise.withResolvers();
  let active,server,updating=false,reason=null,invalidTag,ending=false,starting=true;
  function state() {
    const current={managed:true,updating,appVersion:displayVersion(active.current),
      rollback:active.previous?.build??null,rollbackVersion:displayVersion(active.previous)};
    let stage;
    try { stage=store.staged(); } catch { return {...current,available:null,reason:'invalid_stage'}; }
    if (reason==='invalid_stage' && stage?.tag!==invalidTag) reason=null;
    const offer=stage && stage.tag!==active.tag && stage.build.build!==active.current.build ? stage.build : null;
    return {...current,reason,available:offer?.build??null,availableVersion:displayVersion(offer)};
  }
  function select(action) {
    if (!action || action.build!==active.current.build) return;
    if (action.action==='rollback' && active.previous && action.target===active.previous.build)
      return {current:active.previous,previous:active.current,tag:active.tag};
    if (action.action!=='update') return;
    const staged=store.staged();
    if (staged && staged.tag!==active.tag && action.target===staged.build.build && action.target!==action.build)
      return {current:staged.build,previous:active.current,tag:staged.tag};
  }
  function receive(from,message) {
    if (from!==server || ending || typeof message.id!=='string') return;
    const reply = value=>from.send({type:'reply',id:message.id,value});
    if (message.type==='status') return reply(state());
    if (updating) return reply(false);
    let target;
    try { target=select(message.action); } catch { reason='invalid_stage'; }
    if (!target) return reply(false);
    updating=true;
    reason=null;
    reply(true);
    void switchBuild(target,message.action).catch(()=>{
      reason='failed';
      if (!server) done.resolve(1);
    }).finally(()=>{updating=false; if (!server && !ending) done.resolve(1);});
  }
  async function boot(record,verified) {
    const dir=verified??await store.verify(record);
    if (ending) throw Error('Launcher stopped');
    const child=startChild(dir,record,args,port,receive,(who,code)=>{
      if (who!==server) return;
      server=undefined;
      if ((!updating && !starting) || ending) done.resolve(code??1);
    });
    server=child;
    try {
      await child.ready;
      if (child!==server) throw Error('QomposerChat exited during startup');
    } catch (error) {
      child.terminate();
      await child.closed;
      throw error;
    }
  }
  async function switchBuild(target,action) {
    // Keep serving the old version throughout the potentially slow disk scan.
    let dir;
    try {
      dir=await store.verify(target.current);
      const offered=select(action);
      if (!offered || offered.tag!==target.tag || offered.current.digest!==target.current.digest)
        throw Error('Stale release');
    } catch { invalidTag=target.tag; reason='invalid_stage'; return; }
    if (ending || !server) return;
    const old=server;
    if (!await old.stop()) {
      reason='failed';
      if (!server && !ending) await boot(active.current);
      return;
    }
    try {
      await boot(target.current,dir);
      store.save(target);
      active=target;
    } catch {
      if (ending) return;
      if (server && !await server.stop()) throw Error('Cannot safely switch back');
      reason='rollback';
      await boot(active.current);
    }
  }
  function shutdown() {
    ending=true;
    if (server) server.send({type:'exit'});
    else done.resolve(0);
  }
  process.once('SIGTERM',shutdown);
  process.once('SIGINT',shutdown);
  try {
    active=store.selection();
    try { await boot(active.current); }
    catch (error) {
      if (ending || !active.previous) throw error;
      reason='rollback';
      active={current:active.previous,previous:null,tag:active.tag};
      await boot(active.current);
    }
    store.save(active);
    starting=false;
    return await done.promise;
  } finally {
    process.off('SIGTERM',shutdown);
    process.off('SIGINT',shutdown);
    if (server) { const child=server; child.terminate(); await child.closed; }
    lock.close();
  }
}
