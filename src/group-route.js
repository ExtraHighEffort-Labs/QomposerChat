import { createHash } from 'node:crypto';
import { validHandle } from './group-handles.js';

const path = '/orbit/group';
const bodyLimit = 24576;
const details = ['handle', 'name', 'role', 'model', 'provider', 'effort'];
const fields = { snapshot: [], post: ['text'], lead: ['sessionId'], stop: [], add: details, update: ['sessionId', ...details] };
const codes = new Map([
  ['invalid', 400], ['forbidden', 403], ['stale', 409], ['busy', 409], ['duplicate_handle', 409],
  ['no_members', 409], ['unknown_mention', 409], ['routing_changed', 409],
  ['invalid_model', 409], ['delivery_failed', 409], ['relay_limit', 409],
]);
const alias = { handle_taken:'duplicate_handle', model_unavailable:'invalid_model', invalid_request:'invalid',
  unknown_member:'stale', source_unavailable:'stale' };
const reject = () => { throw Object.assign(Error('Invalid group request'), { code: 'invalid' }); };
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value);
const value = (s,n) => typeof s === 'string' && s.length <= n && s.trim() === s && !!s && s.isWellFormed()
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);

export function parseGroupRequest(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > bodyLimit) reject();
  let input;
  try { input = JSON.parse(raw); } catch { reject(); }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.action !== 'string' || !Object.hasOwn(fields,input.action) || !id(input.workspaceId)) reject();
  const keys = [...fields[input.action]];
  if (['lead','post'].includes(input.action) && Object.hasOwn(input,'routing')) {
    if (typeof input.routing!=='string' || !/^[a-f0-9]{64}$/.test(input.routing)) reject();
    keys.push('routing');
  }
  // Requests are flat. Counting colons outside strings catches duplicate keys,
  // including escaped spellings which JSON.parse would silently overwrite.
  if (Object.keys(input).length !== keys.length + 2 || !keys.every(k=>Object.hasOwn(input,k)) ||
      raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length !== keys.length + 3) reject();
  if (input.action === 'lead' && !id(input.sessionId)) reject();
  if (input.action === 'post') {
    if (typeof input.text !== 'string' || !input.text.trim() || !input.text.isWellFormed() ||
        Buffer.byteLength(input.text)>16384 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input.text)) reject();
    input.text = input.text.trim();
  }
  if (input.action === 'add' || input.action === 'update') {
    if (input.action === 'update' && !id(input.sessionId)) reject();
    if (!validHandle(input.handle) || ['system','you'].includes(input.handle.toLowerCase())) reject();
    for (const key of details.slice(1)) {
      const max = key==='name' || key==='role' ? 80 : key==='effort' ? 32 : 128;
      if (input[key]!==null && !value(input[key],max)) reject();
    }
    if (!!input.model !== !!input.provider) reject();
  }
  return input;
}

async function body(req) {
  const { 'content-type': type, 'content-length': length } = req.headers;
  if (typeof type!=='string' || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(type) ||
      req.headers['content-encoding']!==undefined ||
      (length!==undefined && (!/^\d+$/.test(length) || Number(length)>bodyLimit))) reject();
  let total=0;
  const parts=[];
  for await (const chunk of req.iterator?.({destroyOnReturn:false}) ?? req) {
    const bytes=Buffer.from(chunk);
    if ((total+=bytes.length)>bodyLimit) reject();
    parts.push(bytes);
  }
  let raw;
  try { raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)); } catch { reject(); }
  return parseGroupRequest(raw);
}

export function groupRoute(handle) {
  return { kind:'exact',path,auth:'required',async handler(req,res,peer) {
    const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff'};
    function send(status, data) {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status,headers);
      res.end(JSON.stringify(data));
    }
    const admitted=()=>peer?.principal?.kind==='owner' && !peer.signal?.aborted && !req.aborted &&
      !res.destroyed && !res.writableEnded;
    const forbidden=()=>send(403,{error:'forbidden'});
    const {host,origin,'sec-fetch-site':site}=req.headers;
    if (!admitted() || req.url!==path || !host || !['https://'+host,'http://'+host].includes(origin) ||
        (site!==undefined && site!=='same-origin') || req.headers['x-orbit-group']!=='1' ||
        ['host','origin','content-type','content-length','sec-fetch-site','x-orbit-group','if-none-match']
          .some(k=>req.headersDistinct?.[k]?.length>1)) return forbidden();
    if (req.method!=='POST') return send(405,{error:'unsupported'});
    try {
      const request=await body(req);
      if (!admitted()) return forbidden();
      const result=await handle(request,admitted);
      if (!admitted()) return forbidden();
      if (request.action==='snapshot') {
        // A conditional POST with a matching validator has no body (204).
        // Include live status as well as durable revision in the comparison.
        const tag='"'+createHash('sha256').update(JSON.stringify(result)).digest('hex')+'"';
        headers.ETag=tag;
        if (req.headers['if-none-match']===tag) return send(204);
      }
      send(200,result);
    } catch (error) {
      if (!admitted()) return forbidden();
      const code=Object.hasOwn(alias,error?.code) ? alias[error.code] : error?.code;
      send(codes.get(code)??409,{error:codes.has(code)?code:'unavailable'});
    }
  }};
}
