import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import { parseReviewRequest } from '../src/review-route.js';
import * as ui from '../src/ui/review-view.js';

const turns = [{turn:0,files:1},{turn:7,files:1}];
const sessions = [{sessionId:'other',turns},{sessionId:'chat',turns}];
const rows = sessions.map(({sessionId})=>({id:sessionId,title:'Same name'}));
const removed = {type:'remove',old:8,new:null,text:'previous'};
const added = {type:'add',old:null,new:8,text:'current'};
const hunk = {id:'a'.repeat(32),header:'@@ -8,1 +8,1 @@',lines:[removed,added]};
const file = {file:'src/main.js',kind:'modified',hunks:[hunk]};
const data = {turn:0,revision:'b'.repeat(64),added:1,removed:1,files:[file],
  stale:false,canUndo:true,canFix:true,managed:false};
const diff = ui.reviewTurn('chat',0,data);
const draft = {hunkId:hunk.id,lineIndex:0,text:'Check this path'};
const preview = {ticket:'c'.repeat(48),added:1,removed:1,
  files:[{...file,hunks:[{...hunk,id:'d'.repeat(32),lines:[{...removed,text:'current'},{...added,text:'previous'}]}]}]};

test('session scope never falls through to another chat and turn zero stays selectable',()=>{
  const choices = ui.reviewSessions({sessions},rows);
  assert.notEqual(choices[0].label,choices[1].label);
  assert.deepEqual(ui.reviewSessions({sessions},rows,'missing'),[]);
  assert.deepEqual(ui.reviewSessions({sessions},rows,'chat').map(c=>c.sessionId),['chat']);
  assert.equal(ui.turnName(choices[0].turns[0].turn),'All retained turns');
  assert.equal(ui.turnName(7),'Turn 7');
  assert.throws(()=>ui.reviewSessions({sessions:[sessions[0],sessions[0]]},rows));
  assert.throws(()=>ui.reviewTurn('chat',7,data));
  assert.throws(()=>ui.reviewTurn('chat',0,{...data,added:2}));
  assert.throws(()=>ui.reviewTurn('chat',0,{...data,files:[{...file,hunks:[hunk,hunk]}]}));
});

test('file and hunk selection is immutable, preview and undo only send ordered IDs and the ticket',()=>{
  const extra = {...hunk,id:'e'.repeat(32),lines:[]};
  const both = ui.toggleHunks(new Set(),[hunk,extra],true);
  const one = ui.toggleHunks(both,[extra],false);
  assert.equal(both.size,2);
  assert.equal(one.size,1);
  assert.throws(()=>ui.previewRequest(diff,both));
  assert.throws(()=>ui.previewRequest(diff,new Set()));
  const request = {action:'preview',sessionId:'chat',turn:0,revision:data.revision,hunks:[hunk.id]};
  assert.deepEqual(ui.previewRequest(diff,one),request);
  assert.deepEqual(ui.undoRequest(diff,one,preview),{...request,action:'undo',ticket:preview.ticket});
  assert.throws(()=>ui.undoRequest(diff,one,{...preview,ticket:''}));
  assert.throws(()=>ui.undoRequest(diff,one,{...preview,files:[{...file,file:'different'}]}));
  assert.throws(()=>ui.undoRequest({...diff,stale:true},one,preview));
});

test('stale and read-only reviews still support copying old and new line references',()=>{
  for (const flags of [{stale:true},{stale:undefined},{canFix:false,canUndo:false}]) {
    const view = ui.reviewTurn('chat',0,{...data,...flags});
    assert.throws(()=>ui.fixRequest(view,[draft],12,20));
    assert.throws(()=>ui.previewRequest(view,new Set([hunk.id])));
    const notes = ui.feedback(view,[draft,{...draft,lineIndex:1,text:'Another'}]);
    assert.match(notes.text,/main\.js · old line 8\nCheck this path/);
    assert.match(notes.text,/main\.js · line 8\nAnother/);
    assert.doesNotMatch(notes.text,/previous|current/);
  }
});

