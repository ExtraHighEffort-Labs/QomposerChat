import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { agentConcurrency, agentRoute } from '../src/agent-host.js';
import { configured } from '../src/features.js';
import { runtime, runtimeName, version } from '../scripts/harness.js';

test('delegation is independent, opt-in and bounded',()=>{
  for (const value of [undefined,'off','true','1','invalid']) {
    assert.equal(configured({DSH_PRO_AGENTS:value}).DSH_PRO_AGENTS,undefined);
  }
  assert.throws(()=>configured({DSH_PRO_AGENTS:'true'},true));
  assert.equal(configured({DSH_PRO_AGENTS:'on'}).DSH_PRO_AGENTS,'on');
  assert.equal(agentConcurrency(),2);
  assert.equal(agentConcurrency('4'),4);
  for (const value of ['','0','1.0','2e0',' 2','5','-1']) assert.throws(()=>agentConcurrency(value));
});

test('non-owner peers and cross-site callers cannot see or operate the dashboard',async()=>{
  let entered = 0;
  const count = ()=>{ entered++; };
  const route = agentRoute({start:count,cancel:count,snapshot:count});
  assert.equal(route.auth,'required');
  for (const [peer,site] of [[undefined],[{}],[{principal:{kind:'member'}}],
    [{principal:{kind:'owner'},signal:AbortSignal.abort()}],[{principal:{kind:'owner'}},'cross-site']]) {
    for (const method of ['GET','POST']) {
      let code;
      await route.handler({url:route.path,headers:{'sec-fetch-site':site},method},
        {writeHead(status){code=status;},end(){}},peer);
      assert.equal(code,403);
    }
  }
  assert.equal(entered,0);
});

test('the built transport charges cold catalog, repeated and file requests before dispatch and isolates concurrent callers',async()=>{
  assert.equal(runtimeName,'offline-'+version);
  const pkg = join(runtime,'node_modules','@deepseek-ai');
  const {withAgentBudget,countAgentRequest} = await import(pathToFileURL(join(pkg,'dsh-base/agent-budget.js')));
  const {ModelListingCache,requestModelListing,DeepSeekFilesClient} =
    await import(pathToFileURL(join(pkg,'dsh-llm-deepseek/lib/index.js')));
  const hits = [];
  const server = createServer((req,res)=>{
    hits.push(req.url);
    const data = req.url.includes('/files') ? [] : [{id:'deepseek-flash'}];
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data,has_more:false}));
  });
  const id = 'session-orbit-'+'a'.repeat(32)+'-worker';
  let calls=0,other=0,cache;
  try {
    await once(server.listen(0,'127.0.0.1'),'listening');
    const baseURL = 'http://127.0.0.1:'+server.address().port;
    const settings = {url:baseURL+'/models',timeoutMs:2000,maxAgeMs:60000};
    cache = new ModelListingCache({settings:()=>settings,credential:async()=>({}),now:Date.now,
      load:requestModelListing,changed(){},info(){},warn(){}});
    const files = new DeepSeekFilesClient({baseURL,headers:{}});
    const signal = AbortSignal.timeout(5000);
    await Promise.all([
      withAgentBudget(id,()=>{ if (calls===3) throw Error('limit'); calls++; },async()=>{
        await cache.view(settings,signal);
        assert.equal(calls,1);
        await cache.view(settings,signal);
        assert.equal(calls,1);
        await requestModelListing(settings.url,{},signal);
        await files.list({signal});
        await assert.rejects(requestModelListing(settings.url,{},signal));
        await assert.rejects(files.list({signal}));
      }),
      withAgentBudget(id.replace('worker','review'),()=>{other++;},async()=>{
        await requestModelListing(baseURL+'/other',{},signal);
      }),
    ]);
    assert.equal(calls,3);
    assert.equal(other,1);
    assert.equal(hits.length,4);
    assert.equal(hits.filter(path=>path==='/models').length,2);
    assert.equal(hits.filter(path=>path.includes('/files')).length,1);
    assert.throws(()=>countAgentRequest(id));
    await requestModelListing(baseURL+'/ordinary',{},signal);
    assert.equal(hits.length,5);
    assert.equal(calls,3);
  } finally {
    await cache?.dispose();
    server.closeAllConnections();
    server.close();
  }
});
