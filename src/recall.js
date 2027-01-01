import { realpathSync, lstatSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { readMemory, readMemorySnapshot } from './project-memory.js';
import { memoryCommand, parseMemoryArgs, renderMemory } from './memory-commands.js';
import { taskBoundary, observeBoundary, taskSnapshot } from './continuity.js';

const providers=new Set(['deepseek-official','deepseek-account']);
const models=new Set(['deepseek-flash','deepseek-v4-pro']);
const reference=(text,kind)=>createUserMessage({source:{kind},content:[{type:'text',text}]});

function local(ctx,state,config) {
  const agent=state?.agent;
  if (!agent || state.controller.signal.aborted || !providers.has(config?.provider) ||
      !models.has(config.model) || config.purpose!==undefined) return;
  const {session}=agent, {header}=session;
  const current=agent.model.current();
  if (current?.provider!==config.provider || current.model!==config.model ||
      header.parentSession || header.isSeeded || header.origin || session.inheritedEventCount ||
      ctx.workingDirectory.host(session) || !(ctx.fs instanceof SandboxedFileSystem) ||
      !ctx.tools.get('read',agent)) return;
  const cwd=ctx.workingDirectory.get(session);
  const policy=ctx.get('sandboxPolicy')?.resolve({session});
  if (!isAbsolute(cwd) || !['read-only','workspace-write'].includes(policy?.mode) ||
      resolve(cwd)!==cwd || policy.workspaceRoot!==cwd || realpathSync.native(cwd)!==cwd ||
      (header.cwd && header.cwd!==cwd)) return;
  const info=lstatSync(cwd,{bigint:true});
  if (!info.isDirectory()) return;
  return {root:cwd,mode:policy.mode,identity:[cwd,info.dev,info.ino,info.birthtimeNs].join('|')};
}

function stillLocal(ctx,state,config,scope) {
  const current=local(ctx,state,config);
  return current?.identity===scope.identity && current.mode===scope.mode;
}

// Project notes are managed by the owner. Honor an unavailable, guarded
// or approval-only read without executing a read or observing any file.
function authorizeNotes(ctx,agent,signal) {
  return async file_path=>{
    const definition=ctx.tools.get('read',agent);
    if (!definition || signal.aborted) return;
    const callId='orbit-project-read';
    const exec={agent,definition,signal,name:'read',callId,rootCallId:callId,
      token:Symbol(),arguments:Object.freeze({file_path})};
    const check=()=>!signal.aborted && ctx.tools.get('read',agent)===definition &&
      ctx.tools.checkGuards(exec)===undefined;
    const decision=await ctx.waterfall(scopeTarget(ctx.tools,agent),'tools/pre-execute',exec,
      async()=>({kind:'allow'}));
    if (decision.kind==='allow' && check()) return check;
  };
}

function webCommands(ctx,states,features,home) {
  ctx.inject(['commands','webServer'],web=>{
    // Commands are human-only. Neither command/run nor command/done should
    // duplicate the saved note. Full text is available in the owner CLI.
    if (features.DSH_PRO_MEMORY) web.commands.register({
      definitionId:'orbit-code/project-memory',name:'memory',recordInput:false,
      description:'Manage saved project notes',
      input:{hint:'list | add <decision|convention|command|lesson> <note> | forget <id> | clear --confirm'},
      async handler({agent,rawInput,signal}) {
        try {
          const state=states.get(agent);
          const config=agent.model.current();
          const scope=local(ctx,state,config);
          if (signal.aborted || !scope) return {kind:'error',text:'Project memory is unavailable in this session.'};
          const args=parseMemoryArgs(rawInput.trim()?rawInput:'list');
          const store={root:scope.root,home};
          if (args[0]==='list') {
            const notes=await readMemory(store);
            if (signal.aborted || !stillLocal(ctx,state,config,scope)) throw Error();
            return {kind:'success',text:notes.length ? notes.map(n=>'['+n.id+'] '+n.kind).join('\n')+
              '\nUse qomposerchat memory list in this workspace to read the notes privately.' : 'No saved project memory.'};
          }
          if (scope.mode!=='workspace-write') return {kind:'error',text:'Project memory is read-only in this session.'};
          return {kind:'success',text:await memoryCommand(args,store)};
        } catch { return {kind:'error',text:'Could not update memory. Check the workspace, note format, ID or capacity.'}; }
      },
    });
    if (features.DSH_PRO_CONTINUITY) web.commands.register({
      definitionId:'orbit-code/task-handoff',name:'handoff',recordInput:false,
      description:'Carry current task context into the next request',
      async handler({agent,rawInput,signal}) {
        try {
          const state=states.get(agent);
          if (rawInput.trim() || signal.aborted || agent.status!=='idle' || !local(ctx,state,agent.model.current()))
            return {kind:'error',text:'Use /handoff without arguments in an idle local chat.'};
          const pending={cut:agent.session.seq,reason:'manual'};
          const snapshot=await taskSnapshot(agent.session,pending,signal);
          if (signal.aborted || !snapshot?.text || agent.session.seq!==pending.cut)
            return {kind:'error',text:'No current task is available to carry forward.'};
          state.boundary=pending;
          return {kind:'success',text:'Task context is ready for your next message.'};
        } catch { return {kind:'error',text:'Task context is unavailable.'}; }
      },
    });
  });
}

export function installRecall(ctx,states,features,home) {
  const sessions=new WeakMap();
  if (features.DSH_PRO_CONTINUITY) {
    ctx.on('agent/created',({agent,source})=>{
      const state=states.get(agent);
      if (!state) return;
      state.boundary=taskBoundary(agent.session,source);
      sessions.set(agent.session,state);
    });
    ctx.on('session/event',(session,event)=>{
      const state=sessions.get(session);
      if (state && !state.controller.signal.aborted) observeBoundary(state.boundary,event);
    });
    ctx.on('agent/disposed',({agent})=>{sessions.delete(agent.session);});
  }
  webCommands(ctx,states,features,home);

  // The loop calls this after it admits the latest input and before the LLM
  // freezes and prices the request. No note or handoff becomes a log event,
  // system update, new model tool or part of the auxiliary summary request.
  ctx.provide('orbitRecall',{
    async prepare(agent,config,signal) {
      const state=states.get(agent);
      if (!state || state.profiled || signal.aborted) return;
      const start=performance.now();
      try {
        const scope=local(ctx,state,config);
        if (!scope) return;
        const boundary=state.boundary;
        const [snapshot,handoff]=await Promise.all([
          features.DSH_PRO_MEMORY ? readMemorySnapshot({home,root:scope.root},authorizeNotes(ctx,agent,signal)).catch(()=>{
            state.log('recallMiss',{kind:'project'});
          }) : undefined,
          boundary ? taskSnapshot(agent.session,boundary,signal).catch(()=>{
            state.log('recallMiss',{kind:'task'});
          }) : undefined,
        ]);
        if (signal.aborted || (!snapshot?.notes.length && !handoff?.text)) return;
        return messages=>{
          try {
            if (signal.aborted || states.get(agent)!==state || !stillLocal(ctx,state,config,scope)) return;
            const first=messages.findIndex(m=>m.role==='user' &&
              ['user','retry','compact-checkpoint'].includes(m.source.kind));
            if (first<0) return;
            const memory=snapshot?.current()?renderMemory(snapshot.notes):'';
            let taskBytes=0;
            if (handoff?.text && boundary===state.boundary && boundary.cut===handoff.cut &&
                agent.session.surface.contentGeneration===handoff.generation) {
              const anchor=handoff.checkpoint??boundary.anchor;
              const index=anchor===undefined?-1:messages.findIndex(m=>m.role==='user' && m.id===anchor);
              if (index>=0) {
                messages.splice(index+(handoff.checkpoint?1:0),0,reference(handoff.text,'orbit-task'));
                taskBytes=Buffer.byteLength(handoff.text);
              }
            }
            if (memory) messages.splice(first,0,reference(memory,'orbit-project'));
            state.log('recall',{projectBytes:Buffer.byteLength(memory),taskBytes,
              ...(taskBytes?{reason:handoff.reason}:{}),ms:performance.now()-start});
          } catch { state.log('recallMiss',{kind:'scope'}); }
        };
      } catch { state.log('recallMiss',{kind:'scope'}); }
    },
  });
}
