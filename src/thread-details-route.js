const path = '/orbit/thread-details';
const limit = 4096;
const publicCodes = new Set(['invalid','forbidden','unavailable']);

function invalid() {
  throw Object.assign(Error('Invalid thread details request'),{code:'invalid'});
}
const id = value => typeof value==='string' && value.length>0 && value.length<=256 &&
  value.isWellFormed() && !/[\s\p{Cc}\p{Cf}]/u.test(value);

export function parseThreadDetailsRequest(raw) {
  if (typeof raw!=='string' || Buffer.byteLength(raw)>limit) invalid();
  let input;
  try { input=JSON.parse(raw); } catch { invalid(); }
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length!==3 ||
      !['action','sessionId','workspaceId'].every(key=>Object.hasOwn(input,key)) ||
      input.action!=='read' || !id(input.sessionId) || (input.workspaceId!==null && !id(input.workspaceId))) invalid();
  // Every colon outside a string introduces a field. JSON.parse folds
  // duplicate names, including escaped spellings, before they can be seen.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1!==3) invalid();
  return input;
}

async function body(req) {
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
  return parseThreadDetailsRequest(raw);
}

export function threadDetailsRoute(handle) {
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
        (site!==undefined && site!=='same-origin') || req.headers['x-orbit-details']!=='1' ||
        ['host','origin','content-type','sec-fetch-site','x-orbit-details'].some(k=>req.headersDistinct?.[k]?.length>1))
      return forbidden();
    if (req.method!=='POST') return send(405,{error:'unsupported'});
    // A closed tab stops waiting. Shared work keeps its own deadline.
    const closed=new AbortController();
    const close=()=>closed.abort();
    res.once?.('close',close);
    try {
      const request=await body(req);
      if (!admitted()) return forbidden();
      const signal=peer.signal ? AbortSignal.any([peer.signal,closed.signal]) : closed.signal;
      const result=await handle(request,admitted,signal);
      if (!admitted()) return forbidden();
      send(200,result);
    } catch (error) {
      if (!admitted()) return forbidden();
      let code='failed';
      try {
        const candidate=error?.code;
        if (publicCodes.has(candidate)) code=candidate;
      } catch {}
      send(code==='invalid'?400:code==='forbidden'?403:409,{error:code});
    } finally { res.off?.('close',close); }
  }};
}
