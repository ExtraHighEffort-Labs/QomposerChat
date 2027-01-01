import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { reviewRoute, parseReviewRequest } from '../src/review-route.js';
import { fixTask, previewTickets, selectedEntries, undoPreview } from '../src/review-actions.js';
import { reviewDiff } from '../src/review-diff.js';
import { configured } from '../src/features.js';

const scope={sessionId:'session-a',turn:1,revision:'a'.repeat(64)};
const hunkId='b'.repeat(32);
const note={hunkId,lineIndex:1,text:'Move "new: true" to its own line.'};
const fix={action:'fix',...scope,comments:[note],requestLimit:3,minutes:1};
const preview={action:'preview',...scope,hunks:[hunkId]};
const headers={host:'localhost:7000',origin:'http://localhost:7000','content-type':'application/json',
  'x-orbit-review':'1','sec-fetch-site':'same-origin'};
const owner=()=>({principal:{kind:'owner'},signal:new AbortController().signal});

test('all three review switches are independent opt-ins with strict launcher validation',()=>{
  for (const key of ['DSH_PRO_REVIEW','DSH_PRO_REVIEW_FIX','DSH_PRO_TEST_SETUP']) {
    for (const value of [undefined,'off','yes','1','']) assert.equal(configured({[key]:value})[key],undefined);
    assert.equal(configured({[key]:'on'},true)[key],'on');
    assert.throws(()=>configured({[key]:'yes'},true),new RegExp(key));
  }
});

test('only exact request shapes, numbers and unique anchors reach the review controller',()=>{
  const parse=value=>parseReviewRequest(JSON.stringify(value));
  for (const ok of [fix,preview,{action:'show',sessionId:'a',turn:0},{action:'projects'}])
    assert.deepEqual(parse(ok),ok);
  for (const bad of [
    null,[],{action:'constructor'},{action:'list',root:'from-client'},
    {...fix,sessionId:'two ids'},{...fix,model:'selected by client'},{...fix,requestLimit:'3'},
    {...fix,minutes:0},{...fix,turn:-1},{...fix,revision:scope.revision.toUpperCase()},
    {...fix,comments:[note,note]},{...fix,comments:[{...note,file:'override'}]},
    {...fix,comments:[{...note,text:'\ud800'}]},{...fix,comments:[{...note,text:'   '}]},
    {...fix,comments:Array.from({length:5},(_,lineIndex)=>({...note,lineIndex,text:'x'.repeat(500)}))},
    {...preview,hunks:[]},{...preview,hunks:[hunkId,hunkId]},{...preview,action:'undo'},
    {action:'save',sessionId:'a',revision:scope.revision,preset:'custom',include:['**'],timeoutMs:20},
  ]) assert.throws(()=>parse(bad),{code:'invalid'});
  assert.throws(()=>parseReviewRequest('{"action":"show","acti\\u006fn":"list"}'),{code:'invalid'});
});

async function request(handle,overrides={}) {
  const {body=Buffer.from('{"action":"list"}'),peer=owner(),...options}=overrides;
  const req=Object.assign(Readable.from([body]),{method:'POST',url:'/orbit/review',headers},options);
  const res={writeHead(status,values) {this.status=status;this.headers=values},end(text){this.body=JSON.parse(text)}};
  const route=reviewRoute(handle);
  assert.equal(route.auth,'required');
  await route.handler(req,res,peer);
  assert.match(res.headers['Cache-Control'],/no-store/);
  return res;
}

test('same-origin owner POST is mandatory and errors omit private details',async()=>{
  let calls=0;
  const handler=()=>{calls++;return {sessions:[]}};
  for (const options of [
    {url:'/orbit/review?x=1'},{method:'GET'},{peer:{principal:{kind:'guest'}}},
    {headers:{...headers,origin:'null'}},{headers:{...headers,'sec-fetch-site':'cross-site'}},
    {headers:{...headers,'x-orbit-review':undefined}},{headers:{...headers,'content-type':'text/plain'}},
    {body:Buffer.alloc(49153,32)},{body:Buffer.from([255])},
  ]) assert((await request(handler,options)).status>=400);
  assert.equal(calls,0);
  assert.deepEqual((await request(handler)).body,{sessions:[]});
  const error=await request(()=>{throw Error('sensitive workspace path')});
  assert.deepEqual(error.body,{error:'failed'});
  const controller=new AbortController();
  const revoked=await request((_,peer,current)=>{
    assert(current());
    controller.abort();
    assert(!current());
    return {contents:'unreleased'};
  },{peer:{...owner(),signal:controller.signal}});
  assert.deepEqual(revoked.body,{error:'forbidden'});
});

test('preview permission is bound to the owner, native agent, revision, turn and selected hunks for two minutes',()=>{
  let now=1000;
  const peer=owner(),agent={},tickets=previewTickets(()=>now);
  const issue=()=>({...preview,action:'undo',ticket:tickets.issue(peer,agent,preview)});
  const apply=issue();
  for (const [p,a,body] of [[owner(),agent,apply],[peer,{},apply],[peer,agent,{...apply,turn:0}],
    [peer,agent,{...apply,revision:'c'.repeat(64)}],[peer,agent,{...apply,hunks:['d'.repeat(32)]}]])
    assert.throws(()=>tickets.consume(p,a,body),{code:'expired'});
  tickets.consume(peer,agent,apply);
  assert.throws(()=>tickets.consume(peer,agent,apply),{code:'expired'});
  const expired=issue();
  now+=120000;
  assert.throws(()=>tickets.consume(peer,agent,expired),{code:'expired'});
  const oldest=issue();
  for (let i=0;i<64;i++) issue();
  assert.throws(()=>tickets.consume(peer,agent,oldest),{code:'expired'});
});

test('fix tasks use host anchors, and inverse previews contain only selected changes',()=>{
  const changes=[{file:'src/file.js',before:'left\n',after:'right\n'},{file:'other',before:null,after:'private\n'}];
  const diff=reviewDiff(changes);
  const [first,second]=diff.files.map(f=>f.hunks[0].id);
  const task=fixTask(diff,[{...note,hunkId:first}]);
  assert.match(task,/src\/file\.js/);
  assert(!task.includes('private') && !task.includes('right'));
  const comment=JSON.parse(task.split('\n').at(-1))[0];
  assert.deepEqual([comment.oldLine,comment.newLine,comment.comment],[null,1,note.text]);
  assert.throws(()=>fixTask(diff,[{...note,hunkId:first,lineIndex:2}]),{code:'stale'});
  assert.throws(()=>selectedEntries(changes,diff,[first,hunkId]),{code:'stale'});
  assert.throws(()=>selectedEntries(changes,diff,[second,second]),{code:'invalid'});
  const inverse=undoPreview(selectedEntries(changes,diff,[first]));
  assert.deepEqual(inverse.files.map(row=>row.file),['src/file.js']);
  assert.equal(inverse.files[0].hunks[0].lines[0].text,'right');
  assert.equal(undoPreview(selectedEntries(changes,diff,[second])).files[0].kind,'deleted');
});
