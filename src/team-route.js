import { validateTeam } from './team-plan.js';
import { compatibleProfile, defaults } from './profile-schema.js';

const path = '/orbit/teams';
const limit = 131072;
const fields = {
  list:[], start:['plan'], cancel:['id'], approve:['id','taskId','revision'],
  repair:['id','revision','feedback'], note:['id','revision','text'],
};
const publicCodes = new Set([
  'invalid','invalid_plan','forbidden','stale','stale_revision','invalid_approval','invalid_feedback',
  'invalid_note','repair_unavailable','inactive','stale_id','id_conflict','unavailable','busy','history_full',
  'source_unavailable','history_unavailable','worktree_failed',
  'profile_unavailable','storage_unavailable','permission_denied',
]);
function invalid(code='invalid') {
  throw Object.assign(Error('Invalid team request'),{code});
}
const message = (value,max) => typeof value==='string' && value.length<=max && value.trim() &&
  value.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);

// Shared with the client. Only references cross the wire. The host resolves
// both approved revisions against the live library and source session.
export function validateTeamProfiles(input,plan) {
  const exact=(value,...keys)=>value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
  if (!exact(input,'revision','sourceRevision','bindings')) invalid();
  const {revision,sourceRevision,bindings}=input;
  if (!Number.isSafeInteger(revision) || revision<0 || typeof sourceRevision!=='string' ||
      !/^[a-f0-9]{32}$/.test(sourceRevision) || !Array.isArray(bindings) ||
      !bindings.length || bindings.length>plan.tasks.length) invalid();
  const seen=new Set(), result=[];
  for (const binding of bindings) {
    if (!exact(binding,'taskId','roleId')) invalid();
    const {taskId,roleId}=binding;
    const task=plan.tasks.find(item=>item.id===taskId);
    const builtin=defaults.find(item=>item.id===roleId);
    if (!task || task.role==='tester' || seen.has(taskId) || typeof roleId!=='string' ||
        (builtin ? !compatibleProfile(builtin.preset,task.role) : !/^[a-f0-9]{32}$/.test(roleId))) invalid();
    seen.add(taskId);
    result.push({taskId,roleId});
  }
  return {revision,sourceRevision,bindings:result};
}

export function parseTeamRequest(raw,maxConcurrency=4) {
  if (typeof raw!=='string' || Buffer.byteLength(raw)>limit) invalid();
  let input, keys=0;
  try {
    input=JSON.parse(raw,(_,value)=>{
      if (value && typeof value==='object' && !Array.isArray(value)) keys+=Object.keys(value).length;
      return value;
    });
  } catch { invalid(); }
  // Every colon outside a JSON string introduces a field. JSON.parse folds
  // duplicate names (including escaped spellings) before the reviver sees them.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1!==keys) invalid();
  if (!input || typeof input!=='object' || Array.isArray(input) || !Object.hasOwn(input,'action') ||
      typeof input.action!=='string' || !Object.hasOwn(fields,input.action)) invalid();
  const profiled=input.action==='start' && Object.hasOwn(input,'profiles');
  const names=profiled?['plan','profiles']:fields[input.action];
  if (Object.keys(input).length!==names.length+1 || !names.every(k=>Object.hasOwn(input,k))) invalid();
  if (names.includes('id') && (typeof input.id!=='string' || !/^[a-f0-9]{32}$/.test(input.id))) invalid();
  if (names.includes('revision') && (!Number.isSafeInteger(input.revision) || input.revision<0)) invalid();
  if (input.action==='approve' && (typeof input.taskId!=='string' || !/^t[1-8]$/.test(input.taskId))) invalid();
  if (input.action==='repair' && !message(input.feedback,1600)) invalid();
  if (input.action==='note' && !message(input.text,500)) invalid();
  if (input.action==='start') {
    try { input.plan=validateTeam(input.plan,maxConcurrency); }
    catch { invalid('invalid_plan'); }
    if (profiled) input.profiles=validateTeamProfiles(input.profiles,input.plan);
  }
  return input;
}

async function body(req,maxConcurrency) {
  const type=req.headers['content-type'];
  if (typeof type!=='string' || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(type) ||
      req.headers['content-encoding']!==undefined || Number(req.headers['content-length'])>limit) invalid();
  const chunks=[];
  let size=0;
  // Keep the socket writable for a bounded error response on oversized uploads.
  for await (const chunk of req.iterator?.({destroyOnReturn:false}) ?? req) {
    const bytes=typeof chunk==='string'?Buffer.from(chunk):chunk;
    if ((size+=bytes.length)>limit) invalid();
    chunks.push(bytes);
  }
  let raw;
  try { raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)); }
  catch { invalid(); }
  return parseTeamRequest(raw,maxConcurrency);
}

export function teamRoute(handle,maxConcurrency=4) {
  return {kind:'exact',path,auth:'required',async handler(req,res,peer) {
    const admitted=()=>peer?.principal?.kind==='owner' && !peer.signal?.aborted &&
      !req.aborted && !res.destroyed && !res.writableEnded;
    function send(status,value) {
      if (res.destroyed || res.writableEnded) return;
      const json=JSON.stringify(value);
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
      res.end(json);
    }
    const forbidden=()=>send(403,{error:'forbidden'});
    const {host,origin,'sec-fetch-site':site}=req.headers;
    if (!admitted() || req.url!==path || !host || !['https://'+host,'http://'+host].includes(origin) ||
        (site!==undefined && site!=='same-origin') || req.headers['x-orbit-teams']!=='1' ||
        ['host','origin','content-type','sec-fetch-site','x-orbit-teams'].some(k=>req.headersDistinct?.[k]?.length>1))
      return forbidden();
    if (req.method!=='POST') return send(405,{error:'unsupported'});
    try {
      const request=await body(req,maxConcurrency);
      if (!admitted()) return forbidden();
      const result=await handle(request,peer,admitted);
      if (!admitted()) return forbidden();
      if (!result || typeof result!=='object' || Array.isArray(result) || Object.hasOwn(result,'error'))
        throw Error('Invalid team response');
      send(200,result);
    } catch (error) {
      if (!admitted()) return forbidden();
      let code='failed';
      try {
        const candidate=error?.code;
        if (publicCodes.has(candidate)) code=candidate;
      } catch {}
      send(code==='invalid' || code==='invalid_plan'?400:code==='forbidden'?403:409,{error:code});
    }
  }};
}