test('fix limits, nonblank unique anchors and total text are validated before sending only allowed fields',()=>{
  for (const [n,m] of [[3,1],[12,20],[50,60]]) {
    assert.deepEqual(ui.fixRequest(diff,[{...draft,file:'ignored',text:'  '+draft.text}],n,m),{
      action:'fix',sessionId:'chat',turn:0,revision:data.revision,comments:[draft],requestLimit:n,minutes:m,
    });
  }
  for (const [n,m] of [[2,1],[51,20],[3,0],[3,61],[3.5,20],[12,NaN],['3',10]])
    assert.throws(()=>ui.fixRequest(diff,[draft],n,m));
  for (const invalid of [{text:'  '},{text:'a\0b'},{text:'x'.repeat(501)},{hunkId:'unknown'},{lineIndex:-1},{lineIndex:2}])
    assert.equal(ui.feedback(diff,[{...draft,...invalid}]),null);
  const many = {...diff,files:[{...file,hunks:[{...hunk,lines:Array(13).fill(added)}]}]};
  const drafts = Array.from({length:12},(_,lineIndex)=>({...draft,lineIndex,text:'x'.repeat(200)}));
  assert.equal(ui.fixRequest(many,drafts,3,1).comments.length,12);
  const long={...many,files:[{...many.files[0],file:'x'.repeat(250)}]};
  assert.equal(ui.feedback(long,drafts).tooLong,true);
  assert.throws(()=>ui.fixRequest(long,drafts,3,1));
  assert.equal(ui.feedback(many,[...drafts,{...draft,lineIndex:12}]),null);
  drafts[0].text+='x';
  for (const invalid of [[],drafts,[draft,draft]]) assert.throws(()=>ui.fixRequest(many,invalid,12,20));
});

// Run the actual dialog handlers in memory with synthetic hooks and transport.
const script = new Script(transformSync(readFileSync(new URL('../src/ui/review-panel.jsx',import.meta.url),'utf8'),
  {loader:'jsx',format:'cjs'}).code);
function panel(handle,sessionId='chat') {
  const module = {}, calls = [], state = [], window = new EventTarget(), clipboard = [];
  const dialog = {open:false,showModal(){this.open=true},close(){this.open=false}};
  let cursor,cleanup;
  script.runInNewContext({module,window,setTimeout,clearTimeout,AbortController,
    navigator:{clipboard:{writeText:text=>clipboard.push(text)}},
    require(name) {
      if (name==='./review-view.js') return ui;
      if (name==='./demo-panel.jsx') return {DemoPanel:()=>assert.fail('Demo is off')};
      assert.equal(name,'./review-api.js');
      return {reviewRequest:async(body,signal)=>{
        const request=parseReviewRequest(JSON.stringify(body));
        calls.push(request);
        return request.action==='list'?{sessions}:handle(request,signal);
      }};
    },
    React:{
      Fragment:'fragment',useId:()=>String(cursor++),
      useRef(value) { return state[cursor++] ??= {current:value}; },
      useLayoutEffect(fn) { cleanup ??= fn(); },
      useState(initial) {
        const i=cursor++;
        if (!(i in state)) state[i]=initial;
        return [state[i],next=>{state[i]=typeof next==='function'?next(state[i]):next}];
      },
      createElement(type,props,...children) {
        if (typeof type==='function') return type(props);
        if (type==='dialog') props.ref.current=dialog;
        if (typeof props?.ref==='function') props.ref({focus:()=>props.onFocus?.()});
        return {type,props,children:children.flat()};
      },
    },
  });
  function all(type) {
    cursor=0;
    const nodes=[];
    function walk(node) {
      if (!node?.type) return;
      if (node.type===type) nodes.push(node);
      node.children.forEach(walk);
    }
    walk(module.exports.ReviewPanel({rows,sessionId}));
    return nodes;
  }
  const button = label=>all('button').find(n=>n.children.includes(label))?.props;
  async function open() {
    button(sessionId?'Changes':'Review changes').onClick();
    await tick();
  }
  function comment() {
    button('+').onClick();
    all('textarea')[0].props.onChange({target:{value:draft.text}});
  }
  return {open,all,button,calls,comment,clipboard,dialog,signOut:()=>window.dispatchEvent(new Event('orbit:signout'))};
}

test('undo requires a preview and an explicit confirmation, locks repeats and refetches stale history',async()=>{
  let undone=false;
  const p=panel(body=>{
    if (body.action==='show') return {...data,stale:undone};
    if (body.action==='preview') return preview;
    undone=true;
    return {restored:1};
  });
  await p.open();
  assert.deepEqual(p.calls,[{action:'list'},{action:'show',sessionId:'chat',turn:0}]);
  assert.ok(p.button('Preview undo').disabled);
  p.all('input')[0].props.onChange({target:{checked:true}});
  p.button('Preview undo').onClick();
  await tick();
  assert.equal(undone,false);
  const confirm = p.button('Confirm undo').onClick;
  confirm(); confirm();
  await tick();
  assert.deepEqual(p.calls.map(c=>c.action),['list','show','preview','undo','show']);
  assert.equal(p.calls[3].ticket,preview.ticket);
  assert.deepEqual(p.calls[3].hunks,p.calls[2].hunks);
  assert.equal(p.button('Preview undo'),undefined);
  assert.equal(p.button('Fix in chat…'),undefined);
  p.comment();
  await p.button('Copy feedback').onClick();
  assert.match(p.clipboard[0],/old line 8/);
  assert.equal(p.calls.length,5);
});

