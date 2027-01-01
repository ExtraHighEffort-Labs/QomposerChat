import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run,scratch } from '../bench/harness.js';
import { recoveryProbe } from '../bench/recovery.js';

const file_path='fee.ts';
const read=[['read',{file_path}]];
const edit=(old_string='export const fee = 10;')=>[['edit',{file_path,old_string,new_string:'export const fee = 15;'}]];
const files={[file_path]:'export const fee = 11;\n'};
const resultTexts=r=>r.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result').map(b=>b.content[0].text);
const base={pro:true,files,writable:true};
for (const client of ['SDK','ACP']) {
  const acp=client==='ACP'?process.env.DSH_BENCH_ACP:undefined;
  const options={skip:client==='ACP'&&!acp};
  test(client+' recovers from a previously seen mismatch and warns once on the third failure',options,
    async()=>{await recoveryProbe(acp);});
  test(client+' warns on alternating failure patterns, without inventing unread snippets',options,async()=>{
    const other=[['edit',{file_path:'next.ts',old_string:'wrong line',new_string:'changed line'}]];
    const r=await run({...base,acp,files:{...files,'next.ts':'existing line'},steps:[edit(),other,edit(),other]});
    const texts=resultTexts(r);
    assert.deepEqual(texts.map(s=>s.includes('Repeated failure')),[false,false,false,true]);
    assert(!texts.some(s=>s.includes('Closest match')));
  });
}
test('stale, ambiguous, redacted and newly restricted results never supply a snippet',async()=>{
  const steps=[read,edit()];
  const stale=await run({...base,steps,beforeReply:(i,q,dir)=>{
    if(i===1) writeFileSync(join(dir,'workspace',file_path),'export const fee = 13;\n');
  }});
  assert(!resultTexts(stale)[1].includes('Closest match'));
  const tied=await run({...base,steps,files:{[file_path]:files[file_path]+'export const fee = 12;\n'}});
  assert(!resultTexts(tied)[1].includes('Closest match'));
  for (const redacted of [false,true]) {
    const dir=scratch(),path=join(dir,'policy.mjs');
    writeFileSync(path,`export const name='deny';
      export function apply(ctx) {
        let seen=false;
        ctx.on('tools/post-execute',async(e,r,next)=>${redacted}&&e.name==='read'?
          {kind:'accept',content:[{type:'text',text:'redacted'}]}:next());
        ctx.on('tools/result',e=>{if(e.name==='read')seen=true});
        ctx.on('tools/pre-execute',async(e,next)=>!${redacted}&&seen&&e.name==='read'?{kind:'ask'}:next());
      }`);
    const r=await run({...base,steps,dir,patch:[{insert:[{id:'deny',name:path.replaceAll('\\','/')}]}]});
    assert(!resultTexts(r)[1].includes('Closest match'));
    assert.deepEqual(r.approvals,[]);
  }
});
test('mismatch and loop settings can be disabled independently and reject invalid values',async()=>{
  for(const [recovery,loops] of [['off','on'],['on','off'],['bad','bad']]){
    const r=await run({...base,features:{DSH_PRO_RECOVERY:recovery,DSH_PRO_LOOPS:loops},steps:[read,edit(),edit(),edit()]});
    const texts=resultTexts(r);
    assert.equal(texts.some(s=>s.includes('Closest match')),recovery==='on');
    assert.equal(texts.some(s=>s.includes('Repeated failure')),loops==='on');
  }
});
