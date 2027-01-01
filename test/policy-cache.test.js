import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scratch, run } from '../bench/harness.js';
import { harness, runtime } from '../scripts/harness.js';
import { latestReport } from '../scripts/report.js';
import { IndexClient } from '../src/intelligence/client.js';
import { editProbe } from '../bench/edit-probe.js';

const {rgPath:binary} = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
test('cache keys follow scope, guards, watcher and inventory; emitted files get fresh approval',async t=>{
  const home=scratch(), root=join(home,'workspace');
  mkdirSync(root);
  const put = file => writeFileSync(join(root,file),'export const resultKey = 1;');
  put('main.ts');
  writeFileSync(join(root,'other.ts'),'export const other = 3;');
  let key={}, allow=true, deny=false;
  const checks=[];
  const client = new IndexClient({root,home,binary,policyKey:()=>key,guard:()=>!deny,
    allow:file=>{checks.push(file);return allow && !deny;}});
  t.after(()=>client.stop());
  const ask=()=>client.ask({kind:'auto',text:'resultKey'});
  assert.match((await ask()).text,/main.ts/);
  checks.length=0;
  const hit=await ask();
  assert.equal(hit.stats.permissionHits,hit.stats.watcher?2:0);
  if(hit.stats.watcher) assert.deepEqual(checks,['main.ts']);
  allow=false;
  const revoked=await ask();
  assert(!revoked.text);
  allow=true; key={};
  assert.equal((await ask()).stats.permissionHits,0);
  put('new.ts');
  assert.equal((await ask()).stats.permissionHits,0);
  deny=true;
  assert(!(await ask()).text);
});

for(const client of ['SDK','ACP']) {
  const acp=client==='ACP'?process.env.DSH_BENCH_ACP:undefined;
  const options={skip:client==='ACP'&&!acp};
  test(client+' checks an aliased import after a warm policy hit and verifies the repair',options,async()=>{
    const result=await editProbe(acp);
    assert.equal(result.timeouts,0);
    assert.equal(result.appended,1);
  });
  test(client+' rechecks dynamic listeners and withdraws previously visible callers',options,async()=>{
    const dir=scratch(), path=join(dir,'policy.mjs');
    writeFileSync(path,`export const name='permission-fixture';
      export function apply(ctx) {
        let denied=false;
        ctx.on('tools/result',exec=>{if(exec.name==='understand_symbol') denied=true});
        ctx.on('tools/pre-execute',async(exec,next)=>denied && exec.name==='read' &&
          exec.arguments.file_path.endsWith('use.ts') ? {kind:'ask'} : next());
      }`);
    const find=['understand_symbol',{symbol:'sampleCost',include:['callers']}];
    const r=await run({pro:true,dir,acp,mode:'tools',trace:true,
      features:{DSH_PRO_TS_PATHS:'on',DSH_PRO_POLICY_CACHE:'on'},
      files:{'tsconfig.json':'{"compilerOptions":{"baseUrl":"src"}}',
        'src/a.ts':'export function sampleCost() {return 2}',
        'use.ts':"import {sampleCost} from 'a'; sampleCost();"},
      patch:[{insert:[{id:'permission-fixture',name:path.replaceAll('\\','/')}]}],
      steps:[[find],[find]]});
    const [a,b]=r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
    assert.match(a.content[0].text,/use.ts:1/);
    assert(!b.content[0].text.includes('use.ts'));
    assert.deepEqual(r.approvals,[]);
    assert.equal(latestReport(join(dir,'home')).lastIndex.permissionHits,0);
  });
}
