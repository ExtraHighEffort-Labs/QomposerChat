import { randomBytes } from 'node:crypto';
import { realpathSync, lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { reviewCatalog, getReviewTurn, remainingReview, checkTarget } from './checkpoints.js';
import { observeEvidence, reviewablePath } from './agent-review.js';
import { readProjectChecks, saveProjectChecks } from './project-checks.js';
import { restoreEntries } from './restore.js';
import { reviewDiff } from './review-diff.js';
import { reviewRoute } from './review-route.js';
import { demoEnabled } from './features.js';
import { reviewDemo } from './demo.js';
import { fixTask, previewTickets, refuse, selectedEntries, undoPreview } from './review-actions.js';

const managed = /^session-orbit-[a-f0-9]{32}-worker$/;
const idle = a => a.status==='idle' && a.phase.kind==='idle' && !a.inbox.hasPending &&
  !a.inbox.nextTurn.length && !a.inbox.nextStep.length;

function directory(root) {
  if (!isAbsolute(root) || resolve(root)!==root || realpathSync.native(root)!==root) refuse('unavailable');
  const stat=lstatSync(root,{bigint:true});
  if (!stat.isDirectory()) refuse('unavailable');
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}

// Session ids only. Resolve paths and the execution policy again at every
// admission, including the final synchronous check in the restore journal.
function target(ctx,states,sessionId) {
  try {
    const agent=ctx.agents.get(sessionId);
    const state=states.get(agent);
    if (!state || state.controller.signal.aborted || !idle(agent)) return;
    const {session}=agent, {header}=session;
    if (header.origin || header.parentSession || header.isSeeded || session.inheritedEventCount ||
        !(ctx.fs instanceof SandboxedFileSystem) || ctx.workingDirectory.host(session) ||
        ctx.workspaceRegistry.archivedSessionIds.includes(sessionId) ||
        ctx.agentPresets.presetForSession(session)!=='standard') return;
    const workspace=ctx.workspaceRegistry.resolveBySession(sessionId)?.id;
    const policy=ctx.sandboxPolicy.resolve({session});
    const plan=agent.ctx.get('planMode')?.get(agent);
    const root=header.cwd;
    if (!workspace || ctx.workingDirectory.get(session)!==root || policy.workspaceRoot!==root ||
        policy.mode!=='workspace-write' || policy.additionalWritableRoots?.length ||
        ctx.approval.overrideOf(session)!=='ask' || plan?.active || plan?.pending ||
        !ctx.tools.get('read',agent) || !ctx.tools.get('edit',agent)) return;
    const delegation=ctx.get('orbitAgents');
    const worker=managed.test(sessionId) ? delegation?.reviewTarget(sessionId) : undefined;
    if (sessionId.startsWith('session-orbit-') && (!worker || worker.worker!==agent || worker.root!==root)) return;
    if (!worker && ctx.permissionPresets.current(session)!=='workspace-write') return;
    const model=agent.model.current();
    if (!['deepseek-account','deepseek-official'].includes(model?.provider) ||
        !['deepseek-flash','deepseek-v4-pro'].includes(model.model)) return;
    return {root,sessionId,agent,worker,delegation,state,workspace,identity:directory(root),
      selection:JSON.stringify([model.provider,model.model,model.reasoningEffort])};
  } catch { return; }
}

function quiet(ctx,root) {
  const jobs=ctx.get('jobs'),terminals=ctx.get('terminalController');
  return !ctx.agents.list().some(agent=>agent.session.header.cwd===root && (!idle(agent) ||
    jobs?.list(agent.id).some(job=>['running','stopping'].includes(job.status)) ||
    terminals?.list(agent.id).some(terminal=>terminal.state==='running')));
}

async function authorize(ctx,t,entries,writing,current,checkRestore) {
  const {agent,root,state,worker,delegation}=t;
  const carrier=scopeTarget(ctx.tools,agent);
  const probes=[];
  for (const entry of entries) {
    if (!reviewablePath(entry.file)) refuse('forbidden');
    for (const path of [entry.file,join(root,entry.file)]) {
      const calls=[['read',{file_path:path}]];
      if (writing) {
        if (entry.before===null) {
          calls.push(['apply_patch',{input:'*** Begin Patch\n*** Delete File: '+path+'\n*** End Patch'}]);
        } else {
          calls.push(['write',{file_path:path,content:entry.before}]);
          if (entry.after!==null) calls.push(['edit',{file_path:path,old_string:entry.after,new_string:entry.before}]);
        }
      }
      for (const [name,args] of calls) {
        const definition=ctx.tools.get(name,agent);
        if (!definition || !current()) refuse('forbidden');
        const callId='orbit-review-'+randomBytes(16).toString('hex');
        const exec=Object.freeze({agent,name,definition,callId,rootCallId:callId,token:{},
          signal:state.controller.signal,arguments:Object.freeze(args)});
        const gate=await ctx.waterfall(carrier,'tools/pre-execute',exec,async()=>({kind:'allow'}));
        if (gate?.kind!=='allow') refuse('forbidden');
        probes.push(exec);
      }
    }
  }
  const guard=()=>{
    try {
      return current() && probes.every(exec=>ctx.tools.get(exec.name,agent)===exec.definition &&
        (worker ? (exec.name==='read' ? delegation.checkReviewGuard(exec) : checkRestore?.(exec)) :
          ctx.tools.checkGuards(exec)===undefined));
    } catch { return false; }
  };
  if (!guard()) refuse('forbidden');
  return guard;
}

function unchanged(root,entries) {
  try { return entries.every(entry=>checkTarget(root,entry).version===entry.afterVersion); }
  catch { return false; }
}

// Only aggregate evidence for the selected turn. An unavailable prefix is
// unknown. Never send the transcript, a command or its output to this view.
async function checks(session,turn) {
  if (!turn) return;
  try {
    const events=await session.readEvents(Math.max(session.inheritedEventCount,session.seq-512));
    let evidence,started=false;
    for (const event of events) {
      if (event.data?.turn!==turn) continue;
      if (event.type==='turn/start') started=true;
      if (started) evidence=observeEvidence(evidence,event);
    }
    return evidence;
  } catch { return; }
}

function connect(ctx,states,features,home,followup) {
  const review=!!(features.DSH_PRO_CHECKPOINTS && features.DSH_PRO_REVIEW);
  const setup=!!(features.DSH_PRO_VERIFY && features.DSH_PRO_TEST_SETUP);
  const locks=new Set(), tickets=previewTickets();
  const disposed=new AbortController();
  const enabled=()=>!disposed.signal.aborted && !ctx.get('orbitRemote')?.draining();
  ctx.provide('orbitReview',{busy:()=>locks.size!==0 || followup.busy()});
  ctx.effect(()=>()=>disposed.abort());
  ctx.on('webserver/index-inject',(table,peer)=>{
    if (peer?.principal?.kind!=='owner' || peer.signal?.aborted) return;
    let html=(review?'<meta name="orbit-review" content="on">':'')+
      (setup?'<meta name="orbit-test-setup" content="on">':'');
    if (!features.DSH_PRO_REMOTE && !features.DSH_PRO_PERFORMANCE) {
      const mount=ctx.get('webApp')?.getAdvertisedUrl();
      const path=mount?new URL(mount).pathname:'/';
      html+='<meta name="orbit-root" content="'+path.replaceAll('&','&amp;').replaceAll('"','&quot;')+'">';
    }
    table.push({kind:'html',placement:'head',html});
  });

  async function handle(request,peer,admitted,disconnected) {
    const {action,sessionId,turn,revision}=request;
    const demo=action.startsWith('demo');
    if (demo && !demoEnabled(features)) refuse('unavailable');
    const settings=['projects','settings','save'].includes(action);
    if (!enabled() || !(settings?setup:review)) refuse('unavailable');
    if (action==='list' || action==='projects') {
      const sources=[],roots=new Map();
      for (const agent of states.keys()) {
        const t=target(ctx,states,agent.id);
        if (!t) continue;
        if (settings) {
          if (!t.worker) sources.push({sessionId:agent.id,root:t.root});
        } else {
          if (!roots.has(t.root)) roots.set(t.root,[]);
          roots.get(t.root).push(agent.id);
        }
      }
      if (settings) return {sources};
      const sessions=[...roots].flatMap(([root,ids])=>reviewCatalog({home,root},ids));
      sessions.sort((a,b)=>b.turns[0].at.localeCompare(a.turns[0].at));
      return {sessions};
    }
    const t=target(ctx,states,sessionId);
    if (!t || (settings && t.worker)) refuse('unavailable');
    const {root,agent,worker}=t;
    const scope={root,home,sessionId};
    const current=()=>{
      if (!enabled() || !admitted()) return false;
      const now=target(ctx,states,sessionId);
      return now?.agent===agent && now.identity===t.identity && now.workspace===t.workspace &&
        now.selection===t.selection && (!worker || worker.current());
    };
    const writable=()=>current() && quiet(ctx,root);
    if (locks.has(root)) refuse('busy');
    locks.add(root);
    try {
      if (settings) {
        if (action==='settings') {
          const result=await readProjectChecks(scope);
          if (!current()) refuse('forbidden');
          return result;
        }
        const {preset,include,timeoutMs}=request;
        const result=await saveProjectChecks(scope,{preset,include,timeoutMs,revision},writable);
        t.state.log('review',{action});
        return result;
      }
      let record;
      try { record=getReviewTurn(scope,turn); } catch { refuse('incomplete'); }
      const readable=await authorize(ctx,t,record.changes,false,current);
      let invalidated=false;
      try { record=remainingReview(scope,record); }
      catch { invalidated=true; }
      const {changes,receipt}=record;
      if (demo) {
        const signal=AbortSignal.any([disposed.signal,t.state.controller.signal,peer.signal,disconnected].filter(Boolean));
        const access=files=>authorize(ctx,t,files.length?files.map(file=>({file})):changes,false,current);
        return await reviewDemo(request,{scope:{...scope,turn},signal,readable,access,
          quiet:()=>quiet(ctx,root),
          attached:()=>!invalidated && !!changes.length && record.revision===revision && unchanged(root,changes),
          log:summary=>t.state.log('demo',summary)});
      }
      if (action!=='show' && (invalidated || record.revision!==revision || !changes.length)) refuse('stale');
      let diff;
      try { diff=reviewDiff(changes); } catch { refuse('limit'); }
      const fix=!!features.DSH_PRO_REVIEW_FIX && (!worker || worker.canFix) && !t.delegation?.teamBusy?.();
      if (action==='show') {
        const evidence=await checks(agent.session,turn);
        if (!readable()) refuse('forbidden');
        const stale=invalidated || !unchanged(root,changes);
        const ready=!!changes.length && !stale && writable();
        if ((stale || receipt?.step) && evidence) evidence.stale=true;
        t.state.log('review',{action,files:changes.length,stale});
        return {...diff,turn,at:record.at,revision:record.revision,stale,evidence,managed:!!worker,
          ...(turn && demoEnabled(features)?{demo:true}:{}),
          canUndo:ready && (!worker || worker.canUndo),canFix:ready && fix};
      }
      if (!writable()) refuse('busy');
      if (!unchanged(root,changes)) refuse('stale');
      if (action==='fix') {
        if (!fix) refuse('forbidden');
        const {comments,requestLimit,minutes}=request;
        const task=fixTask(diff,comments);
        const id=randomBytes(16).toString('hex');
        const guard=()=>!t.delegation?.teamBusy?.() && writable() && readable() && unchanged(root,changes);
        const revisionCurrent=()=>directory(root)===t.identity && unchanged(root,changes);
        const result=worker ?
          await t.delegation.requestFix({sessionId,id,task,requestLimit,minutes},guard,revisionCurrent) :
          followup.start({agent,id,task,requestLimit,minutes,guard});
        t.state.log('review',{action,managed:!!worker,comments:comments.length});
        return result;
      }
      if (action==='undo') tickets.consume(peer,agent,request);
      const entries=selectedEntries(changes,diff,request.hunks);
      const commit=action==='undo', allowed=()=>writable() && readable();
      const restore=async (check,validate)=>{
        const guard=await authorize(ctx,t,entries,true,allowed,check);
        if (!unchanged(root,changes)) refuse('stale');
        await restoreEntries({...scope,receipt},entries,commit,guard,validate);
      };
      if (worker) await t.delegation.withReviewRestore(sessionId,entries,commit,allowed,restore);
      else await restore();
      t.state.log('review',{action,files:entries.length,hunks:request.hunks.length});
      if (action==='preview') return {...undoPreview(entries),ticket:tickets.issue(peer,agent,request)};
      stateAfterRestore(t.state);
      return {restored:entries.length};
    } finally { locks.delete(root); }
  }
  ctx.effect(()=>ctx.webServer.register(reviewRoute(handle)));
}

function stateAfterRestore(state) {
  // Any subsequent model mutation has to re-observe the restored revision.
  state.checkpointReads?.clear();
  state.reads?.clear();
}

export function installReview(ctx,states,features,home,followup) {
  if (!(features.DSH_PRO_REVIEW && features.DSH_PRO_CHECKPOINTS) &&
      !(features.DSH_PRO_TEST_SETUP && features.DSH_PRO_VERIFY)) return;
  ctx.inject(['webServer','sessionController','workspaceRegistry','agentPresets','approval',
    'permissionPresets','sandboxPolicy'],web=>connect(web,states,features,home,followup));
}
