import { randomBytes } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { observeEvidence } from './agent-review.js';
import { listCheckpoints, reviewCatalog, reviewHistoryMark } from './checkpoints.js';
import { configured } from './features.js';
import { readProjectChecks } from './project-checks.js';
import { advanceTask } from './task-state.js';
import { countChanges, inside, locateRepository, readBranch } from './thread-details-git.js';
import { threadDetailsRoute } from './thread-details-route.js';

const deadline=6000, fresh=3000, maxPeers=64;
const fail=code=>{throw Object.assign(Error(code),{code});};
const empty={branch:null,changed:null,checkpoints:null,tests:null,worktree:null,review:false,testsState:null};
const events=['tool/call','tool/result','turn/start','turn/end'];

function identity(root) {
  if (typeof root!=='string' || !isAbsolute(root) || resolve(root)!==root || /^[\\/]{2}/.test(root) ||
      realpathSync.native(root)!==root) return;
  const stat=lstatSync(root,{bigint:true});
  if (stat.isDirectory()) return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}

// The host owns the path and the policy. The client only names a session.
function local(ctx,agent) {
  try {
    const {session}=agent;
    if (agent.lifetimeSignal?.aborted || ctx.workingDirectory.host(session)) return;
    const root=ctx.workingDirectory.get(session), id=identity(root);
    const policy=ctx.sandboxPolicy.resolve({session});
    if (!id || policy.workspaceRoot!==root ||
        !['read-only','workspace-write','danger-full-access'].includes(policy.mode)) return;
    const preset=ctx.get('permissionPresets')?.current(session);
    return {agent,session,root,preset,key:JSON.stringify([root,id,policy.mode,preset])};
  } catch { return; }
}

// Ask the session's own read policy, by both spellings. No tool body runs.
// Auto approval is refused up front because it would bill a model request.
function permission(ctx,{agent,root,preset},signal) {
  const probes=[], known=new Map();
  const guard=exec=>ctx.tools.get('read',agent)===exec.definition && ctx.tools.checkGuards(exec)===undefined;
  async function probe(file_path) {
    const definition=ctx.tools.get('read',agent);
    if (!definition || preset==='auto') return false;
    const callId='orbit-details-'+randomBytes(16).toString('hex');
    const exec=Object.freeze({agent,name:'read',definition,callId,rootCallId:callId,token:Symbol(),signal,
      arguments:Object.freeze({file_path})});
    const gate=await ctx.waterfall(scopeTarget(ctx.tools,agent),'tools/pre-execute',exec,async()=>({kind:'allow'}));
    if (gate?.kind!=='allow' || signal.aborted || !guard(exec)) return false;
    probes.push(exec);
    return true;
  }
  return {
    allow(path) {
      if (!known.has(path)) known.set(path,(async()=>{
        const name=inside(root,path);
        return (!name || await probe(name)) && await probe(path);
      })());
      return known.get(path);
    },
    current() {
      try { return probes.every(guard); } catch { return false; }
    },
  };
}

async function repository(ctx,t,signal) {
  const result={branch:null,changed:null,worktree:null};
  const access=permission(ctx,t,signal);
  try {
    if (await access.allow(join(t.root,'.git'))) {
      const repo=await locateRepository(t.root,signal);
      if (repo && await access.allow(repo.head)) {
        result.worktree=repo.dir!==repo.common;
        result.branch=await readBranch(repo,signal);
        result.changed=await countChanges(repo,signal,file=>access.allow(join(t.root,file)));
      }
    }
  } catch { /* Keep what was confirmed. The rest stays unknown. */ }
  return {result,current:access.current};
}

// These are retained for the project folder, up to the store's own limit.
function retained(t,home,features,prior) {
  if (!features.DSH_PRO_CHECKPOINTS) return;
  try {
    const scope={home,root:t.root};
    let mark;
    try { mark=reviewHistoryMark(scope); } catch { /* No store yet, or an unsafe one. */ }
    if (mark && prior?.mark===mark) return prior;
    const rows=listCheckpoints(scope);
    if (!mark && rows.length) return;
    return {mark,checkpoints:rows.filter(row=>!row.status).length,
      review:!!features.DSH_PRO_REVIEW && !!mark && reviewCatalog(scope,[t.agent.id]).length>0};
  } catch { return; }
}

async function preset(t,home,features) {
  if (!features.DSH_PRO_VERIFY || !features.DSH_PRO_TEST_SETUP) return;
  try {
    const value=await readProjectChecks({home,root:t.root});
    if (!value.locked && value.preset!=='off') return value.presets.find(item=>item.id===value.preset)?.label;
  } catch { return; }
}

// Recorded outcomes only. Never send a command, its output or a file name.
async function lastCheck(session) {
  const seq=session.seq;
  const log=await session.readEvents(Math.max(session.inheritedEventCount??0,seq-512),seq);
  let evidence, state;
  for (const event of log) {
    if (!events.includes(event.type)) continue;
    evidence=observeEvidence(evidence,event);
    state=advanceTask(state,event);
  }
  return {seq,evidence,pending:!!state?.calls?.some(call=>call.test)};
}

