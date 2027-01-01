import { hash } from 'node:crypto';

// The native web server checks host trust and authenticates the Peer first.
// Only the owner's same-origin dashboard may admit a run. The client never
// supplies a directory, provider, command, permission mode or reviewer prompt.
const startFields = new Set(['action','id','sourceId','task','review','requestLimit','minutes']);
const visibleErrors = new Set(['id_conflict','stale_id','queue_full','history_full','source_unavailable',
  'invalid_task','invalid_review','invalid_request_limit','invalid_minutes','invalid_id','invalid_source']);
const invalid = () => { throw Error('Invalid request'); };

export function agentConcurrency(value) {
  if (value === undefined) return 2;
  if (!/^[1-4]$/.test(value)) throw Error('DSH_PRO_AGENT_CONCURRENCY must be 1, 2, 3 or 4');
  return Number(value);
}

async function input(req) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
      req.headers['content-encoding']) invalid();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 24576) invalid();
    chunks.push(chunk);
  }
  const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id)) invalid();
  if (data.action === 'cancel' && Object.keys(data).length === 2) return data;
  if (data.action !== 'start' || !Object.keys(data).every(key => startFields.has(key)) ||
      typeof data.sourceId !== 'string' || !data.sourceId || data.sourceId.length > 256 ||
      typeof data.task !== 'string' || data.task.length > 4000 || !data.task.trim() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(data.task) || !data.task.isWellFormed()) invalid();
  return data;
}

export function agentRoute({ snapshot, start, cancel }) {
  return {
    kind:'exact', path:'/orbit/agents', auth:'required',
    async handler(req,res,peer) {
      const admitted = () => peer?.principal?.kind === 'owner' && !peer.signal?.aborted && !req.aborted;
      function send(status,value) {
        if (res.destroyed || res.writableEnded) return;
        const json = JSON.stringify(value);
        const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
        if (status === 200) {
          if (!admitted()) return forbidden();
          // Validate the complete current representation, including source
          // eligibility and team attention. Never retain a dashboard on the host.
          headers.ETag = '"' + hash('sha256',json,'base64url') + '"';
          if (req.method === 'GET' && req.headers['if-none-match'] === headers.ETag) status = 304;
        }
        if (status !== 304) headers['Content-Type'] = 'application/json; charset=utf-8';
        res.writeHead(status,headers);
        res.end(status === 304 ? undefined : json);
      }
      const forbidden = () => send(403,{error:'unavailable'});
      if (!admitted() || req.url !== '/orbit/agents' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return forbidden();
      try {
        if (req.method === 'POST') {
          const {origin,host} = req.headers;
          if (!host || ![ 'https://' + host, 'http://' + host ].includes(origin) ||
              req.headers['x-orbit-agents'] !== '1') return forbidden();
          const {action,...args} = await input(req);
          if (!admitted() || res.destroyed) return forbidden();
          if (action === 'start') start(args);
          else cancel(args.id);
        } else if (req.method !== 'GET') return send(405,{error:'unsupported'});
        send(200,snapshot());
      } catch (error) {
        const code = visibleErrors.has(error?.code) ? error.code : 'invalid_request';
        send(code === 'invalid_request' ? 400 : 409,{error:code});
      }
    },
  };
}
