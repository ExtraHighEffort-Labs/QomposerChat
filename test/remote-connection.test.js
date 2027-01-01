import assert from 'node:assert/strict';
import test from 'node:test';
import { watchRemote } from '../src/ui/remote-connection.js';

const build = '0123456789abcdef', next = 'abcde0123456789f';
const response = (body, status=200) => ({status,ok:status===200,json:async()=>body});

test('a prefixed mount keeps reload and status on the original deployment',async t=>{
  const f=fixture(t);
  const original=f.host.document.querySelector;
  f.host.document.querySelector=selector=>selector==='meta[name="orbit-root"]'?{content:'/studio/'}:original(selector);
  f.host.location.pathname='/studio/';
  f.restart();
  await f.tick(response({build:next}));
  assert.equal(f.calls[0].path,'/studio/orbit/remote');
  assert.deepEqual(f.pages,['https://orbit.invalid/studio/']);
});

test('an unfocused unsent or rich draft defers reload on a build change',async t=>{
  const f=fixture(t),get=f.ctx.get;
  f.ctx.get=name=>name==='uiWorkspace'?{orbitResume:{hasInput:()=>true}}:get(name);
  f.restart();
  await f.tick(response({build:next}));
  assert.equal(f.status,'reload');
  assert.equal(f.pages.length,0);
});

function fixture(t,{ready=true,online=true,remote=true}={}) {
  let state = 'connected', reconnects = 0, signouts = 0;
  const timers = new Map(), observers = new Set();
  const calls = [], pages = [], messages = [], replies = [];
  const host = Object.assign(new EventTarget(), {
    location:new URL('https://orbit.invalid/?token=fixture#pair'),
    history:{replaceState(_state,_title,url) { host.location.href = url; }},
    navigator:{onLine:online},
    document:{
      querySelector(selector) {
        if (selector === 'meta[name="orbit-build"]') return {content:build};
        if (selector === 'meta[name="orbit-remote"][content="on"]' && remote) return {content:'on'};
      },
    },
    setTimeout(fn,delay) { const key = Symbol(); timers.set(key,{fn,delay}); return key; },
    clearTimeout(key) { timers.delete(key); },
    async fetch(path,options) {
      calls.push({path,...options});
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? response({build});
    },
  });
  host.location.reload = () => pages.push(host.location.href);
  host.addEventListener('orbit:signout',()=>signouts++);
  const connection = {
    state:{
      subscribe(fn) { observers.add(fn); return ()=>observers.delete(fn); },
      getSnapshot:()=>state,
    },
    reconnect() { reconnects++; },
  };
  const ctx = {sessions:{list:{}},get:key=>key === 'connection' ? connection : undefined};
  const watcher = watchRemote(host,ctx,ready,value=>messages.push(value));
  t.after(()=>watcher?.stop());
  return {
    watcher, host, ctx, calls, pages, messages, timers, observers,
    get signouts() { return signouts; },
    get reconnects() { return reconnects; },
    get status() { return messages.at(-1); },
    transition(value) { state = value; for (const notify of observers) notify(); },
    restart(value=next) { host.dispatchEvent(new CustomEvent('orbit:restart',{detail:{build:value}})); },
    network(value) {
      host.navigator.onLine = value;
      host.dispatchEvent(new Event(value ? 'online' : 'offline'));
    },
    tick(reply) {
      assert.equal(timers.size,1);
      const [key,{fn,delay}] = timers.entries().next().value;
      assert.ok(delay >= 0 && delay <= 10000);
      timers.delete(key);
      replies.push(reply);
      return fn();
    },
  };
}

test('no healthy polling, unsupported hosts do not connect',t=>{
  const f = fixture(t);
  f.restart('https://elsewhere.invalid');
  assert.equal(f.timers.size,0);
  assert.equal(f.calls.length,0);
  assert.equal(fixture(t,{remote:false}).watcher,undefined);
  for (const overrides of [{location:{protocol:'file:'}},{dshDesktop:{}},{__DSH_TRANSPORT__:{}},{fetch:null}]) {
    assert.equal(watchRemote({...f.host,...overrides},f.ctx,true,assert.fail),undefined);
  }
  assert.equal(watchRemote(undefined,f.ctx,true,assert.fail),undefined);
});

test('native socket loss is observed even with a ready session list',async t=>{
  const f = fixture(t);
  f.transition('connecting');
  await f.tick(new TypeError('temporarily unavailable'));
  assert.equal(f.status,'reconnecting');
  await f.tick();
  assert.equal(f.status,'reconnecting');
  f.transition('connected');
  await f.tick();
  assert.equal(f.status,'');
  assert.equal(f.timers.size,0);
  assert.equal(f.reconnects,0);
  assert.deepEqual(f.pages,[]);
  for (const {signal,...call} of f.calls) {
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(call,{
      path:'/orbit/remote',method:'GET',mode:'same-origin',credentials:'same-origin',
      cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    });
  }
});

