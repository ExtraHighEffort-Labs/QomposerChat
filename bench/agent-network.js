// DSH_PRO_OFFLINE=1 node bench/agent-network.js <extracted baseline root> [prior tip root]
// Real loopback HTTP. Only the board clock, RTT and connectivity events are simulated.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setImmediate as settled } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAgentQueue } from '../src/agent-queue.js';
import { boardClock } from './agent-clock.js';

assert.equal(process.env.DSH_PRO_OFFLINE,'1');
async function load(root) {
  const {agentRoute} = await import(pathToFileURL(join(root,'src/agent-host.js')));
  return {root,agentRoute};
}
const before = await load(process.argv[2]);
const tip = process.argv[3] && await load(process.argv[3]);
const after = await load(fileURLToPath(new URL('../',import.meta.url)));
const sourceId = 'session-00000000-0000-0000-0000-000000000001';
const key = i=>i.toString(16).padStart(32,'0');

async function history(active) {
  const queue = createAgentQueue({execute:async({id},control)=>{
    control.update({status:'running',tree:'C:/synthetic/work/'+id,branch:'orbit/'+id,workerId:'session-orbit-'+id+'-worker'});
    control.consume();
    if (active && id===key(100)) return new Promise(done=>control.signal.addEventListener('abort',done));
    control.update({status:'reviewing',files:['src/main.js','test/main.test.js'],total:2,
      evidence:{status:'passed',edits:2,failures:0,checks:1,passed:5,failed:0},reviewerId:'session-orbit-'+id+'-review'});
    control.consume(true);
  }});
  for (let i=1;i<=100;i++) {
    queue.enqueue({id:key(i),sourceId,task:'fixture'});
    await settled();
  }
  assert.equal(queue.list().filter(r=>r.status==='completed').length,active?99:100);
  return queue;
}

async function measure({agentRoute,root},name,rtt) {
  const {agentBoard,setTimeout,clearTimeout,tick} = boardClock(root);
  const queue = await history(!['idle','waiting'].includes(name));
  const host = globalThis.window = Object.assign(new EventTarget(),{navigator:{onLine:true}});
  const stats = {reads:0,posts:0,status:{},bytes:0,wakeups:0,offline:0,dropped:0,aborted:0};
  let now = 0, flight, action, requests = 0;
  const route = agentRoute({cancel:queue.cancel,snapshot:()=>({
    concurrency:2,historyUnavailable:false,runs:queue.list(),sources:name==='change' && now>=5000 ? [] : [sourceId],
    ...(name==='waiting' && {team:{status:'waiting',approvals:1,deadline:1800000000000,canRepair:true}}),
  })});
  const server = createServer((req,res)=>{
    requests++;
    if (name==='drop' && requests===2) return res.destroy();
    if (name==='expired' && now>=1000) return res.writeHead(401).end('{}');
    return route.handler(req,res,{principal:{kind:'owner'}});
  });
  await once(server.listen(0,'127.0.0.1'),'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  async function exchange(options) {
    const response = await fetch(origin+route.path,{...options,headers:{origin,...options.headers}});
    const {status,headers} = response;
    const bytes = await response.arrayBuffer();
    stats.status[status] = (stats.status[status]??0)+1;
    stats.bytes += bytes.byteLength;
    if (name==='recovery' && now>=31000) stats.recoveryMs ??= now-31000;
    return new Response(status===304?null:bytes,{status,headers});
  }
  const board = agentBoard((path,options)=>{
    assert.equal(path,route.path);
    if (options.method==='POST') stats.posts++;
    else stats.reads++;
    if (!host.navigator.onLine) { stats.offline++; return Promise.reject(Error('Offline')); }
    const {resolve,reject,promise} = Promise.withResolvers();
    const timer = setTimeout(()=>{
      options.signal.removeEventListener('abort',abort);
      flight = exchange(options).then(resolve,error=>{stats.dropped++;reject(error)});
    },rtt);
    function abort() { clearTimeout(timer);stats.aborted++;reject(Error('Timeout')); }
    options.signal.addEventListener('abort',abort,{once:true});
    return promise;
  });
  const unsubscribe = board.subscribe(()=>stats.wakeups++);
  const close = board.connect();
  try {
    for (;now<60000;now+=100) {
      if (now) tick(100);
      if (now===1000 && ['offline','recovery'].includes(name)) {
        host.navigator.onLine=false;
        host.dispatchEvent(new Event('offline'));
      }
      if (now===31000 && name==='recovery') {
        host.navigator.onLine=true;
        host.dispatchEvent(new Event('online'));
      }
      if (now===4000 && name==='action') action=board.cancel(key(100));
      await flight;
      await settled();
    }
    await action;
    const state = board.getSnapshot();
    if (name==='change') assert.deepEqual(state.sources,[]);
    if (name==='action') assert.equal(state.runs[0].status,'cancelled');
    if (name==='drop') assert.ok(state.ready && stats.dropped===1);
    if (name==='expired') stats.retainedRuns=state.runs.length;
    assert.equal(requests,stats.reads+stats.posts-stats.aborted-stats.offline);
    return stats;
  } finally {
    unsubscribe();
    close();
    delete globalThis.window;
    queue.dispose();
    server.closeAllConnections();
    server.close();
  }
}

const pairs = [];
for (const name of ['active','idle','waiting','slow','timeout','offline','recovery','drop','expired','change','action']) {
  const rtt = name==='slow' ? 5000 : name==='timeout' ? 15000 : 100;
  const baseline = await measure(before,name,rtt);
  const previous = tip && await measure(tip,name,rtt);
  const current = await measure(after,name,rtt);
  pairs.push({name,rtt,before:baseline,tip:previous,after:current});
}
console.log(JSON.stringify({node:process.version,durationMs:60000,rows:100,
  scope:'Virtual time and RTT. Loopback response body bytes exclude headers and transport overhead.',pairs},null,2));