test('drafts stay local until explicit spend consent and managed runs get distinct confirmation',async()=>{
  for (const managed of [true,false]) {
    const p=panel(body=>body.action==='show'?{...data,managed}:{id:'run',workerId:'worker'});
    await p.open();
    p.comment();
    p.button(managed?'Fix and review…':'Fix in chat…').onClick();
    assert.ok(p.button(managed?'Start fix and review':'Send follow-up'));
    const send=p.all('form').find(n=>n.props.onSubmit).props.onSubmit;
    const elements={requestLimit:{valueAsNumber:12},minutes:{valueAsNumber:20},consent:{checked:false}};
    const event={currentTarget:{elements},preventDefault(){}};
    send(event);
    assert.equal(p.calls.length,2);
    elements.consent.checked=true;
    send(event); send(event);
    await tick();
    assert.deepEqual(p.calls.slice(2),[ui.fixRequest(diff,[draft],12,20)]);
    assert.equal(p.button(managed?'Fix and review…':'Fix in chat…'),undefined);
  }
});

test('editing, removing, changing turns and escaping confirmation keep drafts local and scoped',async()=>{
  const p=panel(body=>({...data,turn:body.turn}));
  await p.open();
  const move=new Event('keydown',{cancelable:true});
  Object.assign(move,{key:'ArrowDown'});
  p.button('+').onKeyDown(move);
  assert.equal(move.defaultPrevented,true);
  assert.equal(p.all('button').filter(n=>n.props.className==='or-note')[1].props.tabIndex,0);
  p.comment();
  p.all('textarea')[0].props.onChange({target:{value:'Edited'}});
  p.button('Fix in chat…').onClick();
  const escape=new Event('cancel',{cancelable:true});
  p.all('dialog')[0].props.onCancel(escape);
  assert.equal(escape.defaultPrevented,true);
  assert.equal(p.all('textarea')[0].props.value,'Edited');
  assert.equal(p.calls.length,2);
  async function change(selectedIndex) {
    p.all('select')[1].props.onChange({target:{selectedIndex}});
    await tick();
  }
  await change(1);
  assert.equal(p.all('textarea').length,0);
  await change(0);
  assert.equal(p.all('textarea')[0].props.value,'Edited');
  p.button('Remove').onClick();
  assert.equal(p.all('textarea').length,0);
  assert.ok(p.button('Copy feedback').disabled);
  assert.deepEqual(p.calls.slice(2).map(body=>body.turn),[7,0]);
});

test('expired confirmation consumes the preview, blocks writes and preserves copyable drafts',async()=>{
  const p=panel(body=>{
    if (body.action==='show') return data;
    if (body.action==='preview') return preview;
    throw Object.assign(Error('private server error'),{code:'expired'});
  });
  await p.open();
  p.comment();
  p.all('input')[1].props.onChange({target:{checked:true}});
  p.button('Preview undo').onClick();
  await tick();
  p.button('Confirm undo').onClick();
  await tick();
  assert.equal(p.button('Confirm undo'),undefined);
  assert.equal(p.button('Preview undo'),undefined);
  assert.equal(p.button('Fix in chat…'),undefined);
  assert.match(p.all('p').find(n=>n.props?.role==='alert').children[0],/preview expired/);
  await p.button('Copy feedback').onClick();
  assert.match(p.clipboard[0],/Check this path/);
  p.signOut();
  await p.open();
  assert.equal(p.all('textarea').length,0);
});

test('sign-out aborts an in-flight show and a late result cannot reopen the review',async()=>{
  const wait=Promise.withResolvers();
  let signal;
  const p=panel((body,s)=>{signal=s;return wait.promise},null);
  await p.open();
  p.signOut();
  assert.equal(signal.aborted,true);
  wait.resolve(data);
  await tick();
  assert.equal(p.dialog.open,false);
  assert.equal(p.all('select').length,0);
  assert.equal(p.button('Preview undo'),undefined);
});
