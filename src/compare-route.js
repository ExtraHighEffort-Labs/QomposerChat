import { validateComparison } from './compare-plan.js';
import { isTeamFile } from './team-plan.js';

const path = '/orbit/compare';
const limit = 131072;
const responseLimit = 8*1024*1024;
const fields = {
  list:[], start:['plan','confirmed','sourceRevision'], cancel:['id'], choose:['id','variantId','revision'],
};
const publicCodes = new Set([
  'invalid','invalid_plan','forbidden','stale','stale_revision','invalid_choice','already_chosen',
  'inactive','stale_id','id_conflict','unavailable','busy','history_full','history_unavailable',
  'source_unavailable','worktree_failed',
]);
function invalid(code='invalid') {
  throw Object.assign(Error('Invalid comparison request'),{code});
}

export function parseCompareRequest(raw,maxConcurrency=4) {
  if (typeof raw!=='string' || Buffer.byteLength(raw)>limit) invalid();
  let input, keys=0;
  try {
    input=JSON.parse(raw,(_,value)=>{
      if (value && typeof value==='object' && !Array.isArray(value)) keys+=Object.keys(value).length;
      return value;
    });
  } catch { invalid(); }
  // JSON.parse folds duplicate names before visiting them. Count fields on
  // the wire as well, including escaped spellings of the consent flag.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1!==keys) invalid();
  if (!input || typeof input!=='object' || Array.isArray(input) || !Object.hasOwn(input,'action') ||
      typeof input.action!=='string' || !Object.hasOwn(fields,input.action)) invalid();
  const names=fields[input.action];
  if (Object.keys(input).length!==names.length+1 || !names.every(k=>Object.hasOwn(input,k))) invalid();
  if (names.includes('id') && (typeof input.id!=='string' || !/^[a-f0-9]{32}$/.test(input.id))) invalid();
  if (input.action==='choose' && (typeof input.variantId!=='string' || !/^[a-d]$/.test(input.variantId) ||
      !Number.isSafeInteger(input.revision) || input.revision<0)) invalid();
  if (input.action==='start') {
    if (input.confirmed!==true || typeof input.sourceRevision!=='string' || !/^[a-f0-9]{32}$/.test(input.sourceRevision)) invalid();
    try { input.plan=validateComparison(input.plan,maxConcurrency); }
    catch { invalid('invalid_plan'); }
  }
  return input;
}

async function body(req,maxConcurrency) {
  const {'content-type':type,'content-length':length}=req.headers;
  if (typeof type!=='string' || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(type) ||
      req.headers['content-encoding']!==undefined ||
      (length!==undefined && (!/^\d+$/.test(length) || Number(length)>limit))) invalid();
  const chunks=[];
  let size=0;
  // Keep the socket writable if a streamed upload exceeds the byte limit.
  for await (const chunk of req.iterator?.({destroyOnReturn:false}) ?? req) {
    const bytes=typeof chunk==='string'?Buffer.from(chunk):chunk;
    if ((size+=bytes.length)>limit) invalid();
    if (bytes.length) chunks.push(bytes);
  }
  if (length!==undefined && Number(length)!==size) invalid();
  let raw;
  try { raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)); }
  catch { invalid(); }
  return parseCompareRequest(raw,maxConcurrency);
}

