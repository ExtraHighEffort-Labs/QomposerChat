import assert from 'node:assert/strict';
import test from 'node:test';
import { different, edit, file, steps, values, withReviewWeb } from '../bench/review-web.js';

async function selection({ post, sessionId }) {
  const diff = await post({ action:'show', sessionId, turn:1 });
  assert.equal(diff.canFix,true);
  const hunk = diff.files[0].hunks[0];
  const comments = [{hunkId:hunk.id,lineIndex:0,text:'Change the left fixture value to five.'}];
  return {action:'fix',sessionId,turn:1,revision:diff.revision,comments,requestLimit:3,minutes:1};
}

test('owner fix spends only its own three attempts and leaves a queued native chat independent',
  {timeout:120000},async ()=>{
    const release = Promise.withResolvers();
    const extraSteps = [steps[0],edit('const left = 2;','const left = 5;'),[],[]];
    await withReviewWeb({extraSteps,queueChat:true,
      beforeReply:index=>index === steps.length ? release.promise : undefined,
    },async api=>{
      const {post,rejected,requests,read,waitForTurns} = api;
      const fix = await selection(api);
      await rejected(fix,{cookie:''});
      await rejected(fix,{origin:'http://example.invalid'});
      await rejected(fix,{'x-orbit-review':''});
      await rejected({...fix,revision:different(fix.revision)});
      await rejected({...fix,requestLimit:2});
      assert.equal(requests.length,steps.length);
      try {
        // The HTTP result must arrive even though the first model response
        // is still held. A second submission cannot queue behind this one.
        const result = await post(fix);
        assert.match(result.id,/^[0-9a-f]{32}$/);
        assert.equal(result.workerId,api.sessionId);
        await rejected(fix);
      } finally { release.resolve(); }
      assert.deepEqual(await waitForTurns(3),['completed','completed','completed']);
      assert.equal(read(),values(5,4));
      assert.equal(requests.length,steps.length+4);
      const [first,,,ordinary] = requests.slice(steps.length);
      assert(requests.every(body=>body?.model === 'deepseek-flash'));
      assert(JSON.stringify(first.messages).includes(fix.comments[0].text));
      assert(!JSON.stringify(first.messages).includes('Ordinary next chat.'));
      assert(JSON.stringify(ordinary.messages).includes('Ordinary next chat.'));
      await rejected(fix);
    });
  });

test('a native review turn needing a fourth request aborts before dispatch',
  {timeout:120000},()=>withReviewWeb({extraSteps:[
    steps[0],[['grep',{pattern:'const left',path:file}]],[['glob',{pattern:'src/*.js'}]],
  ]},async api=>{
    const fix = await selection(api);
    assert.equal((await api.post(fix)).workerId,api.sessionId);
    assert.deepEqual(await api.waitForTurns(2),['completed','aborted']);
    assert.equal(api.requests.length,steps.length+3);
    assert.equal(api.read(),values(2,4));
  }));
