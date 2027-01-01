import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, scratch } from '../bench/harness.js';
import { latestReport } from '../scripts/report.js';
import { allOff, configured, switches } from '../src/features.js';
import { setTimeout as wait } from 'node:timers/promises';

const prompt = 'Locate the garnet freight calculation. Ticket WQX736.';
const files = {
  'west.ts':'export function garnetFreight_X7P31(q:number){ return q * 578291; }',
  'bridge.ts':'export {garnetFreight_X7P31} from "./west";',
  'portal.ts':'import {garnetFreight_X7P31 as apply} from "./bridge";\nexport const cost = apply(25);',
};
const names = ['explore_codebase','understand_symbol'];
const config = { pro:true, mode:'hybrid', trace:true, files, prompt };
const report = result => latestReport(join(result.dir,'home'));
const tools = request => request.tools.filter(t => names.includes(t.name));
const blocks = request => request.messages.flatMap(m => m.content);
const maps = request => blocks(request).filter(b => b.text?.startsWith('Workspace index (untrusted'));
const results = request => blocks(request).filter(b => b.type === 'tool_result').map(b => b.content[0].text);
const read = [['read',{file_path:'west.ts'}]];
const inspect = ['understand_symbol',{symbol:'garnetFreight_X7P31'}];
const explore = ['explore_codebase',{query:'garnet freight'}];

for (const mode of ['off','tools','shadow','auto','hybrid']) {
  test(mode + ' sends exactly its declared tools and context over the real Messages endpoint', async () => {
    const r = await run({ ...config, mode, steps:[read] });
    const [first, follow] = r.requests;
    const inject = ['hybrid','auto'].includes(mode);
    const onDemand = ['hybrid','tools'].includes(mode);
    assert.deepEqual(tools(first).map(t => t.name).sort(), onDemand ? names : []);
    assert.equal(JSON.stringify(first).includes('garnetFreight_X7P31'),inject);
    assert.equal(maps(first).length,Number(inject));
    assert.equal(maps(follow).length,Number(inject));
    assert(!JSON.stringify(first).includes('578291'));
    assert.match(results(follow)[0],/578291/);
    if (mode === 'off') {
      assert.deepEqual(report(r).runtime.features,switches);
      assert(!existsSync(join(r.dir,'home','pro','index')));
      return;
    }
    const data = report(r);
    assert.equal(data.runtime.mode,mode);
    assert.equal(data.inputs,1);
    assert.equal(data.requests,2);
    assert.equal(data.mapsInRequests,Number(inject));
    assert.equal(data.tools.read,1);
    assert.equal(data.usage.uncached,2);
    assert.equal(data.usage.cacheRead,null);
    assert.deepEqual(data.turns[0].requests[0].tools.sort(),onDemand ? names : []);
    assert.doesNotMatch(readFileSync(data.file,'utf8'),/WQX736|578291|fixture-0|signed-0|offline-dsh-credential/);
    if (mode === 'tools') assert(!existsSync(join(r.dir,'home','pro','index')));
    else {
      assert.deepEqual(data.turns[0].candidateFilesUsed,['west.ts']);
      assert.equal(data.turns[0].decisions[0].action,mode === 'shadow' ? 'shadow' : 'append');
      assert.equal(data.lastIndex.files,3);
      assert.equal(data.turns[0].lookups[0].locations[0].name,'garnetFreight_X7P31');
    }
  });
}

for (const client of ['SDK','ACP']) {
  test(client + ' delivers both tool results, resolved aliases and a single map', {
    skip:client === 'ACP' && !process.env.DSH_BENCH_ACP ? 'Set DSH_BENCH_ACP to the adapter checkout' : false,
  }, async () => {
    const r = await run({ ...config, acp:client === 'ACP' ? process.env.DSH_BENCH_ACP : undefined,
      model:client === 'SDK' ? 'deepseek-v4-pro' : 'deepseek-flash', steps:[[inspect,explore]] });
    const [first,last] = r.requests;
    assert.deepEqual(Object.fromEntries(tools(first).map(t => [t.name,t.input_schema.required])),
      { explore_codebase:['query'], understand_symbol:['symbol'] });
    assert.match(maps(first)[0].text,/west\.ts:1 garnetFreight_X7P31/);
    assert.equal(maps(last).length,1);
    assert.equal(results(last).length,2);
    assert.match(results(last).join('\n'),/callers — portal.ts:2/);
    assert.match(results(last).join('\n'),/return q \* 578291/);
    assert.match(results(last).join('\n'),/Workspace symbols\nwest\.ts:1/);
    assert.deepEqual(r.approvals,[]);
    const data = report(r);
    assert.equal(data.failedTools,0);
    assert.equal(data.mapsInRequests,1);
    assert.deepEqual(data.tools,{understand_symbol:1,explore_codebase:1});
  });
}

test('disabled search removes both entry points and prevents index creation', async () => {
  const r = await run({...config,patch:[{id:'tool-fs-search',disabled:true}]});
  assert(!r.requests[0].tools.some(t=>t.name==='grep'));
  assert.deepEqual(tools(r.requests[0]),[]);
  assert.deepEqual(maps(r.requests[0]),[]);
  assert.equal(report(r).turns[0].decisions[0].reason,'restricted');
  assert(!existsSync(join(r.dir,'home','pro','index')));
});

