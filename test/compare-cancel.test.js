import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { withAgentWeb } from '../bench/team-web.js';

test('four checkouts precede the first call, cancel drains both streams and restart never replays',
  {timeout:120000},async()=>{
    const pending=new Set();
    let pool;
    function respond(body,response) {
      assert.equal(body.model,'deepseek-flash');
      assert.equal(readdirSync(pool).length,4);
      pending.add(response);
      response.on('close',()=>pending.delete(response));
    }
    await withAgentWeb({'note.txt':'unchanged\n'},{compare:true,respond},async web=>{
      pool=web.pool;
      const {postCompare:post,sourceId}=web;
      const {sources}=await post();
      const plan={id:'c'.repeat(32),sourceId,title:'Cancellation',brief:'Update the note.',
        files:['note.txt'],check:'node-test',review:false,minutes:2,requestLimit:20,concurrency:2,
        variants:[...'abcd'].map(id=>({id,name:'Approach '+id,focus:'Keep it short.',mode:'flash'}))};
      const request={action:'start',plan,sourceRevision:sources[0].revision,confirmed:true};
      await post(request);
      async function until(ok) {
        const end=Date.now()+30000;
        do {
          const state=await post();
          if (ok(state)) return state.comparisons[0];
          await wait(100);
        } while (Date.now()<end);
        assert.fail('Comparison did not reach the expected state');
      }
      const active=await until(state=>state.busy && pending.size===2);
      assert.equal(new Set(active.variants.map(v=>v.tree)).size,4);
      assert.equal(active.base,web.base);
      assert.equal((await web.post()).busy,true);
      assert.deepEqual(await post({...request,plan:{...plan,id:'d'.repeat(32)}},409),{error:'busy'});
      await post({action:'cancel',id:plan.id});
      const cancelled=await until(state=>!state.busy && !pending.size);
      assert.equal(cancelled.status,'cancelled');
      assert(cancelled.variants.every(v=>v.status==='cancelled'));
      assert.deepEqual(cancelled.variants.map(v=>v.requests),[1,1,0,0]);
      assert.equal(web.attempts(),2);
      assert.equal((await web.post()).busy,false);
      const restored=await web.restart();
      const previous=await restored.postCompare();
      assert.equal(previous.comparisons[0].status,'cancelled');
      assert.equal(previous.comparisons[0].historical,true);
      assert.deepEqual(await restored.postCompare({...request,plan:{...plan,id:'d'.repeat(32),
        sourceId:restored.sourceId}},409),{error:'source_unavailable'});
      assert.equal(web.attempts(),2);
      web.unchanged();
    });
  });
