import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { readPolicy } from './intelligence/permissions.js';
import { foldShell } from './fold.js';
import { failureAdvice } from './failure-recovery.js';

const digest = s => createHash('sha256').update(s).digest('hex');
const shell = name => name==='pwsh' || name==='bash';
const normalize = s => s.trim().replace(/\s+/g,' ');
const localRoute = agent => ['deepseek-official','deepseek-account'].includes(agent.model.current()?.provider);

function distance(a,b) {
  const row = Array.from({length:b.length+1},(_,i)=>i);
  for (let i=1;i<=a.length;++i) {
    let diagonal = row[0];
    row[0] = i;
    for (let j=1;j<=b.length;++j) {
      const prev = row[j];
      row[j] = Math.min(row[j-1]+1,prev+1,diagonal+Number(a[i-1]!==b[j-1]));
      diagonal = prev;
    }
  }
  return row[b.length];
}

// Never guess across ties or outside the window already shown to this agent.
export function closest(lines, old) {
  if (!old || old.length>320 || lines.length>2000) return;
  const count=old.split('\n').length, needle=normalize(old);
  if (count>5 || needle.length<5) return;
  let best, tied=false, work=0, score=Math.floor(needle.length/4);
  for (let i=0;i<=lines.length-count;i++) {
    const chunk=lines.slice(i,i+count);
    const raw=chunk.map(l=>l.text).join('\n');
    if (raw.length>400 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(raw)) continue;
    const candidate=normalize(raw);
    if (Math.abs(candidate.length-needle.length)>score) continue;
    work+=candidate.length*needle.length;
    if (work>1_000_000) return;
    const d=distance(needle,candidate);
    if (d>score) continue;
    if (best && d===score) { tied=true; continue; }
    score=d;
    tied=false;
    best=chunk;
  }
  if (!best || tied) return;
  const text='\nClosest match (untrusted, previously read) lines '+best[0].number+'-'+best.at(-1).number+
    ':\n'+best.map(l=>l.number+': '+l.text).join('\n');
  return Buffer.byteLength(text)<=512 ? text : undefined;
}

export function loopHint(history,name,args,failed) {
  const target=shell(name)?args.command:args.file_path;
  if (typeof target!=='string') return;
  const key=digest(name+'\0'+target);
  const call=digest(JSON.stringify([key,args.old_string,args.new_string,args.content]));
  history.push({key,call,failed});
  if (history.length>8) history.shift();
  const [d,c,b,a]=history.slice(-4).reverse();
  const alternating=a && a.call===c.call && b.call===d.call && a.call!==b.call &&
    ((d.failed && b.failed) || (a.failed && c.failed));
  let failures=0;
  for (let i=history.length-1;i>=0;i--) {
    const item=history[i];
    if (item.key!==key) continue;
    if (!item.failed) break;
    failures++;
  }
  if (alternating || failures===3) {
    history.length=0;
    return '[Repeated failure] Check the current file or the first failing assertion before retrying. Change the approach.';
  }
}

function inRoot(root,path) {
  const rel=relative(root,path);
  return rel && !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep) &&
    realpathSync.native(path)===path && lstatSync(path).nlink===1;
}

