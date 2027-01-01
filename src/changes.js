import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { readPolicy } from './intelligence/permissions.js';
import { fileIdentity, saveCheckpoint, writeRecovery } from './checkpoints.js';
import { installVerification } from './verification.js';

const mutations = new Set(['edit','write','apply_patch']);
const providers = new Set(['deepseek-official','deepseek-account']);
const maxBytes = 2 * 1024 * 1024;
const review = Symbol.for('orbit-code.review');

function local(ctx, exec, state) {
  const agent = exec.agent;
  if (!state || state.controller.signal.aborted || exec.signal.aborted || !mutations.has(exec.name) ||
      !providers.has(agent.model.current()?.provider) || agent.session.header.parentSession ||
      exec.host !== undefined || exec.parent !== undefined || exec.arguments?.sandbox_permissions ||
      !exec.definition || ctx.tools.get(exec.name,agent) !== exec.definition ||
      !exec.toolStep?.declares(exec.definition) || ctx.workingDirectory.host(agent.session) ||
      !(ctx.fs instanceof SandboxedFileSystem)) return;
  const root = realpathSync.native(ctx.workingDirectory.get(agent.session));
  const policy = ctx.get('sandboxPolicy')?.resolve({session:agent.session});
  if (policy?.mode === 'workspace-write' && policy.workspaceRoot === root) return root;
}

function relativeFile(root,path) {
  if (!isAbsolute(path)) return;
  const file = relative(root,path).replaceAll('\\','/');
  if (!file || isAbsolute(file) || resolve(root,file)!==path || /[:\p{Cc}]/u.test(file) ||
      file.split('/').some(p=>!p || p.startsWith('.') || /^(?:node_modules|private[-_]key)$/i.test(p)) ||
      /\.(?:pfx|pem|key|p12|jks|kdbx)$/i.test(file)) return;
  return file;
}

// Use the native target, version and read gates. The canonical diff basis can
// lose CRLF or a BOM, so never substitute that text for the actual bytes.
async function snapshot(ctx, exec, state, root, target, version, remaining) {
  const path=ctx.fs.processPath(target);
  const file=relativeFile(root,path);
  const read=ctx.tools.get('read',exec.agent), grep=ctx.tools.get('grep',exec.agent);
  if (!file || !read || !grep || !exec.toolStep.declares(read) ||
      !await readPolicy(ctx,state,root,read,grep,false).allow(file) || local(ctx,exec,state)!==root) return;
  const identity=fileIdentity(path);
  const info=await ctx.fs.stat(target,exec.signal);
  if (version===null) return !identity && info===undefined && !fileIdentity(path) ? {text:null} : undefined;
  if (!identity || !version || info?.type!=='file' || info.version!==version || !(info.size<=remaining)) return;
  const bytes=await ctx.fs.readBytes(target,exec.signal,maxBytes);
  if (bytes.length!==info.size || bytes.includes(0) ||
      (await ctx.fs.stat(target,exec.signal))?.version!==version || local(ctx,exec,state)!==root ||
      fileIdentity(path)?.version!==identity.version) return;
  return {text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),identity};
}

// Capture after any native policy, before the filesystem mutates. The base
// profile can omit that policy. In that case only tighten a bare operation
// against a verified version or absence. Never issue fs/observed ourselves.
function discard(capture) {
  try { capture.pending?.discard(); } catch { /* Leave unfamiliar or changed recovery records intact. */ }
}

