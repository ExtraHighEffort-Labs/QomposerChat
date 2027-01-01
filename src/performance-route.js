const path = '/orbit/performance';
const owner = peer => peer?.principal?.kind === 'owner' && !peer.signal?.aborted;

// The native web host authenticates each request. The recorder exposes only
// a bounded, process-local summary and accepts no project or session input.
export function installPerformanceRoute(ctx, recorder, features) {
  ctx.inject(['webServer'], web => {
    web.effect(() => web.webServer.register({
      kind:'exact', path, auth:'required',
      handler(req,res,peer) {
        if (res.destroyed || res.writableEnded) return;
        function send(status,body) {
          const json = JSON.stringify(body);
          res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',
            'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
          res.end(json);
        }
        const reject = code => send(code,{error:'unavailable'});
        const {host,origin,'sec-fetch-site':site} = req.headers;
        if (!owner(peer) || req.aborted || req.url !== path ||
            (site !== undefined && site !== 'same-origin') ||
            (origin !== undefined && (!host || !['https://'+host,'http://'+host].includes(origin)))) return reject(403);
        if (req.method !== 'GET') return reject(405);
        try {
          const adaptive = !!features.DSH_PRO_ADAPTIVE;
          send(200,{adaptive,escalate:adaptive && !!features.DSH_PRO_ESCALATE,...recorder.snapshot()});
        } catch { reject(503); }
      },
    }));
    web.on('webserver/index-inject',(table,peer) => {
      if (!owner(peer)) return;
      let html = '<meta name="orbit-performance" content="on">';
      if (!features.DSH_PRO_REMOTE) {
        const mount = web.get('webApp')?.getAdvertisedUrl();
        const root = mount ? new URL(mount).pathname : '/';
        html += '<meta name="orbit-root" content="'+root.replaceAll('&','&amp;').replaceAll('"','&quot;')+'">';
      }
      table.push({kind:'html',placement:'head',html});
    });
  });
}