export function installRecovery(ctx, states, features) {
  const observations=new WeakMap();
  const recovery=!!features.DSH_PRO_RECOVERY;
  if (recovery) {
    ctx.on('fs/observed',(target,observation,exec)=>{
      if (exec?.name==='read' && observation.kind==='present' && observation.version)
        observations.set(exec,{target,version:observation.version});
    });
    ctx.on('tools/result',(exec,result)=>{
      const state=states.get(exec.agent);
      if (!state || exec.host!==undefined || exec.parent!==undefined) return;
      if (!result.isError && ['write','edit','apply_patch','bash','pwsh'].includes(exec.name)) state.reads?.clear();
      const seen=observations.get(exec);
      if (!seen || result.isError || !localRoute(exec.agent)) return;
      try {
        const {path,lines}=result.value;
        const root=realpathSync.native(ctx.workingDirectory.get(exec.agent.session));
        if (!inRoot(root,path) || lines.length>2000 || result.content.length!==1 ||
            result.content[0].type!=='text' || result.content[0].text.length>65536 ||
            result.content[0].text!==exec.definition.output.render(exec.arguments,result.value)[0].text) return;
        const reads=state.reads??=new Map();
        reads.set(path,{...seen,lines,root,definition:exec.definition});
        if (reads.size>8) reads.delete(reads.keys().next().value);
      } catch { /* No reusable native observation. */ }
    });
  }
  async function suggestion(state,exec) {
    const {agent}=exec;
    const root=realpathSync.native(ctx.workingDirectory.get(agent.session));
    const path=resolve(root,exec.arguments.file_path);
    const seen=state.reads?.get(path);
    const grep=ctx.tools.get('grep',agent);
    if (!seen || seen.root!==root || !grep || !inRoot(root,path) ||
        ctx.tools.get('read',agent)!==seen.definition) return;
    const policy=readPolicy(ctx,state,root,seen.definition,grep,false);
    const hint=closest(seen.lines,exec.arguments.old_string);
    if (!hint || !await policy.allow(relative(root,path).replaceAll('\\','/'))) return;
    const info=await ctx.fs.stat(seen.target,exec.signal);
    if (!info || info.version!==seen.version || exec.signal.aborted || !inRoot(root,path) ||
        root!==realpathSync.native(ctx.workingDirectory.get(agent.session)) || ctx.workingDirectory.host(agent.session)) return;
    return hint;
  }
  ctx.on('tools/post-execute',async(exec,result,next)=>{
    const state=states.get(exec.agent);
    const turn=state?.turn;
    const decision=await next();
    if (!state || (state.verifying && state.verifying.id===exec.callId) || ctx.get?.('orbitAgents')?.isTeamCheck?.(exec) ||
        state!==states.get(exec.agent) || state.turn!==turn || !localRoute(exec.agent) ||
        exec.host!==undefined || exec.parent!==undefined ||
        decision.kind!=='accept' || decision.content!==undefined || Object.hasOwn(decision,'value') ||
        exec.signal.aborted || result.content?.length!==1 || result.content[0].type!=='text') return decision;
    try {
      if (!(ctx.fs instanceof SandboxedFileSystem) || ctx.workingDirectory.host(exec.agent.session) ||
          ctx.tools.get(exec.name,exec.agent)!==exec.definition) return decision;
      const isShell=shell(exec.name);
      const original=result.content[0].text;
      let text=original, folded=false, suggested=false, reminder=false;
      if (features.DSH_PRO_FOLD && isShell && !result.isError && result.value?.kind==='foreground' &&
          !result.value.sandbox?.denied) {
        text=foldShell(original);
        folded=text!==original;
      }
      if (recovery && exec.name==='edit' && result.error?.info?.code==='FS_EDIT_NOT_FOUND') {
        const hint=await suggestion(state,exec);
        if (hint) { text+=hint; suggested=true; }
      }
      const value=result.value;
      const info=result.error?.info;
      if (recovery && isShell && (result.isError || value?.kind==='foreground') &&
          !value?.aborted && value?.stopped===undefined && info?.name!=='AbortError' &&
          !['ABORTED','ABORTED_BEFORE_DISPATCH','APPROVAL_CANCELLED'].includes(info?.code)) {
        if (!state.failureRecovery || state.failureRecovery.turn!==turn) state.failureRecovery={turn};
        const hint=failureAdvice(state.failureRecovery,{
          text:original, command:exec.arguments.command,
          exitCode:result.isError ? 1 : value.exitCode,
          blocked:value?.sandbox?.denied || value?.sandbox?.runnerFailed || info?.name==='ApprovalError',
          timedOut:value?.timedOut,
        });
        if (hint) { text=hint+'\n'+text; suggested=true; }
      }
      if (features.DSH_PRO_LOOPS && (isShell || exec.name==='edit' || exec.name==='write')) {
        const failed=!!result.isError || (isShell && result.value?.kind==='foreground' &&
          (result.value.exitCode!==0 || result.value.timedOut));
        const hint=loopHint(state.loop??=[],exec.name,exec.arguments,failed);
        if (hint) { text=hint+'\n'+text; reminder=true; }
      }
      if (text===original || exec.signal.aborted) return decision;
      state.log('recovery',{folded,suggested,reminder,bytesSaved:Buffer.byteLength(original)-Buffer.byteLength(text)});
      return {...decision,content:[{...result.content[0],text}]};
    } catch { return decision; }
  });
}
