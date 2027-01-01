const buildId = value => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);

// This endpoint accepts only a choice between already staged local releases.
// All sign-in and device decisions belong to the native web host.
export function remoteRoute({build,busy,status,commit,previous}) {
  let submitting = false;
  return {
    kind:'exact', path:'/orbit/remote', auth:'required',
    async handler(req,res,peer) {
      function send(code,body) {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(code,{'Content-Type':'application/json; charset=utf-8',
          'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        res.end(JSON.stringify(body));
      }
      const reject = code => send(code,{error:'unavailable'});
      const admitted = () => peer?.principal?.kind==='owner' && !peer.signal?.aborted &&
        !req.aborted && !res.destroyed;
      if (!admitted() || req.url !== '/orbit/remote' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return reject(403);
      if (req.method === 'GET') {
        try {
          const state = await status();
          if (!admitted()) return reject(403);
          return send(200,{...state,build,busy:busy(),updating:submitting || state.updating,
            devices:previous(peer)});
        } catch { return reject(503); }
      }
      if (req.method !== 'POST') return reject(405);
      const {host,origin} = req.headers;
      if (!host || !['https://'+host,'http://'+host].includes(origin) ||
          req.headers['x-orbit-remote'] !== '1') return reject(403);
      if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??'') ||
          req.headers['content-encoding']) return reject(400);
      let body;
      try {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          if ((length+=chunk.length)>512) return reject(413);
          chunks.push(chunk);
        }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return reject(400); }
      if (!body || Object.keys(body).length!==3 || !['update','rollback'].includes(body.action) ||
          !buildId(body.target) || !buildId(body.build)) return reject(400);
      if (!admitted()) return reject(403);
      if (submitting || body.build!==build || body.target===build || busy()) return reject(409);
      submitting=true;
      try {
        const state = await status();
        if (!admitted()) return reject(403);
        if (!state.managed || state.updating || busy() ||
            body.target !== (body.action==='update'?state.available:state.rollback)) return reject(409);
        if (!await commit(body)) return reject(409);
        send(202,{accepted:true});
      } catch { reject(503); }
      finally { submitting=false; }
    },
  };
}