export function checkStatus({evidence,pending}={},busy,label) {
  if (pending && busy) return {tests:'Running',testsState:'running'};
  if (!evidence?.checks) return {tests:label ? label+' configured' : null,testsState:null};
  const {status,passed,failed,stale}=evidence;
  const total=status==='failed' ? failed : status==='passed' ? passed : undefined;
  const text=total ? total+' '+status : {failed:'Failed',blocked:'Blocked',timeout:'Timed out',skipped:'Skipped'}[status];
  if (!text) return {tests:'Result not confirmed',testsState:'unknown'};
  if (stale) return {tests:text+' before later edits',testsState:'unknown'};
  return {tests:text,testsState:['passed','failed'].includes(status) ? status : 'unknown'};
}

function until(promise,signal) {
  if (signal.aborted) fail('unavailable');
  return new Promise((done,reject)=>{
    const abort=()=>reject(Object.assign(Error('unavailable'),{code:'unavailable'}));
    signal.addEventListener('abort',abort,{once:true});
    promise.then(done,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

function connect(ctx,home,groups) {
  const features=configured();
  const lifetime=new AbortController(), cache=new WeakMap();
  const enabled=()=>!lifetime.signal.aborted && !ctx.get('orbitRemote')?.draining();
  ctx.effect(()=>()=>lifetime.abort());

  // Polling shares one scan per chat. Slow projects are scanned less often.
  function facts(t) {
    const prior=cache.get(t.agent);
    if (prior?.key===t.key && (!prior.until || performance.now()<prior.until)) return prior.work;
    const entry={key:t.key,kept:prior?.key===t.key ? prior.kept : undefined};
    const start=performance.now();
    const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(deadline),
      ...(t.agent.lifetimeSignal ? [t.agent.lifetimeSignal] : [])]);
    entry.work=(async()=>{
      const none={result:{},current:()=>true};
      const [repo,label]=await Promise.all([until(repository(ctx,t,signal),signal).catch(()=>none),preset(t,home,features)]);
      entry.kept=retained(t,home,features,entry.kept);
      const now=performance.now();
      entry.until=now+Math.min(60000,Math.max(fresh,5*(now-start)));
      return {repo,label,kept:entry.kept};
    })();
    cache.set(t.agent,entry);
    return entry.work;
  }

  const checks=new WeakMap();
  async function recorded(session) {
    const prior=checks.get(session);
    if (prior?.seq===session.seq) return prior;
    try {
      const next=await lastCheck(session);
      checks.set(session,next);
      return next;
    } catch { return; }
  }

  async function peers(workspaceId,sessionId) {
    try {
      const list=await groups?.peers?.(workspaceId);
      if (!Array.isArray(list)) return [];
      return list.filter(p=>typeof p?.sessionId==='string' && p.sessionId && p.sessionId!==sessionId &&
        typeof p.handle==='string' && /^[^\s@\p{Cc}\p{Cf}]{1,64}$/u.test(p.handle))
        .slice(0,maxPeers).map(({sessionId,handle})=>({sessionId,handle}));
    } catch { return []; }
  }

  async function handle({sessionId,workspaceId},admitted,signal) {
    // An unknown chat and another project's chat look the same to a caller.
    const owner=()=>{
      const id=ctx.workspaceRegistry.resolveBySession(sessionId)?.id;
      return id!==undefined && (workspaceId===null || id===workspaceId) ? id : undefined;
    };
    const workspace=owner();
    if (!enabled() || workspace===undefined) fail('unavailable');
    const stop=AbortSignal.any([signal,lifetime.signal]);
    const agent=ctx.agents.get(sessionId);
    const t=agent && local(ctx,agent);
    const people=until(peers(workspace,sessionId),AbortSignal.any([stop,AbortSignal.timeout(deadline)]))
      .catch(()=>[]);
    let details=empty;
    if (t) {
      const [{repo,label,kept},check]=await until(Promise.all([facts(t),recorded(t.session)]),stop);
      if (ctx.agents.get(sessionId)!==agent || local(ctx,agent)?.key!==t.key) fail('unavailable');
      details={...empty,...(repo.current() ? repo.result : {}),
        checkpoints:kept?.checkpoints??null,review:kept?.review??false,
        ...checkStatus(check,agent.status!=='idle',label)};
    }
    const result={...details,peers:await people};
    if (!enabled() || !admitted()) fail('forbidden');
    if (owner()!==workspace) fail('unavailable');
    return result;
  }

  ctx.on('webserver/index-inject',(table,peer)=>{
    if (peer?.principal?.kind!=='owner' || peer.signal?.aborted) return;
    const mount=ctx.get('webApp')?.getAdvertisedUrl();
    const path=mount?new URL(mount).pathname:'/';
    table.push({kind:'html',placement:'head',html:'<meta name="orbit-details" content="on" data-root="'+
      path.replaceAll('&','&amp;').replaceAll('"','&quot;')+'">'});
  });
  ctx.effect(()=>ctx.webServer.register(threadDetailsRoute(handle)));
}

export function installThreadDetails(ctx,home,groups) {
  if (typeof home!=='string' || !isAbsolute(home)) throw Error('Thread details need an absolute home');
  ctx.inject(['webServer','workspaceRegistry','sandboxPolicy'],web=>connect(web,home,groups));
}
