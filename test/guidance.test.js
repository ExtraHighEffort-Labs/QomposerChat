import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../bench/harness.js';
import { replay } from '../bench/guidance.js';
import { trials } from '../bench/guidance-fixtures.js';
import { evidenceGuidance } from '../src/intelligence/search.js';

const enabled = {pro:true, mode:'auto', search:'expression', guidance:'evidence'};
for (const client of ['SDK','ACP']) {
  test(client+' sends only the added system rule, preserving grep, tools and edit requirements', {
    skip:client==='ACP' && !process.env.DSH_BENCH_ACP,
  },async()=>{
    await replay(trials.find(c=>c.id==='ramp'),client==='ACP'?process.env.DSH_BENCH_ACP:undefined);
  });
}

test('guidance is opt-in and requires expression search outside shadow mode',async()=>{
  for(const config of [{guidance:undefined},{guidance:'typo'},{mode:'shadow'},{search:'off'},{search:'smart'}]) {
    const r=await run({...enabled,...config});
    assert(!r.requests[0].system.includes(evidenceGuidance));
  }
});

test('same rule persists once across follow-ups and resume, and is withdrawn when disabled',async()=>{
  const first=await run({...enabled,followUps:['Thanks.'],steps:[[]]});
  const resume={dir:first.dir,resume:true};
  const second=await run({...enabled,...resume});
  for(const req of [...first.requests,...second.requests]) {
    assert.equal(req.system.split(evidenceGuidance).length,2);
    assert(!req.messages.some(m=>m.role==='system' && JSON.stringify(m).includes(evidenceGuidance)));
  }
  // The native serializer preserves earlier messages and issues a later
  // system notice. Prior instructions are never silently rewritten.
  const off=await run({pro:true,...resume});
  const updates=off.requests[0].messages.filter(m=>m.role==='system').flatMap(m=>m.content);
  assert(updates.some(b=>b.text?.includes('orbit-code:caller-evidence no longer apply')));
  const on=await run({...enabled,...resume});
  const restored=on.requests[0].messages.filter(m=>m.role==='system').flatMap(m=>m.content);
  assert(restored.at(-1).text.endsWith(evidenceGuidance));
});