// The live owner view can include changed paths and review summaries, but
// never the plan's file allowlist, briefs, focus, raw messages or handoffs.
function pick(value,keys) {
  const result={};
  for (const key of keys) {
    if (!Object.hasOwn(value,key)) continue;
    const item=value[key];
    if (item===undefined) continue;
    if (item!==null && !['string','number','boolean'].includes(typeof item)) throw Error();
    if (key==='code' && (typeof item!=='string' || !/^[a-z_]{1,32}$/.test(item))) continue;
    if ((key==='issueSummary' || key==='reason') && (typeof item!=='string' || item.length>500)) throw Error();
    result[key]=item;
  }
  return result;
}
function list(items,max,map) {
  if (!Array.isArray(items) || items.length>max) throw Error();
  return items.map(map);
}
function stage(value) {
  const result=pick(value,['role','status','requests','sessionId','inputTokens','outputTokens']);
  if (result.sessionId!==undefined && (typeof result.sessionId!=='string' ||
      !/^session-orbit-[a-f0-9]{32}-(?:worker|review)$/.test(result.sessionId) ||
      result.sessionId.endsWith('-review')!==(result.role==='reviewer'))) throw Error();
  return result;
}
function variant(value) {
  const result=pick(value,['id','name','mode','status','code','requests','startedAt','finishedAt',
    'tree','branch','added','removed','issueSummary']);
  result.stages=list(value.stages,4,stage);
  if (value.files!==undefined) result.files=list(value.files,16,file=>{
    if (!isTeamFile(file)) throw Error();
    return file;
  });
  if (value.evidence) result.evidence=pick(value.evidence,['status','passed','failed','stale','checks']);
  return result;
}
function comparison(value) {
  const result=pick(value,['id','sourceId','title','check','review','revision','status','code','createdAt',
    'updatedAt','deadline','finishedAt','requestLimit','requests','minutes','concurrency','base',
    'recommended','reason','winner','historical']);
  result.variants=list(value.variants,4,variant);
  if (value.judge) result.judge=stage(value.judge);
  return result;
}
function snapshot(value) {
  if (!value || Object.hasOwn(value,'error') || typeof value.busy!=='boolean' ||
      typeof value.historyUnavailable!=='boolean' || !Number.isInteger(value.concurrency) ||
      value.concurrency<1 || value.concurrency>4) throw Error();
  return {...pick(value,['busy','historyUnavailable','historyFull','concurrency']),
    comparisons:list(value.comparisons,32,comparison),sources:list(value.sources,4096,({id,route,revision})=>{
      if (typeof id!=='string' || !id.length || id.length>256 || !['account','api-key'].includes(route) ||
          typeof revision!=='string' || !/^[a-f0-9]{32}$/.test(revision)) throw Error();
      return {id,route,revision};
    }),
    checks:list(value.checks,4,check=>pick(check,['id','label','command']))};
}

export function compareRoute(handle,maxConcurrency=4) {
  return {kind:'exact',path,auth:'required',async handler(req,res,peer) {
    const admitted=()=>{
      try {
        return peer?.principal?.kind==='owner' && peer.signal?.aborted===false &&
          !req.aborted && !req.socket?.destroyed && !res.destroyed && !res.writableEnded;
      } catch { return false; }
    };
    function send(status,json) {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
      res.end(json);
    }
    const reject=(status,error)=>send(status,JSON.stringify({error}));
    const forbidden=()=>reject(403,'forbidden');
    const {host,origin,'sec-fetch-site':site}=req.headers;
    if (!admitted() || req.url!==path || typeof host!=='string' || !host ||
        !['https://'+host,'http://'+host].includes(origin) ||
        (site!==undefined && site!=='same-origin') || req.headers['x-orbit-compare']!=='1' ||
        ['host','origin','content-type','content-length','sec-fetch-site','x-orbit-compare']
          .some(k=>req.headersDistinct?.[k]?.length>1)) return forbidden();
    if (req.method!=='POST') return reject(405,'unsupported');
    try {
      const request=await body(req,maxConcurrency);
      if (!admitted()) return forbidden();
      const result=await handle(request,peer,admitted);
      if (!admitted()) return forbidden();
      const json=JSON.stringify(snapshot(result));
      if (Buffer.byteLength(json)>responseLimit) throw Error();
      if (!admitted()) return forbidden();
      send(200,json);
    } catch (error) {
      let code='failed';
      try {
        const candidate=error?.code;
        if (publicCodes.has(candidate)) code=candidate;
      } catch {}
      if (!admitted()) return forbidden();
      reject(code==='invalid' || code==='invalid_plan'?400:code==='forbidden'?403:409,code);
    }
  }};
}