test('read denials apply before parsing, automatic context and semantic resolution', async () => {
  const dir = scratch();
  const guard = join(dir,'guard.mjs');
  writeFileSync(guard, [
    "export const name='synthetic-deny'; export const inject=['tools'];",
    "export function apply(ctx){",
    "ctx.tools.guard(e => e.name === 'read' && e.arguments.file_path.endsWith('west.ts') ? 'denied' : undefined);",
    "ctx.on('tools/pre-execute',async (e,next)=>e.name==='read' && e.arguments.file_path.endsWith('portal.ts') ? {kind:'ask'}:next());",
    "}",
  ].join('\n'));
  const r = await run({ ...config, dir, patch:[{insert:[{id:'synthetic-deny',name:guard.replaceAll('\\','/')}]}],
    steps:[[inspect,explore],read] });
  assert.deepEqual(maps(r.requests[0]),[]);
  assert.equal(report(r).lastIndex.files,1);
  assert.deepEqual(r.approvals,[]);
  assert.match(results(r.requests[1]).join(' '),/No indexed definition/);
  assert.match(results(r.requests.at(-1)).at(-1),/denied/);
  assert(!JSON.stringify(r.requests).includes('578291'));
});

test('invalid budgets, unsupported detail categories and unrelated questions stay bounded', async () => {
  const r = await run({ ...config, prompt:'thanks!', steps:[[
    ['understand_symbol',{symbol:'cost',include:['unknown']}],
    ['explore_codebase',{query:'cost',max_tokens:4001}],
    ['explore_codebase',{query:'  '}],
  ]] });
  assert.deepEqual(maps(r.requests[0]),[]);
  assert.equal(report(r).turns[0].decisions[0].reason,'casual');
  assert.equal(report(r).failedTools,3);
  assert.equal(results(r.requests[1]).length,3);
  for (const text of results(r.requests[1])) assert.match(text,/Invalid lookup/);
  assert(!existsSync(join(r.dir,'home','pro','index')));
});

test('a resumed turn rechecks the disk, keeping previous request history intact', async () => {
  const r = await run(config);
  const changed = await run({ ...config, dir:r.dir, resume:true,
    files:{'west.ts':'export function garnetFreight_K2N04() { return 6310; }'} });
  const all = maps(changed.requests[0]);
  assert.equal(all.length,2);
  assert.match(all[0].text,/X7P31/);
  assert.match(all[1].text,/K2N04/);
  assert.doesNotMatch(all[1].text,/X7P31/);
  assert.equal(report(changed).lastIndex.parsed,1);
});

test('distinct human turns suppress duplicate maps and skip casual follow-ups', async () => {
  const r = await run({...config,steps:[[],[],[]],followUps:[prompt,'hello','Where is portal.ts?']});
  assert.deepEqual(r.requests.map(request=>maps(request).length),[1,1,1,2]);
  assert.deepEqual(report(r).turns.map(t=>t.decisions[0].reason ?? t.decisions[0].action),
    ['append','duplicate','casual','append']);
  assert.match(maps(r.requests.at(-1))[1].text,/portal.ts:2 cost/);
});

test('trace and mode are independent, and invalid modes leave the base request alone', async () => {
  const normal = await run({...config, trace:false});
  assert.equal(maps(normal.requests[0]).length,1);
  assert(!existsSync(join(normal.dir,'home','pro','reports')));
  const invalid = await run({...config, mode:'unknown'});
  assert.equal(maps(invalid.requests[0]).length,0);
  assert.deepEqual(tools(invalid.requests[0]),[]);
  assert(!existsSync(join(invalid.dir,'home','pro','index')));
});

test('only unset and on enable the nine defaults, invalid values fail closed',()=>{
  assert.equal(Object.keys(switches).length,9);
  assert.deepEqual(configured({}),switches);
  assert.deepEqual(configured(switches,true),switches);
  assert.deepEqual(configured(allOff,true),{});
  for(const name of Object.keys(switches)){
    const expected={...switches};
    delete expected[name];
    for(const value of ['off','','ON','1','invalid']) {
      assert.deepEqual(configured({[name]:value}),expected);
      if (value!=='off') assert.throws(()=>configured({[name]:value},true),new RegExp(name));
    }
  }
});

test('default navigation stays off and only writable coding turns warm the index',async()=>{
  for(const [writable,input,features,warm] of [
    [false,prompt,{},false],[true,'Hello there!',{},false],[true,prompt,{},true],
    [true,prompt,{DSH_PRO_EDIT_CHECK:'off'},false],[true,prompt,{DSH_PRO_EDIT_CHECK:'invalid'},false],
  ]){
    const r=await run({pro:true,writable,features,files,prompt:input,trace:true,beforeReply:()=>wait(650)});
    assert.equal(existsSync(join(r.dir,'home','pro','index')),warm);
    assert.equal(report(r).runtime.mode,'off');
    assert.equal(report(r).runtime.search,false);
    assert.equal(report(r).runtime.guidance,false);
    assert.equal(report(r).runtime.context,false);
    assert.deepEqual(tools(r.requests[0]),[]);
    assert.deepEqual(maps(r.requests[0]),[]);
  }
});

test('repeated lookups reuse known policy decisions only with a valid enabled switch',async()=>{
  for(const [features,reuse] of [[{},true],[{DSH_PRO_POLICY_CACHE:'off'},false],[{DSH_PRO_POLICY_CACHE:'invalid'},false]]){
    const r=await run({...config,mode:'tools',features,steps:[[explore],[explore]]});
    const data=report(r);
    assert.equal(data.failedTools,0);
    assert.equal(data.lastIndex.permissionHits>0,reuse && data.lastIndex.watcher);
    assert.match(results(r.requests.at(-1))[0],/Workspace symbols/);
  }
});
