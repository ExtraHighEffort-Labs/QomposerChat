import { AsyncLocalStorage } from 'node:async_hooks';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { DeepSeekAdapter } from '@deepseek-ai/dsh-llm-deepseek';
import { withAgentBudget } from './agent-budget.js';

const allowed = new Set(['read','glob','grep','write','edit','apply_patch','todo_write','ask_user_question']);
const policyEvents = new Set(['model/selection','sandbox/mode','approval/policy','workspace-root/change']);
const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
const marked = message => message?.source?.orbitReviewFix !== undefined;
const continuation = message => ['retry','session-auto-resume'].includes(message.source.kind);
const fail = (code='source_unavailable') => { throw Object.assign(Error(code),{code}); };

function identity(root) {
  if (!isAbsolute(root) || resolve(root)!==root || realpathSync.native(root)!==root) fail();
  const info = lstatSync(root,{bigint:true});
  if (!info.isDirectory()) fail();
  return [info.dev,info.ino,info.birthtimeNs].join('/');
}

// The provider name alone is insufficient. The pinned DeepSeek adapter
// instruments Messages, Files and catalog attempts in the same budget module.
function current(ctx,pass) {
  const {agent,session,root,selection,adapter,workspace} = pass;
  const model = agent.model.current();
  const policy = ctx.get('sandboxPolicy').resolve({session});
  const plan = agent.ctx.get('planMode')?.get(agent);
  const registry = ctx.get('workspaceRegistry');
  return ctx.agents.get(agent.id) === agent && agent.session === session && session.id === agent.id &&
    !agent.lifetimeSignal.aborted && !session.header.origin && !session.header.parentSession &&
    !session.header.isSeeded && !session.inheritedEventCount && !agent.id.startsWith('session-orbit-') &&
    !plan?.active && !plan?.pending && ctx.get('goals')?.get(agent)?.phase !== 'active' &&
    ctx.get('agentPresets').presetForSession(session) === 'standard' &&
    ctx.get('permissionPresets').current(session) === 'workspace-write' &&
    ctx.get('approval').overrideOf(session) === 'ask' && policy.mode === 'workspace-write' &&
    !policy.additionalWritableRoots?.length && policy.workspaceRoot === root &&
    ctx.fs instanceof SandboxedFileSystem && !ctx.workingDirectory.host(session) &&
    session.header.cwd === root && ctx.workingDirectory.get(session) === root &&
    identity(root) === pass.identity && !registry.archivedSessionIds.includes(agent.id) &&
    workspace && registry.resolveBySession(agent.id)?.id === workspace &&
    model?.provider === selection.provider && model.model === selection.model &&
    model.reasoningEffort === selection.reasoningEffort &&
    ctx.get('llm').adapters.get(selection.provider)?.adapter === adapter &&
    ctx.tools.get('read',agent) && ctx.tools.get('edit',agent);
}

function idle(ctx,agent) {
  // The pinned loop also reports "idle" during maintenance, when a wake
  // would instead be replayed by a different driver after maintenance.
  return agent.status === 'idle' && agent.phase.kind === 'idle' && !agent.inbox.hasPending &&
    !agent.inbox.nextTurn.length && !agent.inbox.nextStep.length &&
    ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq === null &&
    !ctx.get('orbitRemote')?.draining();
}

// Most resumes and ordinary chats need no log read. Only a continuation
// without a live owner needs to recover the previous human input. Scan in
// reverse pages, including the enqueue before an interrupted first step.
async function followsReview(session) {
  for (let end=session.seq;end>session.inheritedEventCount;) {
    const begin = Math.max(session.inheritedEventCount,end-64);
    const events = await session.readEvents(begin,end);
    for (let i=events.length-1;i>=0;i--) {
      const event = events[i];
      if (event.type === 'user/message' && event.data.source.kind === 'user' && event.surfaceOp === 'append')
        return marked(event.data);
      if (event.type === 'agent/inbox/spliced' && event.data.inserted.some(marked)) return true;
    }
    end = begin;
  }
  return false;
}

