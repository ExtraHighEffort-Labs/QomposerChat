// Offline WebSocket replay. Use the stock Host dispatch and browser factories
// in memory. Only the service registry, peer policy and session data are fixtures.
import assert from 'node:assert/strict';
import { EventEmitter, on, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { harness } from '../scripts/harness.js';
import { outlineMux } from '../scripts/outline-mux.js';

assert.equal(process.env.DSH_PRO_OFFLINE, '1');
const root = harness().root;
const require = createRequire(join(root, 'package.json'));
const WebSocket = require('ws');
const pkg = 'node_modules/@deepseek-ai/';
const gateway = pkg + 'dsh-api-gateway/lib/', controller = pkg + 'dsh-api-session-controller/lib/';
const read = file => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');
const uri = file => pathToFileURL(join(root, file)).href;
const codec = readFileSync(new URL('../src/outline-wire.js', import.meta.url),'utf8').replaceAll('\r\n','\n');
const output = new Map(outlineMux(read, codec));
const { TYPERT } = await import(uri(controller + 'typert.host.js'));
const descriptor = TYPERT.invocations.find(d => d.namespace === 'session' && d.method === 'control');
assert.equal(descriptor.mode, 'stream');
const { SessionProjectionRegistry } = await import(uri(pkg + 'dsh-session-projection/lib/index.js'));
const definitions = [];
for (const name of ['turn-outline', 'stats']) {
  const plugin = await import(uri(pkg + 'dsh-session-' + name + '/lib/index.js'));
  await plugin.apply({sessionProjections:{register(def) { definitions.push(def); }}});
}

async function expose(file, names, patched = false) {
  const url = uri(file) + (patched ? '#candidate' : '#baseline');
  const source = (patched ? output.get(file) : read(file)) + '\nexport { ' + names + ' };';
  const hook = registerHooks({load(id, ctx, next) {
    return id === url ? {format:'module', source, shortCircuit:true} : next(id,ctx);
  }});
  try { return await import(url); } finally { hook.deregister(); }
}
const { SessionController, SessionControlController, resolveSessionResource } =
  await expose(controller + 'index.js','SessionControlController, resolveSessionResource');
const symbols = 'RemoteStreamMuxServer, DEFAULT_STREAM_INBOX_BYTES, DEFAULT_STREAM_OUTBOX_BYTES, rpcError';
const hosts = [await expose(gateway+'index.js',symbols), await expose(gateway+'index.js',symbols,true)];

// The client store ships inside the bootstrap bundle. Load its actual notifier.
const map = JSON.parse(read(pkg + 'dsh-web-frontend/dist/assets/index-BhM5BQUM.js.map'));
const store = map.sourcesContent[map.sources.findIndex(f => f.endsWith('/client/store/lib/index.js'))];
const notifySubscribers = Function('return ' + store.match(/function notifySubscribers[\s\S]+?\n\}/)[0])();
function browser(source, names, api) {
  let result;
  const window = {__ModuleLoader__:{load({factory}) {
    result = factory(name => name.endsWith('gateway/client') ? api :
      name.endsWith('dsh-client-store') ? {notifySubscribers} : require(name));
  }}};
  Function('window',source.replace('return module.exports}});',
    'return {...module.exports,' + names + '}}});'))(window);
  return result;
}
const clients = [false,true].map(patched => {
  const file = gateway + 'client.browser.js';
  const api = browser(patched ? output.get(file) : read(file),'RemoteStreamMuxClient');
  return {...api, ...browser(read(controller+'client.js'),'SessionManager,createSessionControlStream',api)};
});
export const id = 'd0109ff0-99cc-4f85-88cd-000000000001';
const other = 'd0109ff0-99cc-4f85-88cd-000000000002';

