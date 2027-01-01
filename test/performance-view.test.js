import test from 'node:test';
import assert from 'node:assert/strict';
import { duration, percent, performanceView } from '../src/ui/performance-view.js';

const turn = {
  endedAt:1798550000000, elapsedMs:8000, verifiedMs:null, requests:2, inputTokens:null,
  outputTokens:null, cachedTokens:null, tools:3, repeatedTools:0, failedEdits:0,
  firstCheck:null, model:'flash', effort:null, escalations:0, outcome:'completed',
};
const snapshot = (...rows) => ({adaptive:true,escalate:false,turns:rows.map(row=>({...turn,...row}))});

test('an empty server run has no measured totals, durations or rates',()=>{
  const view = performanceView(snapshot());
  assert.deepEqual(view.turns,[]);
  assert.deepEqual(view.models,[]);
  assert.deepEqual(view.efforts,[]);
  for (const metric of [view.elapsed,view.verified,view.cache,view.firstCheck,...Object.values(view.totals)]) {
    assert.equal(metric.value,null);
    assert.equal(metric.samples,0);
  }
});

test('cache reuse weights matched input tokens only and never adds hits to input',()=>{
  const view = performanceView(snapshot(
    {inputTokens:900,cachedTokens:450,outputTokens:20},
    {inputTokens:100,cachedTokens:100,outputTokens:0},
    {inputTokens:200,cachedTokens:null},
    {inputTokens:null,cachedTokens:30},
    {inputTokens:0,cachedTokens:0},
  ));
  assert.deepEqual(view.cache,{value:.55,cached:550,input:1000,samples:2});
  assert.deepEqual(view.totals.inputTokens,{value:1200,samples:4});
  assert.deepEqual(view.totals.outputTokens,{value:20,samples:2});
  assert.equal(performanceView(snapshot({inputTokens:0,cachedTokens:0})).cache.value,null);
  assert.equal(performanceView(snapshot({inputTokens:10,cachedTokens:0})).cache.value,0);
});

test('first checks and time to last pass have separate samples from total elapsed time',()=>{
  const view = performanceView(snapshot(
    {elapsedMs:3000,verifiedMs:2500,firstCheck:'failed'},
    {elapsedMs:1000,verifiedMs:0,firstCheck:'passed'},
    {elapsedMs:2000,firstCheck:'failed',outcome:'failed'},
    {elapsedMs:null},
  ));
  assert.deepEqual(view.verified,{value:1250,samples:2});
  assert.deepEqual(view.elapsed,{value:2000,samples:3});
  assert.deepEqual(view.firstCheck,{value:1/3,passed:1,samples:3});
  assert.equal(performanceView(snapshot({firstCheck:'failed'})).firstCheck.value,0);
  assert.equal(performanceView(snapshot({outcome:'completed'})).verified.value,null);
});

test('models, efforts and actual escalations stay separate from configured settings',()=>{
  const view = performanceView(snapshot(
    {model:'mixed',effort:'mixed',escalations:1,requests:4,repeatedTools:2,failedEdits:1},
    {model:'pro',effort:'off',escalations:null,requests:null,failedEdits:null},
    {model:'flash',effort:'high',outcome:'cancelled'},
    {model:'flash',effort:null},
  ));
  assert.equal(view.adaptive,true);
  assert.equal(view.escalate,false);
  assert.deepEqual(view.models,[{value:'flash',samples:2},{value:'pro',samples:1},{value:'mixed',samples:1}]);
  assert.deepEqual(view.efforts,[{value:'off',samples:1},{value:'high',samples:1},{value:'mixed',samples:1},{value:null,samples:1}]);
  assert.deepEqual(view.totals.escalations,{value:1,samples:3});
  assert.deepEqual(view.totals.requests,{value:8,samples:3});
  assert.deepEqual(view.totals.tools,{value:12,samples:4});
  assert.deepEqual(view.totals.failedEdits,{value:1,samples:3});
  assert.deepEqual(view.totals.repeatedTools,{value:2,samples:4});
});

test('only fixed fields are copied, preserving latest-first order and the 100-turn limit',()=>{
  const data = snapshot(...Array.from({length:100},(_,i)=>({endedAt:100-i,extra:'ignored'})));
  data.extra = 'ignored';
  const view = performanceView(data);
  assert.deepEqual(view.turns[0],{...turn,endedAt:100});
  assert.equal(view.turns.at(-1).endedAt,1);
  assert.equal('extra' in view,false);
  data.turns.push(turn);
  assert.equal(performanceView(data),null);
});

test('malformed snapshots are never presented as empty or valid',()=>{
  for (const data of [null,{}, {...snapshot(),adaptive:0}, {...snapshot(),escalate:'on'},
    {...snapshot(),turns:{}}, {...snapshot(),turns:[null]}]) assert.equal(performanceView(data),null);
  for (const row of [{model:'constructor'},{effort:'unknown'},{firstCheck:true},{outcome:'error'},
    {inputTokens:1,cachedTokens:2},{elapsedMs:-1},{endedAt:9e15},{verifiedMs:Infinity},
    {requests:1.5},{tools:'0'},{repeatedTools:undefined}]) assert.equal(performanceView(snapshot(row)),null);
});

test('labels distinguish missing values and small measurements from zero',()=>{
  assert.equal(duration(null),'—');
  assert.equal(duration(0),'0 ms');
  assert.equal(duration(.1),'<1 ms');
  assert.equal(duration(1500),'1.5 s');
  assert.equal(duration(59999),'1m 0s');
  assert.equal(duration(125000),'2m 5s');
  assert.equal(percent(null),'—');
  assert.equal(percent(0),'0%');
  assert.equal(percent(1/3),'33.3%');
  assert.equal(percent(.00001),'<0.1%');
  assert.equal(percent(.99999),'>99.9%');
  assert.equal(percent(1),'100%');
});
