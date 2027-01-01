import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IndexClient } from '../src/intelligence/client.js';
import { harness, runtime } from '../scripts/harness.js';
import { scratch } from './harness.js';
import { corpus } from './corpus.js';

const { rgPath: binary } = await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
const home = scratch();
const trials = [], timings = [];
const pct = (samples,p) => +samples.slice().sort((a,b)=>a-b)[Math.ceil(p*samples.length)-1].toFixed(2);

for (const large of [false,true]) {
  const root = join(home, large ? 'large' : 'standard');
  const {files,cases} = corpus(large);
  for (const [file,text] of Object.entries(files)) {
    const path = join(root,file);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,text);
  }
  const cpu = process.cpuUsage();
  const start = performance.now();
  const index = new IndexClient({root,home,binary,allow:()=>true});
  const ask = async q => {
    const r = await index.ask(q);
    assert(!r.error,JSON.stringify(r));
    assert.equal(r.stats.files,Object.keys(files).length);
    return r;
  };
  try {
    // Measure full work, including results that arrive too late for the automatic deadline.
    const cold = await ask({kind:'auto',text:cases[0].prompt});
    const elapsed = performance.now()-start;
    const maps = [], semantic = [];
    let peakHeap = cold.stats.heapBytes;
    for (const c of cases) {
      const r = await ask({kind:'auto',text:c.prompt});
      assert(Buffer.byteLength(r.text)<=800 && r.locations.length<=12);
      assert(new Set(r.locations.map(l=>l.file)).size<=5);
      assert.equal(r.stats.parsed,0);
      const rank = r.locations.findIndex(l=>l.name===c.name && l.file===c.file && l.line===1)+1;
      maps.push(r.ms);
      peakHeap = Math.max(peakHeap,r.stats.heapBytes);
      trials.push({...c,rank,matches:r.locations,lookupMs:r.ms,delivered:r.ms<=150 && rank>0});
    }
    // Five warm repetitions per large question give more than five timing samples.
    if (large) for (let i=0;i<4;i++) for (const c of cases) {
      const r = await ask({kind:'auto',text:c.prompt});
      maps.push(r.ms);
      peakHeap = Math.max(peakHeap,r.stats.heapBytes);
    }
    const mapCpu = process.cpuUsage(cpu);
    for (const c of cases.filter(c=>c.name)) {
      const r = await ask({kind:'symbol',symbol:c.name,include:['callers','tests']});
      const trial = trials.find(x=>x.name===c.name);
      trial.correctRelationships = r.text.split('\n').includes('callers — '+c.caller+':2') &&
        r.text.split('\n').includes('tests — '+c.spec+':2');
      trial.detailsMs = r.ms;
      if (!trial.correctRelationships) trial.actual = r.text;
      semantic.push(r.ms);
      peakHeap = Math.max(peakHeap,r.stats.heapBytes);
    }
    const totalCpu = process.cpuUsage(cpu);
    timings.push({workspace:large?'large':'standard',files:cold.stats.files,symbols:cold.stats.symbols,
      coldMs:+elapsed.toFixed(2),samples:maps.length,warmP50Ms:pct(maps,.5),warmP95Ms:pct(maps,.95),
      late:maps.filter(x=>x>150).length,symbolFirstMs:+semantic[0].toFixed(2),symbolWarmP95Ms:pct(semantic.slice(1),.95),
      mapCpuMs:Math.round((mapCpu.user+mapCpu.system)/1000),allCpuMs:Math.round((totalCpu.user+totalCpu.system)/1000),
      peakSampledWorkerHeapMiB:+(peakHeap/1048576).toFixed(1)});
  } finally { await index.stop(); }
}
const positives = trials.filter(t=>t.name);
const count = predicate=>trials.filter(predicate).length;
const retrieved = count(t=>t.rank>0);
const returned = trials.reduce((n,t)=>n+t.matches.length,0);
const totals = {cases:trials.length,positives:positives.length,first:count(t=>t.rank===1),
  topThree:count(t=>t.rank>0&&t.rank<=3),retrieved,returned,
  precision:retrieved/Math.max(1,returned),recall:retrieved/positives.length,
  withinDeadline:count(t=>t.delivered),controlsClear:count(t=>!t.name&&!t.matches.length),
  relationships:count(t=>t.correctRelationships)};
const path = join(home,'retrieval.json');
writeFileSync(path,JSON.stringify({totals,timings,trials},null,2));
console.log(JSON.stringify({totals,timings,path},null,2));
assert.equal(trials.length,50);
assert.equal(new Set(positives.map(c=>c.name)).size,45);
assert.equal(totals.controlsClear,5);
assert.equal(totals.relationships,45);
assert(totals.recall>=.9 && totals.precision>=.75,'ranking regression, see '+path);
