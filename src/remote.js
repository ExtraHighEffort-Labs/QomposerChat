import { createHash, randomUUID } from 'node:crypto';
import { appVersion, buildId } from './intelligence/version.js';
import { remoteRoute } from './remote-route.js';
import { openDeviceHistory } from './remote-devices.js';

const standalone = Object.freeze({appVersion,managed:false,updating:false,available:null,rollback:null,reason:null});

export function busyHost(ctx) {
  try {
    if (ctx.get('orbitGroups')?.busy() || ctx.get('orbitAgents')?.busy() || ctx.get('orbitReview')?.busy()) return true;
    const jobs = ctx.get('jobs');
    const running = id => jobs?.list(id).some(job=>job.status==='running' || job.status==='stopping');
    const terminals = ctx.get('terminalController');
    const agents = ctx.agents.list();
    if (running() || agents.some(agent=>agent.status!=='idle' || agent.inbox.nextTurn.length ||
        agent.inbox.nextStep.length)) return true;
    // An interactive terminal can outlive its browser or session view.
    const ids = new Set(agents.map(agent=>agent.id));
    for (const workspace of ctx.workspaceRegistry.list())
      for (const id of workspace.sessionIds) ids.add(id);
    for (const id of ids)
      if (running(id) || terminals?.list(id).some(item=>item.state==='running')) return true;
    return false;
  } catch { return true; }
}

// Only the optional local launcher owns a process handle or knows the
// release directory. A directly booted web server can report its version.
function supervisor(ctx,busy) {
  let draining = false;
  ctx.provide('orbitRemote',{draining:()=>draining});
  if (process.env.ORBIT_MANAGED_BUILD!==buildId || typeof process.send!=='function' || !process.connected)
    return {status:()=>standalone,commit:()=>false};
  const replies = new Map();
  function send(type,payload={}) {
    if (process.connected) process.send({orbit:1,type,build:buildId,...payload},()=>{});
  }
  function request(type,action) {
    if (!process.connected || replies.size>=32) throw Error('Launcher unavailable');
    const id = randomUUID();
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>{
        replies.delete(id);
        reject(Error('Launcher timeout'));
      },4000);
      replies.set(id,value=>{ clearTimeout(timer); replies.delete(id); resolve(value); });
      send(type,{id,action});
    });
  }
  function message(data) {
    if (data?.orbit!==1 || data.build!==buildId) return;
    if (data.type==='reply') replies.get(data.id)?.(data.value);
    if (data.type==='exit') close();
    if (data.type==='stop' && !draining) {
      // The host may have become busy while checking the candidate on disk.
      // Reject the switch before the native CLI begins its bounded shutdown.
      if (busy() || process.listenerCount('SIGTERM')===0) { send('refused'); return; }
      send('stopping');
      close();
    }
  }
  function close() {
    if (draining) return;
    draining = true;
    process.emit('SIGTERM','SIGTERM');
  }
  process.on('message',message);
  process.once('disconnect',close);
  ctx.effect(()=>()=>{ process.off('message',message); process.off('disconnect',close); });
  ctx.on('webserver/request',async(req,res,next)=>{
    if (!draining) return next();
    res.writeHead(503,{'Cache-Control':'no-store','Retry-After':'2'});
    res.end();
  },{prepend:true});
  const ready = ctx.get('loader')?.await();
  void Promise.resolve(ready).then(()=>{
    if (!draining) send('ready',{port:ctx.webServer.port});
  }).catch(()=>{});
  return {status:async()=>({...await request('status'),appVersion}),commit:choice=>request('switch',choice)};
}

export function installRemote(ctx,home) {
  ctx.inject(['webServer','sessionController','deviceHub','storageDomain','workspaceRegistry'], async web=>{
    const history = await openDeviceHistory(web);
    const busy = ()=>busyHost(web);
    const manager = supervisor(web,busy);
    web.effect(()=>web.webServer.register(remoteRoute({build:buildId,busy,...manager,
      previous:peer=>history.previous(peer)})));
    // Only the authenticated owner page receives the remote controls.
    // Use the public login time for per-login tab state. Nothing here is
    // a credential or a substitute for checking the Peer on every request.
    web.on('webserver/index-inject',(table,peer)=>{
      if (peer?.principal?.kind!=='owner' || peer.signal.aborted) return;
      const time = web.deviceHub.lookup(peer)?.lastLoginAt;
      const scope = Number.isSafeInteger(time) ? createHash('sha256')
        .update(JSON.stringify(['orbit-tab',home,time])).digest('hex').slice(0,32) : '';
      const mount = web.get('webApp')?.getAdvertisedUrl();
      const root = mount ? new URL(mount).pathname : '/';
      const html = '<meta name="orbit-remote" content="on"><meta name="orbit-build" content="'+buildId+'">'+
        '<meta name="orbit-version" content="'+appVersion+'">'+
        '<meta name="orbit-root" content="'+root.replaceAll('&','&amp;').replaceAll('"','&quot;')+'">'+
        (scope?'<meta name="orbit-scope" content="'+scope+'">':'');
      table.push({kind:'html',placement:'head',html});
    });
  });
}
