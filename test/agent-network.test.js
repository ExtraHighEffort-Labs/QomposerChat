import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { boardClock } from '../bench/agent-clock.js';
import { agentRoute } from '../src/agent-host.js';
import { createAgentQueue } from '../src/agent-queue.js';
import { agentBoard } from '../src/ui/agent-board.js';

const job = {sourceId:'source',task:'Check dates'};
const ready = {runs:[],sources:[job.sourceId],concurrency:2};
const owner = {principal:{kind:'owner'}};
const tag = '"'+'a'.repeat(43)+'"';
const full = (data=ready)=>Response.json(data,{headers:{etag:tag}});
const unchanged = ()=>new Response(null,{status:304,headers:{etag:tag}});

async function serve(t,handle) {
  const server = createServer(handle);
  await once(server.listen(0,'127.0.0.1'),'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  return 'http://127.0.0.1:'+server.address().port;
}

function transport(value='connected') {
  const listeners = new Set();
  return {getSnapshot:()=>value,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    change(next){value=next;for(const fn of listeners) fn()},listeners};
}

function mount(t,request,online=true,native,clock) {
  const previous = globalThis.window;
  const host = globalThis.window = Object.assign(new EventTarget(),{navigator:{onLine:online}});
  const board = (clock?.agentBoard ?? agentBoard)(request);
  const changes = [];
  board.subscribe(()=>changes.push(board.getSnapshot()));
  const close = board.connect(native);
  t.after(()=>{
    close();
    if (native) assert.equal(native.listeners.size,0);
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  return {board,changes,close,host};
}

test('only an authorized GET of the exact current dashboard can skip its body',async t=>{
  const data = {...ready,runs:[{status:'running',branch:'orbit/☀'}]};
  let peer = owner, reads = 0, cancels = 0;
  const route = agentRoute({snapshot(){reads++;return data},cancel(){cancels++}});
  const origin = await serve(t,(req,res)=>route.handler(req,res,peer));
  const get = etag=>fetch(origin+route.path,{headers:etag?{'If-None-Match':etag}:{}});
  let etag;
  for (const patch of [{},{team:{status:'waiting',deadline:123,approvals:1}},
    {team:undefined,comparing:true},{comparing:false},{historyUnavailable:true},
    {concurrency:3},{sources:[]},{runs:[{status:'completed'}]}]) {
    Object.assign(data,patch);
    const response = await get(etag);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.notEqual(response.headers.get('etag'),etag);
    assert.equal(await response.text(),JSON.stringify(data));
    etag = response.headers.get('etag');
    assert.ok(etag);
    const same = await get(etag);
    assert.equal(same.status,304);
    assert.equal(same.headers.get('etag'),etag);
    assert.equal(same.headers.get('cache-control'),'no-store');
    assert.equal(same.headers.has('content-type'),false);
    assert.equal((await same.arrayBuffer()).byteLength,0);
  }
  assert.equal((await get()).status,200); // legacy client
  const post = await fetch(origin+route.path,{method:'POST',
    headers:{origin,'Content-Type':'application/json','X-Orbit-Agents':'1','If-None-Match':etag},
    body:JSON.stringify({action:'cancel',id:'a'.repeat(32)})});
  assert.equal(post.status,200);
  assert.deepEqual(await post.json(),JSON.parse(JSON.stringify(data)));
  assert.equal(cancels,1);
  peer = {principal:{kind:'member'}};
  const before = reads;
  const denied = await get(etag);
  assert.equal(denied.status,403);
  assert.equal(denied.headers.has('etag'),false);
  assert.equal(reads,before);
});

test('a dropped POST reply reconnects over HTTP without replay and explicit retry keeps its ID',async t=>{
  let starts = 0;
  const queue = createAgentQueue({execute(){starts++}});
  t.after(queue.dispose);
  const ids = [];
  const route = agentRoute({
    start(input){ids.push(input.id);queue.enqueue(input)},
    snapshot:()=>({...ready,runs:queue.list()}),
  });
  const origin = await serve(t,(req,res)=>{
    // Close the actual socket only after the first start was accepted.
    if (req.method==='POST' && !ids.length) res.end = ()=>res.destroy();
    return route.handler(req,res,owner);
  });
  const {board,host} = mount(t,(path,options)=>fetch(origin+path,{
    ...options,headers:{origin,...options.headers},
  }));
  function nextChange() {
    return new Promise(resolve=>{
      const stop = board.subscribe(()=>{stop();resolve(board.getSnapshot())});
    });
  }
  assert.ok((await nextChange()).ready);
  await assert.rejects(board.start(job),/Unconfirmed/);
  assert.equal(ids.length,1);
  host.dispatchEvent(new Event('offline'));
  const recovered = nextChange();
  host.dispatchEvent(new Event('online'));
  assert.equal((await recovered).runs[0].id,ids[0]);
  assert.equal(ids.length,1);
  await board.start(job);
  assert.deepEqual(ids,[ids[0],ids[0]]);
  assert.equal(starts,1);
});

test('unchanged polls preserve object identity, warnings, mounted paths and active/idle cadence',async t=>{
  const clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
  const previous = globalThis.document;
  globalThis.document = {querySelector:()=>({content:'/studio/'})};
  t.after(()=>{if (previous===undefined) delete globalThis.document; else globalThis.document=previous});
  const team = {status:'waiting',deadline:60000,approvals:1};
  const replies = [full({...ready,team,historyUnavailable:true}),unchanged(),full({...ready,comparing:true}),
    unchanged(),Response.json(ready),Response.json({...ready,concurrency:4})];
  const calls = [];
  const {board,changes} = mount(t,async(path,options)=>{
    calls.push({path,options});
    return replies.shift();
  },true,undefined,clock);
  await tick();
  async function poll(delay) {
    const before = calls.length;
    clock.tick(delay-1);
    assert.equal(calls.length,before);
    clock.tick(1);
    await tick();
    assert.equal(calls.length,before+1);
  }
  const first = board.getSnapshot();
  assert.match(first.error,/history/);
  await poll(1800);
  assert.equal(board.getSnapshot(),first);
  assert.equal(changes.length,1);
  await poll(1800);
  assert.equal(board.getSnapshot().team,undefined);
  assert.equal(board.getSnapshot().comparing,true);
  await poll(1800);
  assert.equal(changes.length,2);
  await poll(1800);
  await poll(12000);
  assert.equal(board.getSnapshot().concurrency,4);
  assert.deepEqual(calls.map(({options})=>options.headers?.['If-None-Match']),[undefined,tag,tag,tag,tag,undefined]);
  assert.ok(calls.every(({path,options})=>path==='/studio/orbit/agents' && options.cache==='no-store'));
});

test('unusable responses never seed conditional requests, and auth loss forgets the board',async t=>{
  const privateData = {...ready,team:{status:'waiting'},comparing:true,runs:[{status:'running'}]};
  const calls = [];
  const replies = [unchanged(),full({}),full(privateData),new Response(null,{status:304}),
    full(privateData),new Response('expired',{status:401}),full(privateData),new Response(null,{status:403})];
  const {board,host} = mount(t,async(path,options)=>{
    calls.push(options.headers?.['If-None-Match']);
    return replies.shift();
  });
  await tick();
  for (const valid of [false,true,false,true,false]) {
    board.refresh();
    await tick();
    assert.equal(board.getSnapshot().ready,valid);
  }
  const empty = ()=>{
    const {runs,sources,team,comparing,busy,ready} = board.getSnapshot();
    assert.deepEqual([runs,sources,team,comparing,busy,ready],[[],[],undefined,undefined,false,false]);
  };
  empty();
  host.dispatchEvent(new Event('focus'));
  assert.equal(calls.length,6);
  const close = board.connect();
  await tick();
  await assert.rejects(board.start(job));
  empty();
  assert.deepEqual(calls,[undefined,undefined,undefined,tag,undefined,tag,undefined,undefined]);
  close();
});

test('without native state a reachable host can answer while the browser reports offline',async t=>{
  const clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
  let calls = 0;
  const {host,board} = mount(t,async(path,options)=>{
    calls++;
    return options.headers?.['If-None-Match'] ? unchanged() : full();
  },false,undefined,clock);
  await tick();
  assert.equal(calls,1);
  board.refresh();
  await tick();
  assert.ok(board.getSnapshot().ready);
  host.dispatchEvent(new Event('focus'));
  await tick();
  clock.tick(12000);
  await tick();
  assert.equal(calls,4);
  host.dispatchEvent(new Event('offline'));
  clock.tick(60000);
  assert.equal(calls,4);
  host.dispatchEvent(new Event('online'));
  await tick();
  clock.tick(12000);
  await tick();
  assert.equal(calls,6);
  assert.ok(board.getSnapshot().ready);
});

test('an unreachable host without native state is not polled repeatedly offline',async t=>{
  const clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
  let calls = 0;
  const {board} = mount(t,async()=>{calls++;throw Error('offline')},false,undefined,clock);
  await tick();
  clock.tick(60000);
  assert.equal(calls,1);
  assert.equal(board.getSnapshot().ready,false);
});

for (const waiting of [true,false]) {
  test('focus supersedes an older read to reveal '+(waiting?'a pending approval':'another tab’s run'),async t=>{
    const clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
    const slow = Promise.withResolvers(), calls = [];
    const before = waiting ? {...ready,team:{status:'running'}} : ready;
    const after = waiting ? {...ready,team:{status:'waiting',approvals:1}} : {...ready,runs:[{status:'running'}]};
    const replies = [full(before),slow.promise,full(after)];
    const {host,board} = mount(t,async(path,options)=>{
      calls.push(options);
      return replies.shift();
    },true,undefined,clock);
    await tick();
    clock.tick(waiting?1800:12000);
    clock.tick(100);
    host.dispatchEvent(new Event('focus'));
    await tick();
    assert.equal(calls.length,3);
    assert.ok(calls[1].signal.aborted);
    const fresh=board.getSnapshot();
    assert.deepEqual(fresh.team,after.team);
    assert.deepEqual(fresh.runs,after.runs);
    slow.resolve(unchanged());
    await tick();
    assert.equal(board.getSnapshot(),fresh);
  });
}

test('a connected local host outvotes an offline hint, while a dropped GET preserves the editor only',async t=>{
  const clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
  const native = transport();
  const replies = [full({...ready,runs:[{status:'running'}]}),unchanged(),null,full()];
  const {host,board,changes} = mount(t,async()=>{
    const response = replies.shift();
    if (!response) throw Error('lost');
    return response;
  },false,native,clock);
  await tick();
  host.dispatchEvent(new Event('offline'));
  clock.tick(1800);
  await tick();
  assert.equal(changes.length,1);
  assert.equal(replies.length,2);
  assert.ok(board.getSnapshot().ready);
  board.refresh();
  await tick();
  assert.equal(board.getSnapshot().ready,false);
  assert.ok(board.getSnapshot().recovering);
  await assert.rejects(board.start(job));
  native.change('disconnected');
  assert.equal(board.getSnapshot().recovering,false);
  native.change('connected');
  await tick();
  assert.ok(board.getSnapshot().ready);
});

test('native disconnect and sign-out invalidate in-flight reads, with one immediate read on reconnect',async t=>{
  const clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
  const native = transport('disconnected');
  const slow = Promise.withResolvers(), late = Promise.withResolvers(), calls = [];
  const replies = [slow.promise,full(),late.promise];
  const {host,board,close} = mount(t,async(path,options)=>{calls.push(options);return replies.shift()},false,native,clock);
  const fire = type=>host.dispatchEvent(new Event(type));
  fire('focus');
  board.refresh();
  assert.equal(calls.length,0);
  native.change('connected');
  native.change('disconnected');
  clock.tick(60000);
  assert.equal(calls.length,1);
  assert.ok(calls[0].signal.aborted);
  native.change('connected');
  await tick();
  slow.resolve(full({...ready,sources:['stale']}));
  await tick();
  assert.deepEqual(board.getSnapshot().sources,ready.sources);
  board.refresh();
  fire('orbit:signout');
  late.resolve(full());
  await tick();
  assert.deepEqual(board.getSnapshot().sources,[]);
  close();
  fire('online');
  fire('focus');
  clock.tick(60000);
  assert.equal(calls.length,3);
});

for (const action of ['start','cancel','remount']) {
  test('lost '+action+' reply reconciles by GET without a second write',async t=>{
    const native = transport(), clock = boardClock(fileURLToPath(new URL('../',import.meta.url)));
    const reply = Promise.withResolvers(), methods = [];
    const {board,close} = mount(t,async(path,options)=>{
      methods.push(options.method??'GET');
      return options.body ? reply.promise : full();
    },true,native,clock);
    await tick();
    const attempt = action==='cancel' ? board.cancel('a'.repeat(32)) : board.start(job);
    let stop;
    if (action==='remount') {close();stop=board.connect(native)}
    else {native.change('connecting');native.change('connected')}
    await tick();
    await assert.rejects(board.start(job));
    assert.deepEqual(methods,['GET','POST']);
    reply.reject(Error('lost'));
    await assert.rejects(attempt);
    clock.tick(1);
    await tick();
    assert.deepEqual(methods,['GET','POST','GET']);
    assert.ok(board.getSnapshot().ready);
    stop?.();
  });
}

test('a link change during an admitted action never aborts it or launches another request',async t=>{
  const reply = Promise.withResolvers(), calls = [];
  const {board,host} = mount(t,async(path,options)=>{
    calls.push(options);
    return options.body ? reply.promise : full();
  });
  await tick();
  const action = board.start(job);
  host.dispatchEvent(new Event('offline'));
  await assert.rejects(board.cancel('a'.repeat(32)));
  host.dispatchEvent(new Event('online'));
  assert.equal(calls[1].signal.aborted,false);
  reply.resolve(full({...ready,runs:[{status:'queued'}]}));
  await action;
  assert.equal(board.getSnapshot().runs[0].status,'queued');
  assert.equal(calls.length,2);
});
