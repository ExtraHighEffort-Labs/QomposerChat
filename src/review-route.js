// Only the owner dashboard can name a session. Demo targets have a strict
// grammar. Patch text, provider choices and commands are never inputs.
import { demoSettings } from './demo-target.js';

const path = '/orbit/review';
const demoScope=['sessionId','turn','revision'];
const fields = {
  list:[], projects:[], settings:['sessionId'],
  save:['sessionId','revision','preset','include','timeoutMs'],
  show:['sessionId','turn'],
  preview:['sessionId','turn','revision','hunks'],
  undo:['sessionId','turn','revision','hunks','ticket'],
  fix:['sessionId','turn','revision','comments','requestLimit','minutes'],
  demoInspect:[...demoScope,'load'],
  demoSave:[...demoScope,'configuration','mode','target','routes','viewports','timeoutMs'],
  demoCapture:[...demoScope,'configuration'],
};
const clean = (s,n) => typeof s==='string' && s.length>0 && s.length<=n &&
  s.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s);
const number = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;
const hex = (s,n) => typeof s==='string' && s.length===n && /^[a-f0-9]+$/.test(s);
const object = value => value && Object.getPrototypeOf(value)===Object.prototype;
const invalid = () => { throw Object.assign(Error('Invalid request'),{code:'invalid'}); };

export function parseReviewRequest(raw) {
  let input;
  try { input=JSON.parse(raw); } catch { invalid(); }
  if (!object(input) || typeof input.action!=='string' || !Object.hasOwn(fields,input.action)) invalid();
  const names=fields[input.action];
  if (Object.keys(input).length!==names.length+1 || !names.every(k=>Object.hasOwn(input,k))) invalid();
  if (names.includes('sessionId') && (!clean(input.sessionId,256) || /\s/.test(input.sessionId))) invalid();
  if (names.includes('turn') && !number(input.turn,0,Number.MAX_SAFE_INTEGER)) invalid();
  if (names.includes('revision') && !hex(input.revision,64)) invalid();
  if (input.action.startsWith('demo') && !input.turn) invalid();
  if (names.includes('configuration') && !hex(input.configuration,64)) invalid();
  if (input.action==='demoInspect' && typeof input.load!=='boolean') invalid();
  if (input.action==='demoSave') demoSettings(input);
  if (names.includes('hunks')) {
    const {hunks}=input;
    if (!Array.isArray(hunks) || !number(hunks.length,1,1024) || !hunks.every(h=>hex(h,32)) ||
        new Set(hunks).size!==hunks.length) invalid();
    if (input.action==='undo' && !hex(input.ticket,48)) invalid();
  }
  if (input.action==='save' && (!['off','node-test','npm-test','pytest','package-json'].includes(input.preset) ||
      !number(input.timeoutMs,1,120000) || !Array.isArray(input.include) ||
      !number(input.include.length,1,16) || !input.include.every(glob=>clean(glob,256)))) invalid();
  let keys=names.length+1;
  if (input.action==='fix') {
    const {comments,requestLimit,minutes}=input;
    if (!number(requestLimit,3,50) || !number(minutes,1,60) ||
        !Array.isArray(comments) || !number(comments.length,1,12)) invalid();
    let length=0;
    const anchors=new Set();
    for (const c of comments) {
      if (!object(c) || Object.keys(c).length!==3 || !hex(c.hunkId,32) || !number(c.lineIndex,0,40000) ||
          !clean(c.text,500) || !c.text.trim() || (length+=c.text.length)>2400) invalid();
      anchors.add(c.hunkId+'/'+c.lineIndex);
      keys+=3;
    }
    if (anchors.size!==comments.length) invalid();
  }
  // JSON.parse accepts duplicate field names. Count all keys on the wire.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1!==keys) invalid();
  return input;
}

async function body(req) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??'') ||
      req.headers['content-encoding']) invalid();
  const chunks=[];
  let length=0;
  for await (const chunk of req) {
    if ((length+=chunk.length)>49152) invalid();
    chunks.push(chunk);
  }
  let raw;
  try { raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)); } catch { invalid(); }
  return parseReviewRequest(raw);
}

export function reviewRoute(handle) {
  return {kind:'exact',path,auth:'required',async handler(req,res,peer) {
    const send=(status,value)=>{
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(value));
    };
    const admitted=()=>peer?.principal?.kind==='owner' && !peer.signal?.aborted &&
      !req.aborted && !res.destroyed && !res.writableEnded;
    const {host,origin,'sec-fetch-site':site}=req.headers;
    if (!admitted() || req.url!==path || !host || !['https://'+host,'http://'+host].includes(origin) ||
        (site!==undefined && site!=='same-origin') || req.headers['x-orbit-review']!=='1')
      return send(403,{error:'forbidden'});
    if (req.method!=='POST') return send(405,{error:'unsupported'});
    try {
      const data=await body(req);
      if (!admitted()) return send(403,{error:'forbidden'});
      const disconnect=new AbortController();
      const abort=()=>disconnect.abort();
      res.once?.('close',abort);
      let result;
      try { result=await handle(data,peer,admitted,disconnect.signal); }
      finally { res.off?.('close',abort); }
      if (!admitted()) return send(403,{error:'forbidden'});
      send(200,result);
    } catch (error) {
      const code=error?.code==='worktree_failed' ? 'stale' :
        ['invalid','stale','forbidden','busy','unavailable','expired','incomplete','limit','locked','conflict','timeout'].includes(error?.code)
        ? error.code : 'failed';
      send(code==='invalid'?400:code==='forbidden'?403:409,{error:code});
    }
  }};
}