function turns(count, from, mixed, repeated) {
  let seed = from + 1;
  function text(length) {
    if (repeated) return 'a'.repeat(length);
    let result = '';
    while (length--) {
      seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
      result += ' abcdefghijklmnopqrstuvwxyz0123456789'[(seed >>> 16) % 37];
    }
    return result;
  }
  const events = [];
  for (let turn = from + 1; turn <= from + count; turn++) {
    events.push({type:'turn/start',data:{turn}},
      {type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:text(48)}]}});
    if (mixed) events.push({type:'step/start',data:{turn,step:1}});
    events.push({type:'assistant/message',data:{turn,step:1,stream:[],
      message:{content:[{type:'text',text:text(112)}]}}});
    if (mixed) events.push({type:'step/end',data:{turn,step:1}});
    events.push({type:'turn/end',data:{turn}});
  }
  return events;
}

export async function replay({prior=256, peers=1, host=true, client=true, mixed=false,
  compression=true, repeated=false, deny=false, limited=false, backlog} = {}, check) {
  const native = hosts[Number(host)], web = clients[Number(client)];
  const expected = [], sessions = [], sockets = [], readers = [];
  const defs = mixed ? definitions : definitions.slice(0,1);
  const registry = Object.assign(Object.create(SessionProjectionRegistry.prototype), {
    listeners:new Set(), eventListeners:new Set(),
    viewCells:new Map(defs.map(def => [def.key,{refs:1,def,cells:new WeakMap()}])),
    onEventChanged(fn) { this.eventListeners.add(fn); },
  });
  registry.onEventChanged((session,changes,seq) =>
    expected.push({type:'projection',sessionId:session.id,seq,changes}));
  const ctx = {
    sessionProjections:registry, sessions:{list:()=>sessions}, effect:f=>f(),
    remoteAccess:{
      allows:resource=>!limited || resource.id === id,
      decide:()=>deny ? {kind:'deny',reason:'resource-invalid'} : {kind:'allow'},
    },
    typert:{local:new Map([['session/control',descriptor]]),
      resources:{entries:()=>[{kind:'session',resolve:resolveSessionResource}]}},
    get:name=>name==='sessionController' ? service : undefined, extend:()=>ctx,
  };
  const controlState = new SessionControlController(ctx);
  const service = {ctx,controlState,control:SessionController.prototype.control};
  service.typertRemote = {service,serviceKey:'sessionController',namespace:'session'};
  const dispatch = Object.create(native.TypertGatewayService.prototype, {ctx:{value:ctx}});
  function addSession(sessionId) {
    let number = 0;
    const entries = new Map(defs.map(d=>[d.key,{value:d.init(),meta:{}}]));
    const view = {seq:0,getState:key=>entries.get(key)};
    const session = {id:sessionId,readonlyView:()=>view,get seq(){return view.seq;}};
    sessions.push(session);
    function emit(count, publish=true) {
      for (const event of turns(count,number,mixed,repeated)) {
        const ev = {...event,time:1700000000000 + view.seq * 10,seq:view.seq++};
        for (const def of defs) {
          const row = entries.get(def.key);
          row.value = def.apply(row.value,ev);
        }
        if (publish) registry.publishView(session,ev);
      }
      number += count;
    }
    emit(prior,false);
    for (const def of defs) {
      const state = entries.get(def.key).value;
      registry.viewCells.get(def.key).cells.set(view,{previousState:state,views:[undefined,def.wire.view(state)]});
    }
    return emit;
  }
  const emit = addSession(id), hidden = limited ? addSession(other) : undefined;
  const mux = new native.RemoteStreamMuxServer((endpoint,payload,inbox,peer,abort,window) =>
    dispatch.openWireStream(endpoint,payload,inbox,peer,abort.signal,abort,window), native.rpcError,
  {heartbeatIntervalMs:30000, streamInboxBytes:native.DEFAULT_STREAM_INBOX_BYTES,
    streamOutboxBytes:backlog ?? native.DEFAULT_STREAM_OUTBOX_BYTES,compression});
  const server = createServer();
  server.on('upgrade',(req,socket,head)=>{
    sockets.push(socket);
    mux.handleUpgrade(req,socket,head,{ctx,principal:{kind:'reader'},signal:new AbortController().signal});
  });
  const bytes = ()=>sockets.reduce((n,s)=>n+s.bytesWritten,0);
  async function connect() {
    const raw = [], failures = [], bus = new EventEmitter();
    const frames = on(bus,'frame',{signal:AbortSignal.timeout(15000)});
    const sink = {raw,failures,next:async()=> (await frames.next()).value[0]};
    const carrier = new web.RemoteStreamMuxClient(path=>{
      assert.equal(path,'/api/remote.mux');
      const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + path);
      sink.ws = ws;
      const deliver = ws.emit;
      ws.emit = function(type,...args) {
        if (type === 'message') {
          raw.push(args[0]);
          if (sink.drop) { sink.drop = false; return true; }
        }
        return deliver.call(this,type,...args);
      };
      return ws;
    });
    const remote = {
      session:{control:signal=>carrier.open('session/control',{args:{}},signal),
        list:async()=>({ok:true,value:{items:[]}})},
      $stream:options=>new web.RemoteStream({generation:{getSnapshot:()=>1}},options),
    };
    const manager = new web.SessionManager(remote);
    const stream = web.createSessionControlStream(remote,{
      accept(frame) { manager.handleControlFrame(frame); bus.emit('frame',frame); },
      failed:error=>bus.emit('error',error), carrierFailed:error=>failures.push(error.code),
    });
    readers.push(Object.assign(sink,{manager,stream,carrier,frames}));
    carrier.start();
    stream.start();
    return sink;
  }
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    await Promise.all(Array.from({length:peers},connect));
    if (check) return await check({readers,emit,hidden,expected,connect,controlState});
    for (const reader of readers) {
      const first = await reader.next();
      assert.equal(first.type,'baseline');
      assert.equal(first.value.projections[id].values.turnOutline.length,prior);
      assert.equal(reader.ws.extensions.includes('permessage-deflate'),compression);
    }
    await tick();
    const openingBytes = bytes(), start = performance.now(), cpu = process.cpuUsage();
    emit(12);
    const received = await Promise.all(readers.map(async r=>{
      const items = [];
      for (let i=0;i<expected.length;i++) items.push(await r.next());
      return items;
    }));
    await tick();
    const ms = performance.now()-start, usage=process.cpuUsage(cpu), wireBytes=bytes()-openingBytes;
    for (const [i,r] of readers.entries()) {
      assert.deepEqual(received[i],expected);
      assert.deepEqual(r.manager.projectionValues(id),registry.getProjections(sessions[0]).values);
      assert.deepEqual(r.failures,[]);
    }
    const raw = readers.flatMap(r=>r.raw.slice(1));
    assert.equal(raw.length,expected.length*peers);
    return {ms,cpuMs:(usage.user+usage.system)/1000,openingBytes,wireBytes,frames:raw.length,
      plainBytes:raw.reduce((n,b)=>n+b.length,0),
      deltas:raw.filter(b=>JSON.parse(b).value.type==='orbit-outline-v1').length};
  } finally {
    await Promise.all(readers.map(async r=>{
      await r.stream.dispose();
      await r.carrier.close();
      await r.frames.return();
    }));
    await mux.close();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(controlState.streams.size,0);
  }
}

export async function benchmark(report = row=>console.log(JSON.stringify(row))) {
  for (const cfg of [{prior:12},{prior:128},{prior:160},{prior:256},{prior:600,peers:3},
    {prior:256,mixed:true},{prior:256,compression:false},{prior:256,repeated:true}]) {
    const samples = [];
    for (const round of [-1,0,1,2]) {
      for (const candidate of round%2 ? [true,false] : [false,true]) {
        const metrics = await replay({...cfg,host:candidate,client:candidate});
        if (round >= 0) samples.push({candidate,round,...metrics});
      }
    }
    report({cfg,samples});
  }
}
if (process.argv[1]===fileURLToPath(import.meta.url)) await benchmark();
