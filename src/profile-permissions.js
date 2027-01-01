import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { scopeTarget } from '@deepseek-ai/dsh-scope';

const denied=()=>({kind:'deny',reason:'Unavailable under the source session or role permissions.'});
const fileTool=name=>['read','edit','write'].includes(name);

// Probe the original session as well as normal native enforcement on the
// worker. No tool body runs and no approval prompt can grant a wider role.
function parentChecks(ctx,agent,name,args,signal) {
  const definition=ctx.tools.get(name,agent);
  if (!definition || signal?.aborted) return;
  const callId='orbit-profile-'+name;
  const exec=Object.freeze({agent,name,definition,signal,callId,rootCallId:callId,token:Symbol(),
    arguments:Object.freeze({...args})});
  const guard=()=>!signal?.aborted && ctx.tools.get(name,agent)===definition &&
    ctx.tools.checkGuards(exec)===undefined;
  return {guard,async allowed(){
    if (!guard()) return false;
    const decision=await ctx.waterfall(scopeTarget(ctx.tools,agent),'tools/pre-execute',exec,
      async()=>({kind:'allow'}));
    return decision?.kind==='allow' && guard();
  }};
}

// Paths are relative to the two bound roots. Disallow linked ancestors and
// aliases on either side, including a source link replaced after checkout.
function realPath(root,local) {
  let current=root;
  if (realpathSync.native(root)!==root) return false;
  const parts=local.split(sep);
  for (let i=0; i<parts.length; i++) {
    const part=parts[i];
    if (!part || part==='.' || part==='..' || part.toLowerCase()==='.git' || part.includes(':')) return false;
    current=join(current,part);
    const info=lstatSync(current,{throwIfNoEntry:false});
    if (!info) break;
    if (info.isSymbolicLink() || realpathSync.native(current)!==current ||
        (!info.isDirectory() && (i!==parts.length-1 || !info.isFile() || info.nlink!==1))) return false;
  }
  return true;
}

function probes(ctx,role,exec) {
  const {parent,profile,tree}=role;
  if (role.agent!==exec.agent || exec.host!==undefined || exec.parent!==undefined ||
      !profile.tools.includes(exec.name) || !role.allowed.has(exec.name) || !profile.current() ||
      exec.definition!==ctx.tools.get(exec.name,role.agent)) return;
  const key=fileTool(exec.name)?'file_path':'path';
  const input=exec.arguments[key] ?? (key==='path'?'.':undefined);
  if (typeof input!=='string') return;
  const local=relative(tree,resolve(tree,input));
  if (isAbsolute(local) || (local && (!realPath(tree,local) || !realPath(parent.root,local)))) return;
  const paths=[local?local.split(sep).join('/') : '.',resolve(parent.root,local)];
  const forms=new Set(paths);
  if (exec.arguments[key]===undefined) forms.add(undefined);
  else if(!isAbsolute(input)) forms.add(input);
  return [...forms].map(path=>parentChecks(ctx,parent.agent,exec.name,
    path===undefined ? exec.arguments : {...exec.arguments,[key]:path},exec.signal));
}

export function installProfilePermissions(ctx,active) {
  const accepted=new WeakMap();
  ctx.on('tools/pre-execute',async(exec,next)=>{
    const role=active.get(exec.agent?.id);
    if (!role?.profile) return next();
    try {
      const checks=probes(ctx,role,exec);
      if (!checks) return denied();
      for (const check of checks) if (!await check?.allowed()) return denied();
      if (!role.profile.current()) return denied();
      accepted.set(exec,role);
    } catch { return denied(); }
    return next();
  },{prepend:true});
  return function allow(role,exec) {
    // Synthetic read guards used by checkpoints do not dispatch a tool.
    if (accepted.get(exec)!==role && (exec.toolStep || exec.name!=='read')) return false;
    const checks=probes(ctx,role,exec);
    return !!checks && checks.every(item=>item?.guard()===true);
  };
}

export function projectAuthorization(ctx,parent,current,signal) {
  return async path=>{
    const checks=[path,relative(parent.root,path).split(sep).join('/')].map(file_path=>
      parentChecks(ctx,parent.agent,'read',{file_path},signal));
    for (const check of checks) if (!current() || !await check?.allowed()) return;
    return ()=>current() && checks.every(check=>check.guard());
  };
}
