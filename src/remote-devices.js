import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';

// Device Hub 0.4.0-rc.1 assigns UUIDv8s on recognition. Never infer recognition
// from the ID alone. A directory snapshot also contains provisional logins.
const limit = 24;
const id = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const names = new Map([['phone','Phone browser'],['desktop','Desktop browser'],
  ['browser','Browser'],['unknown','Browser']]);
const record = z.object({
  id, name:z.enum([...new Set(names.values())]),
  lastSeenAt:z.number().int().positive().max(8640000000000000),
});
const spec = defineDomain({
  name:'orbit_devices', version:1, tables:{},
  global:{schema:z.object({devices:z.array(record).max(limit)}),initial:{devices:[]}},
});
const owner = peer => peer?.principal?.kind === 'owner' && !peer.signal?.aborted;

export async function openDeviceHistory(ctx) {
  const hub = ctx.deviceHub;
  let domain, rows;
  try {
    domain = await ctx.storageDomain.open(spec);
    rows = spec.global.schema.parse(domain.global.get()).devices;
  } catch {
    // A damaged history must not prevent the rest of the dashboard loading.
    await domain?.close();
    ctx.logger?.warn('Previously seen devices are unavailable.');
    return {previous:()=>[]};
  }
  let writing, next, closed = false;
  const browsers = new Map();

  async function publish() {
    while (next) {
      const devices = next;
      next = undefined;
      try {
        await domain.global.set({devices});
      } catch {
        // Keep the in-memory exclusions and retry on the next observation.
        ctx.logger?.warn('Could not save previously seen devices.');
      }
    }
    writing = undefined;
  }

  function seen(deviceId,name) {
    const row = {id:deviceId,name,lastSeenAt:Date.now()};
    rows = [row,...rows.filter(item=>item.id !== deviceId)].slice(0,limit);
    next = rows;
    writing ??= Promise.resolve().then(publish);
  }

  // The lifecycle feed carries peer IDs but no principals. Match only the
  // already admitted interactive owner, without reading the request or socket.
  const stopAdmission = ctx.on('webserver/upgrade', (_request,_socket,_head,peer,proceed)=>{
    if (owner(peer) && peer.interactions === 'answer' && !browsers.has(peer.id)) {
      const key = peer.id;
      const forget = ()=>browsers.delete(key);
      peer.signal.addEventListener('abort',forget,{once:true});
      browsers.set(key,{peer,forget});
    }
    return proceed();
  });
  const stopHistory = hub.observeLifecycle(event=>{
    const browser = browsers.get(event.peerId);
    if (!browser || closed) return;
    if (event.type === 'unbound') {
      browser.peer.signal.removeEventListener('abort',browser.forget);
      browsers.delete(event.peerId);
      if (browser.deviceId === event.deviceId) seen(event.deviceId,browser.name);
      return;
    }
    if (event.type !== 'identified' || !id.safeParse(event.deviceId).success ||
        !owner(browser.peer) || !hub.hasPresence(browser.peer)) return;
    const device = hub.lookup(browser.peer);
    const name = names.get(device?.kind);
    if (!name || device.id !== event.deviceId ||
        !device.states.some(state=>state.source === 'dsh/gateway' && state.status === 'live')) return;
    browser.deviceId = device.id;
    browser.name = name;
    seen(device.id,name);
  });

  ctx.effect(()=>async ()=>{
    closed = true;
    stopAdmission();
    stopHistory();
    for (const {peer,forget} of browsers.values()) peer.signal.removeEventListener('abort',forget);
    browsers.clear();
    await writing;
    await domain.close();
  });

  return {
    previous(peer) {
      if (closed || !owner(peer)) return [];
      const current = hub.lookup(peer)?.id;
      // Leave all retained rows (even offline and signed-out rows) to the Hub.
      return rows.filter(row=>row.id !== current && !hub.get(row.id)).map(row=>({...row}));
    },
  };
}