export function installReviewFollowup(ctx) {
  const scope = new AsyncLocalStorage();
  const protectedSessions = new WeakSet();
  const used = new Set();
  let active, disposed = false;

  // The loop can restore an interrupted claim before agent/created, even
  // when no user/message reached the conversation. Neither a restored input
  // nor an automatic continuation carries a fresh owner confirmation.
  function discard(agent) {
    const pending = [...agent.inbox.nextTurn,...agent.inbox.nextStep];
    for (const message of pending) if (marked(message)) {
      used.add(message.source.orbitReviewFix);
      protectedSessions.add(agent.session);
    }
    for (const message of pending) {
      if (marked(message) || (protectedSessions.has(agent.session) && continuation(message)))
        agent.inbox.remove(message.id);
    }
  }
  ctx.on('agent/created',({agent,source})=>{
    if (source === 'resume' && !agent.id.startsWith('session-orbit-')) discard(agent);
  });
  ctx.on('session/event',(session,event)=>{
    if (event.type === 'user/message' && event.surfaceOp === 'append' &&
        event.data.source.kind === 'user' && !marked(event.data)) protectedSessions.delete(session);
    if (active?.session === session && active.signal && policyEvents.has(event.type)) {
      try { check(active); } catch { /* check has cancelled the affected turn. */ }
    }
  });

  function stop(pass) {
    const {agent,signal} = pass;
    if (pass !== active || !signal || signal.aborted || agent.phase.abort?.signal !== signal) return;
    agent.cancel({kind:'user'},{keepInbox:true});
  }
  function check(pass) {
    try {
      if (!disposed && active === pass && !pass.signal.aborted && Date.now() < pass.deadline &&
          pass.agent.phase.abort?.signal === pass.signal && current(ctx,pass)) return;
    } catch {}
    stop(pass);
    fail();
  }
  function finish(pass) {
    clearTimeout(pass.timer);
    try { pass.agent.inbox.remove(pass.message.id); }
    finally { if (active === pass) active = undefined; }
  }

  // A user steering the live chat owns a new turn. Abort only the review
  // and let the native wake latch replay the steering message after cleanup.
  // Ordinary next-turn submissions can wait behind a successful review.
  ctx.on('agent/inbox/inserted',({agent,message})=>{
    if (active?.agent !== agent || !active.signal || active.signal.aborted ||
        message.source.kind !== 'user' || marked(message) ||
        !agent.inbox.nextStep.some(m=>m.id === message.id)) return;
    stop(active);
    agent.wake();
  });

  // kick() can drive several queued turns. Enter both scopes for precisely
  // one turn, including prepareCall, retries, compaction and tool execution.
  // Detached requests keep the closed scope and cannot spend again.
  ctx.provide('orbitReviewFollowup',{
    runTurn(agent,run) {
      const pass = active;
      if (!pass || pass.agent !== agent || pass.signal) {
        if (agent.id.startsWith('session-orbit-')) return run();
        const {session,inbox} = agent;
        if (session.firstLiveSeq && !protectedSessions.has(session) &&
            (inbox.nextTurn.some(continuation) || inbox.nextStep.some(continuation))) {
          const {signal} = agent.phase.abort;
          return followsReview(session).then(protectedInput=>{
            signal.throwIfAborted();
            if (protectedInput) protectedSessions.add(session);
            discard(agent);
            return inbox.hasPending && run();
          });
        }
        if (protectedSessions.has(agent.session) || agent.inbox.nextTurn.some(marked) ||
            agent.inbox.nextStep.some(marked)) {
          discard(agent);
          if (!agent.inbox.hasPending) return false;
        }
        return run();
      }
      if (agent.inbox.nextTurn.length !== 1 || agent.inbox.nextTurn[0].id !== pass.message.id ||
          agent.inbox.nextStep.length) fail();
      pass.signal = agent.phase.abort.signal;
      const consume = ()=>{
        check(pass);
        if (pass.remaining === 0) {
          stop(pass);
          fail('request_limit');
        }
        pass.remaining--;
      };
      pass.done = scope.run(pass,()=>withAgentBudget(agent.id,consume,async ()=>{
        check(pass);
        return run();
      })).finally(()=>finish(pass));
      return pass.done;
    },
    registryFor(agent,messages,{turn,step}) {
      const pass = scope.getStore();
      if (!pass && active?.agent !== agent && !messages.some(marked)) return;
      if (!pass || pass.agent !== agent || turn !== pass.turn) fail();
      check(pass);
      const inputs = messages.filter(m=>m.source.kind === 'user' || continuation(m));
      if (step === 1 ? inputs.length !== 1 || inputs[0].id !== pass.message.id : inputs.length) fail();
      return {getAll:()=>ctx.tools.getAll(agent).filter(tool=>allowed.has(tool.name) ||
        (tool.name === shell && ctx.get('orbitVerification')))};
    },
  });

  ctx.on('llm/stream',(options,next)=>{
    const pass = scope.getStore();
    if (!pass) {
      if (active && options.sessionId === active.agent.id) fail();
      return next();
    }
    check(pass);
    if (options.sessionId !== pass.agent.id || options.provider !== pass.selection.provider ||
        options.model !== pass.selection.model || (options.purpose !== undefined && options.purpose !== 'compaction')) fail();
    return next();
  },{prepend:true,global:true});
  ctx.tools.guard(exec=>{
    const pass = scope.getStore();
    if (!pass && (!active || exec.agent !== active.agent)) return;
    try {
      if (pass && exec.agent === pass.agent && exec.host === undefined && exec.parent === undefined &&
          !exec.arguments?.run_in_background && exec.arguments?.sandbox_permissions === undefined &&
          (allowed.has(exec.name) || (exec.name === shell && ctx.get('orbitVerification')?.matches(exec)))) {
        check(pass);
        return;
      }
    } catch {}
    return 'Unavailable during a bounded review fix.';
  });
  ctx.on('agent/disposed',({agent})=>{ if (active?.agent === agent) stop(active); });
  ctx.effect(()=>()=>{
    disposed = true;
    if (active) stop(active);
    return active?.done?.catch(()=>{});
  });

  function start({agent,id,task,requestLimit,minutes,guard}={}) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) fail('invalid_id');
    if (used.has(id)) fail('stale_id');
    if (typeof task !== 'string' || !task.trim() || task.length > 4000 || !task.isWellFormed() ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(task)) fail('invalid_task');
    if (!Number.isInteger(requestLimit) || requestLimit < 3 || requestLimit > 50) fail('invalid_request_limit');
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) fail('invalid_minutes');
    let pass;
    try {
      if (disposed || active || !idle(ctx,agent)) fail();
      if (!agent.loopCtx.get('orbitReviewFollowup')?.runTurn) fail();
      const {session} = agent;
      const root = session.header.cwd;
      const selection = {...agent.model.current()};
      const adapter = ctx.get('llm').adapters.get(selection.provider)?.adapter;
      if (!['deepseek-official','deepseek-account'].includes(selection.provider) ||
          !['deepseek-flash','deepseek-v4-pro'].includes(selection.model) ||
          Object.getPrototypeOf(adapter) !== DeepSeekAdapter.prototype) fail();
      const workspace = ctx.get('workspaceRegistry').resolveBySession(agent.id)?.id;
      const message = createUserMessage({content:[{type:'text',text:task}],source:{kind:'user',orbitReviewFix:id}});
      pass = {agent,session,selection,adapter,workspace,root,identity:identity(root),message,
        remaining:requestLimit,turn:agent.phase.lastTurn+1,deadline:Date.now()+minutes*60000};
      if (!current(ctx,pass) || guard() !== true || disposed || active || used.has(id) ||
          !idle(ctx,agent) || !current(ctx,pass)) fail();
      active = pass;
      used.add(id);
      protectedSessions.add(session);
      pass.timer = setTimeout(()=>stop(pass),minutes*60000);
      pass.timer.unref();
      agent.followup(message);
      if (!pass.done) fail();
      return {id,workerId:agent.id};
    } catch {
      if (pass && active === pass) {
        if (!pass.signal && agent.phase.kind === 'running' && agent.phase.turn === pass.turn)
          pass.signal = agent.phase.abort.signal;
        stop(pass);
        if (!pass.done) finish(pass);
      }
      fail();
    }
  }
  return {start,busy:()=>!!active};
}
