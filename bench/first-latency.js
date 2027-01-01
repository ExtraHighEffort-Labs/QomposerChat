// Complete each lookup even when it misses its production cutoff. This keeps
// the timing distribution unbiased by dropped results. No inference or auth.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';
import { scratch } from './harness.js';
import { corpus } from './corpus.js';
import { firstTasks } from './first-fixtures.js';
import { firstIntent } from '../src/intelligence/first.js';
import { checkSnapshot } from './first.js';

const folder=join(runtime,'node_modules','@deepseek-ai','dsh-base','intelligence');
const { IndexClient }=await import(pathToFileURL(join(folder,'client.js')));
const { buildId }=await import(pathToFileURL(join(folder,'version.js')));
const { rgPath:binary }=await import(pathToFileURL(harness(runtime).resolve('@vscode/ripgrep')));
const home=scratch(),file=join(home,'latency.json');
const c=firstTasks.find(t=>t.id==='chute');
const rows=[];
for(const large of [false,true]) {
  const root=join(home,large?'large':'small');
  const files=large?{...corpus(true).files,...c.files}:c.files;
  for(const [file,text] of Object.entries(files)) {
    const path=join(root,file);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,text);
  }
  const index=new IndexClient({root,home,binary,allow:()=>true});
  try {
    const query={kind:'auto',text:c.prompt,first:firstIntent(c.prompt)};
    const samples=[];
    for(let i=0;i<=24;i++) {
      const r=await index.ask(query);
      assert(!r.error,JSON.stringify(r));
      assert.equal(r.stats.files,Object.keys(files).length);
      checkSnapshot(c,r.first.text);
      samples.push({ms:r.ms,...r.stats});
    }
    const [cold,...warm]=samples;
    const sorted=warm.map(s=>s.ms).sort((a,b)=>a-b);
    const stats={buildId,files:cold.files,coldMs:cold.ms,warm:warm.length,
      medianMs:(sorted[11]+sorted[12])/2,p95Ms:sorted[Math.ceil(.95*sorted.length)-1],
      over150:warm.filter(s=>s.ms>150).length};
    console.log(stats);
    rows.push({...stats,samples});
  } finally { await index.stop(); }
}
writeFileSync(file,JSON.stringify(rows,null,2));
console.log(file);
