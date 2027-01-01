import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { groupRecipients, nextHandle, parseMentions, validHandle } from '../src/group-handles.js';

test('handles are short plain names and @all stays reserved',()=>{
  for (const value of ['a','Nova','nova-2','Q_A','x'.repeat(32)]) assert(validHandle(value),value);
  for (const value of ['','@Nova','all','ALL','2nova','-a','a-','a_','a b','a.b','é','x'.repeat(33),'a\n',null,1,{},['Nova']])
    assert(!validHandle(value),String(value));
});

test('new handles are stable, unique without case and never run out',()=>{
  assert.equal(nextHandle([]),'Atlas');
  assert.equal(nextHandle(['atlas','PULSE']),'Nova');
  const used=[];
  for (let i=0;i<256;i++) used.push(nextHandle(used));
  assert.deepEqual(used.slice(0,3),['Atlas','Nova','Pulse']);
  assert.equal(new Set(used.map(value=>value.toLowerCase())).size,256);
  assert(used.every(validHandle));
  assert(used.includes('Atlas2'));
});

test('mentions are found in prose, once each, and @all is explicit',()=>{
  for (const [text,expected] of [
    ['@Nova please review',['Nova']], ['ask @nova, then @NOVA and @Pulse.',['nova','Pulse']],
    ['(@Nova) "@Pulse" **@Echo** _@Sage_ @Atlas\'s',['Nova','Pulse','Echo','Sage','Atlas']],
    ['@Atlas,@Nova\n@qa-2!',['Atlas','Nova','qa-2']], ['Hi @ALL',['all']],
    ['all of you',[]], ['@all-hands',['all-hands']], ['@allow',['allow']],
    ['me@nova.com a.b+c@Nova x@y',[]], ['@example.com',[]], ['https://x.dev/@nova http://u:p@nova/',[]],
    ['npm i @types/node',[]], ['@Nova@host @@Nova',[]], ['@Novaé',[]], ['@'+'x'.repeat(33),[]],
    ['`@Nova` and ```\n@Pulse\n``` but @Echo',['Echo']], ['```\n@Pulse',[]], ['@ Nova @2',[]], ['',[]], [null,[]],
  ]) assert.deepEqual(parseMentions(text),expected,String(text));
});

test('only a leading address switches the owner’s recipient, including multi-addresses and @all',()=>{
  const members=['Atlas','Nova','Qa-2'].map(handle=>({sessionId:handle[0],handle}));
  for (const [text,expected] of [
    ['hello',['Atlas']],['work with @Nova to improve the project further!',['Atlas']],
    ['ask @all for input',['Atlas']],['@Nova work with @Atlas',['Nova']],
    ['  @nOvA: check @Qa-2',['Nova']],['@Nova, @Qa-2 @nova go',['Nova','Qa-2']],
    ['@ALL please check',['Atlas','Nova','Qa-2']],['@Nova\n@Atlas is the lead',['Nova']],
    ['`@Nova` is a handle',['Atlas']],['@types/node update',['Atlas']],['@domain.com',['Atlas']],
    ['Use dev@nova.com and @other',['Atlas']],
  ]) assert.deepEqual(groupRecipients(text,members,'A').targets.map(m=>m.handle),expected,text);
  assert.equal(groupRecipients('@Missing hello',members,'A').unknown,'Missing');
  assert.equal(groupRecipients('@all @Missing',members,'A').unknown,'Missing');
  assert.equal(groupRecipients('work with @Atlas',members,'N').targets[0],members[1]);
  assert.deepEqual(groupRecipients('hello',[],null).targets,[]);
});

test('mention parsing stays quick on hostile text',()=>{
  const started=performance.now();
  for (const unit of ['@a-','@','_','_@a','`','```','@a ','-','@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'])
    parseMentions(unit.repeat(20000));
  assert(performance.now()-started<2000);
});

test('the handle module can load in a browser',()=>{
  assert(!/\bimport\b|\bprocess\b|\bBuffer\b|\brequire\b/.test(
    readFileSync(new URL('../src/group-handles.js',import.meta.url),'utf8')));
});