test('fast native recovery stays quiet but checks for a changed build',async t=>{
  const f = fixture(t);
  f.transition('connecting');
  f.transition('connected');
  await f.tick();
  assert.deepEqual(f.messages.filter(Boolean),[]);
  f.transition('connecting');
  f.transition('connected');
  await f.tick(response({build:next,url:'https://elsewhere.invalid'}));
  assert.deepEqual(f.pages,['https://orbit.invalid/']);
  assert.equal(f.observers.size,0);
  assert.equal(f.timers.size,0);
});

test('restart survives an in-flight request, an old server and a temporary outage',async t=>{
  const f = fixture(t);
  f.transition('connecting');
  const stale = Promise.withResolvers();
  const pending = f.tick(stale.promise);
  f.restart();
  assert.equal(f.calls[0].signal.aborted,true);
  stale.resolve(response(null,401));
  await pending;
  assert.equal(f.signouts,0);
  await f.tick(response({build,updating:true}));
  await f.tick(new Error('server down'));
  f.transition('connected');
  await f.tick();
  assert.equal(f.status,'restarting');
  assert.deepEqual(f.pages,[]);
  await f.tick(response({build:next}));
  f.network(true);
  f.restart();
  assert.deepEqual(f.pages,['https://orbit.invalid/']);
  assert.equal(f.timers.size,0);
});

test('an offline handoff resumes when online without losing the target',async t=>{
  const f = fixture(t,{online:false,ready:false});
  f.restart();
  f.watcher.setReady(true);
  assert.equal(f.status,'offline');
  assert.equal(f.timers.size,0);
  f.network(true);
  await f.tick();
  assert.equal(f.status,'restarting');
  f.network(false);
  assert.equal(f.timers.size,0);
  f.network(true);
  await f.tick(response({build:next}));
  assert.deepEqual(f.pages,['https://orbit.invalid/']);
});

test('a refused restart or rollback ends cleanly on the original build',async t=>{
  for (const reason of ['rollback','failed','invalid_stage',null]) {
    const f = fixture(t);
    f.restart();
    for (let i=0;i<(reason ? 1 : 9);i++) await f.tick(response({build,reason,updating:false}));
    assert.equal(f.status,reason === 'rollback' ? 'rollback' : 'unchanged');
    assert.equal(f.timers.size,0);
    assert.deepEqual(f.pages,[]);
  }
});

test('socket flapping cannot renew the restart budget',async t=>{
  const f = fixture(t);
  f.restart();
  for (let i=0;i<9;i++) {
    f.transition('connecting');
    f.transition('connected');
    await f.tick();
  }
  assert.equal(f.status,'unchanged');
  assert.equal(f.timers.size,0);
});

test('sign-out notifies the draft handler once and stops without navigating',async t=>{
  for (const code of [401,403]) {
    const f = fixture(t);
    f.restart();
    await f.tick(response(null,code));
    f.network(false);
    f.network(true);
    f.transition('connecting');
    f.restart();
    f.watcher.retry();
    assert.equal(f.signouts,1);
    assert.equal(f.status,'signin');
    assert.equal(f.timers.size,0);
    assert.deepEqual(f.pages,[]);
  }
});

test('unexpected responses and timeouts back off and stop until a retry',async t=>{
  const f = fixture(t,{ready:false});
  const delays = [];
  for (let i=0;i<9;i++) {
    delays.push(f.timers.values().next().value.delay);
    await f.tick([response(null,503),response({build:'not a build'}),new DOMException('','TimeoutError')][i%3]);
  }
  assert.deepEqual(delays,[2500,1000,2000,4000,8000,10000,10000,10000,10000]);
  assert.equal(f.status,'unavailable');
  assert.equal(f.timers.size,0);
  assert.deepEqual(f.pages,[]);
  f.watcher.retry();
  assert.equal(f.reconnects,1);
  f.watcher.setReady(true);
  await f.tick();
  assert.equal(f.status,'');
});

test('a stalled native transport gets one nudge and can recover after retries end',async t=>{
  const f = fixture(t);
  f.transition('connecting');
  for (let i=0;i<9;i++) await f.tick();
  assert.equal(f.reconnects,1);
  assert.equal(f.timers.size,0);
  f.transition('connected');
  await f.tick();
  assert.equal(f.status,'');
  assert.deepEqual(f.pages,[]);
});

test('focused forms and nonempty editors defer a build refresh to the user',async t=>{
  for (const field of [{matches:()=>true},{isContentEditable:true,closest:()=>true,textContent:'draft'}]) {
    const f = fixture(t);
    f.host.document.activeElement = field;
    f.restart();
    await f.tick(response({build:next}));
    assert.equal(f.status,'reload');
    assert.deepEqual(f.pages,[]);
    f.watcher.reload();
    assert.deepEqual(f.pages,['https://orbit.invalid/']);
  }
});

test('unmount cancels the request and ignores even late success',async t=>{
  const f = fixture(t);
  const stale = Promise.withResolvers();
  f.restart();
  const pending = f.tick(stale.promise);
  f.watcher.stop();
  stale.resolve(response({build:next}));
  await pending;
  f.restart();
  assert.equal(f.calls[0].signal.aborted,true);
  assert.deepEqual(f.pages,[]);
  assert.equal(f.observers.size,0);
  assert.equal(f.timers.size,0);
});