function captureBefore(ctx,states,home) {
  const captures=new WeakMap(), reads=new WeakMap();
  ctx.on('fs/observed',(target,observation,exec)=>{
    if (!exec) return;
    if (exec.name==='read' && observation.kind==='present') reads.set(exec,{target,observation});
    const entry=captures.get(exec)?.entries.get(target.targetKey);
    if (entry) entry.actual=observation;
  });
  ctx.on('tools/result',(exec,result)=>{
    const state=states.get(exec.agent);
    const capture=captures.get(exec);
    if (capture?.pending) {
      // Drop failed attempts only when each original is still intact.
      try {
        if (result.meta?.orbit?.checkpoint || [...capture.entries.values()].every(entry=>
          fileIdentity(ctx.fs.processPath(entry.target))?.version===entry.beforeVersion)) discard(capture);
      } catch { /* A partial or interrupted change remains recoverable. */ }
    }
    if (!state || exec.host!==undefined || exec.parent!==undefined || result.isError) return;
    const seen=reads.get(exec);
    if (!seen && !capture) return;
    const known=state.checkpointReads??=new Map();
    const remember=(target,obs)=>{
      known.delete(target.targetKey);
      if (obs?.kind==='present') known.set(target.targetKey,obs.version);
      if (known.size>128) known.delete(known.keys().next().value);
    };
    if (seen) {
      known.delete(seen.target.targetKey);
      if (exec.definition===ctx.tools.get('read',exec.agent) && result.content.length===1 &&
          result.content[0].type==='text' && Array.isArray(result.value?.lines) &&
          result.content[0].text===exec.definition.output.render(exec.arguments,result.value)[0]?.text)
        remember(seen.target,seen.observation);
    } else if (result.meta?.orbit?.checkpoint) {
      for (const {target,actual} of capture.entries.values()) remember(target,actual);
    }
  });
  async function before(name,target,exec,next) {
    const intent=await next(); // Native refusal must propagate.
    if (!mutations.has(exec?.name)) return intent;
    let guard=intent;
    try {
      const state=states.get(exec.agent);
      const root=local(ctx,exec,state);
      if (!root) return intent;
      let capture=captures.get(exec);
      if (!capture) {
        capture={root,turn:state.turn,entries:new Map(),bytes:0};
        captures.set(exec,capture);
      }
      const prior=capture.entries.get(target.targetKey)?.actual;
      const observed=prior ? prior.version : state.checkpointReads?.get(target.targetKey);
      // Keep the observed version even if the file changed or a later
      // snapshot/storage check fails. Never downgrade to an unguarded write.
      if (intent===undefined && observed) guard=name==='write' ?
        {kind:'replaceIfVersion',version:observed} : {version:observed};
      if (intent===undefined && name==='write' && prior?.kind==='absent') guard={kind:'createIfAbsent'};
      if (capture.root!==root || capture.entries.size>=16 || capture.entries.has(target.targetKey)) return guard;
      const version=intent ? (intent.kind==='createIfAbsent' ? null : intent.version) :
        observed ?? (name==='write' ? null : undefined);
      if (version!==null && (!version || observed!==version)) return guard;
      const image=await snapshot(ctx,exec,state,root,target,version,maxBytes-capture.bytes);
      if (image) {
        const {text,identity:info}=image;
        if (version===null) guard??={kind:'createIfAbsent'};
        const path=ctx.fs.processPath(target);
        const entry={target,before:text,file:relativeFile(root,path),mode:info?.mode,beforeVersion:info?.version};
        const pending=await writeRecovery({home,root,kind:'edit',changes:[...capture.entries.values(),entry]});
        discard(capture);
        capture.pending=pending;
        capture.entries.set(target.targetKey,entry);
        capture.bytes+=Buffer.byteLength(text??'');
      }
    } catch { /* A failed snapshot never weakens the guard. */ }
    return guard;
  }
  for (const name of ['write','edit','delete']) ctx.on('fs/'+name+'-intent',before.bind(null,name),{prepend:true});
  return captures;
}

async function commit(ctx,state,exec,home,root,files,capture,features) {
  if (!capture || capture.root!==root || capture.turn!==state.turn || files.size>capture.entries.size) return;
  let bytes=capture.bytes;
  const changes=[];
  for (const {target,before,actual,beforeVersion,mode} of capture.entries.values()) {
    const file=relativeFile(root,ctx.fs.processPath(target));
    if (!files.has(file)) {
      if (actual || fileIdentity(ctx.fs.processPath(target))?.version!==beforeVersion) return;
      continue;
    }
    if (!actual) return;
    const image=await snapshot(ctx,exec,state,root,target,actual.kind==='absent'?null:actual.version,maxBytes-bytes);
    if (!image || (image.text===null)!==(files.get(file).after===null)) return;
    const after=image.text;
    if (after===before) continue;
    bytes+=Buffer.byteLength(after??'');
    changes.push({file,before,after,beforeVersion,mode,afterVersion:image.identity?.version});
  }
  if (!changes.length || capture.turn!==state.turn || local(ctx,exec,state)!==root) return;
  return saveCheckpoint({home,root,sessionId:exec.agent.session.id,turn:capture.turn,changes,
    review:!!features.DSH_PRO_REVIEW});
}

export function installChanges(ctx,states,features,home) {
  const captures=features.DSH_PRO_CHECKPOINTS && captureBefore(ctx,states,home);
  const verify=features.DSH_PRO_VERIFY && installVerification(ctx,states,features);
  return async function reviewChange(exec,result,decision) {
    const state=states.get(exec.agent);
    const root=local(ctx,exec,state);
    if (!root) return decision;
    const value=result.value;
    const patch=exec.name==='apply_patch';
    if (patch && (value.phase!=='commit' || value.cancelled || !value.operations.length)) return decision;
    const complete=!patch || value.operations.every(op=>op.status==='completed' && op.changes?.length);
    const effects=patch ? value.operations.flatMap(op=>op.changes??[]) : [value];
    const files=new Map();
    if (!effects.length || effects.length>64) return decision;
    for (const effect of effects) {
      const file=relativeFile(root,effect.path);
      if (!file) return decision;
      files.set(file,effect);
    }
    const meta={};
    if (captures) {
      const start=performance.now();
      try {
        const saved=await commit(ctx,state,exec,home,root,files,captures.get(exec),features);
        if (saved) meta.checkpoint=saved.id;
      } catch { /* No restore handle is emitted without a verified save. */ }
      if (!meta.checkpoint) meta.checkpointUnavailable=true;
      state.log('checkpoint',{saved:!!meta.checkpoint,files:files.size,ms:performance.now()-start});
    }
    if (verify && complete && local(ctx,exec,state)===root) {
      const check=await verify(exec,state,root,[...files.keys()]);
      if (check && !exec.signal.aborted) {
        meta.verification=check.outcome;
        const original=(decision.content??result.content)[0];
        decision={...decision,content:[{...original,text:original.text+'\n\n'+check.message}]};
      }
    }
    return Object.keys(meta).length ? {...decision,[review]:meta} : decision;
  };
}
