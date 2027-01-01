import { groupCoordinator } from './group-coordinator.js';
import { openGroupStore } from './group-store.js';
import { project, projectSessions, createGroupSession, updateGroupSession, groupModels, groupAuthority, allowsPeer } from './group-sessions.js';
import { groupRoute } from './group-route.js';
import { abortGroupTurns, deliverGroupMessage, installGroupRuntime } from './group-runtime.js';
import { installSessionRemoval } from './session-removal.js';
import { installThreadDetails } from './thread-details.js';

function connect(web,store) {
  const registry=web.workspaceRegistry;
  const authority=(id,discussion)=>groupAuthority(web,id,discussion);
  const groups=groupCoordinator({
    store, valid:wid=>!!project(web,wid), owner:id=>registry.resolveBySession(id)?.id,
    inTurn:id=>web.agents.get(id)?.status==='running',
    sessions:wid=>projectSessions(web,wid), models:()=>groupModels(web),
    create:(wid,fields,guard)=>createGroupSession(web,wid,fields,guard),
    selection:id=>web.agents.get(id)?.model.current(),
    authority,
    update:(wid,id,fields,before)=>updateGroupSession(web,wid,id,fields,before),
    archive:id=>registry.archiveSession(id), draining:()=>!!web.get('orbitRemote')?.draining(),
    sync:id=>runtime.sync(id),
    mayRelay:(id,targets,discussion)=>{
      const source=authority(id,discussion);
      // Cold peers are checked after resolveAgent. Never resume them to poll.
      return source && targets.every(peer=>!web.agents.get(peer.sessionId) ||
        allowsPeer(source,authority(peer.sessionId))) ? source : null;
    },
    deliver:(id,text,root,options)=>deliverGroupMessage(web,id,text,root,options),
    abort:options=>abortGroupTurns(web,options),
  });
  groups.bridge.canReceive=(from,id,ceiling)=>{
    const wid=registry.resolveBySession(from)?.id;
    if (!wid || wid!==registry.resolveBySession(id)?.id || !projectSessions(web,wid).some(s=>s.sessionId===from)) return false;
    const source=authority(from), target=authority(id);
    if (!allowsPeer(ceiling,target) || !allowsPeer(source,target)) return false;
    return {discussion:ceiling.planning || source.planning || !ceiling.level || !source.level};
  };
  const runtime=installGroupRuntime(web,groups.bridge);
  web.provide('orbitGroups',groups);
  web.on('webserver/index-inject',(table,peer)=>{
    if (peer?.principal?.kind==='owner' && !peer.signal?.aborted)
      table.push({kind:'html',placement:'head',html:'<meta name="orbit-group" content="on">'});
  });
  web.effect(()=>web.webServer.register(groupRoute(groups.handle)));
  // Claims are extra refusals only. A write always has to pass the native
  // sandbox, approval, observation and version checks as well.
  const claims=new Map();
  web.on('session/event',(session,event)=>{
    if (event.type==='turn/end') claims.delete(session.id);
  });
  web.on('agent/disposed',({agent})=>claims.delete(agent.id));
  for (const kind of ['edit','write','delete']) {
    web.on('fs/'+kind+'-intent',async(target,exec,next)=>{
      const id=exec.agent?.id;
      if (!id || !groups.busy(undefined,id) || exec.host) return next();
      const path=web.fs.processPath(target);
      const key=process.platform==='win32'?path.toLowerCase():path;
      for (const [owner,files] of claims) if (owner!==id && files.has(key))
        throw Error('Another group agent is editing this file. Coordinate a handoff before editing.');
      if (!claims.has(id)) claims.set(id,new Set());
      claims.get(id).add(key);
      return next();
    },{prepend:true});
  }
  return groups;
}

export function installStudioHost(ctx,home,enabled) {
  // All three surfaces are web-only. SDK/ACP agents have no group hooks.
  ctx.inject?.(['webServer','workspaceRegistry'],web=>{
    const store=openGroupStore(home,{rootOf:wid=>project(web,wid)?.root});
    let service;
    const groups={
      busy:(wid,id)=>service?.busy(wid,id)??false,
      // Deletion still clears a previous registration after a flag rollback.
      forget:(wid,id)=>service ? service.forget(wid,id) : store.forget(wid,id),
      peers:wid=>service?.peers(wid)??[],
    };
    if (enabled) web.inject(['sessionController','agentPresets','sessionProjections','sessionTitle',
      'sandboxPolicy','approval','permissionPresets','sessions','agents','tools','workingDirectory','agentDefaultModel'],scope=>{
      service=connect(scope,store);
      scope.effect(()=>()=>{ service=undefined; });
    });
    installSessionRemoval(web,home,groups);
    installThreadDetails(web,home,groups);
  });
}
