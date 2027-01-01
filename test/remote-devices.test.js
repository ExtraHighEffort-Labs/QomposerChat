import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { remoteRoot } from '../src/ui/remote-path.js';
import { transformSync } from 'esbuild';
import { harness } from '../scripts/harness.js';

// Resolve the same native schema packages as the installed host, without
// building a runtime, opening a real domain or starting any native services.
const stock = harness();
const hooks = registerHooks({
  resolve(name,context,next) {
    if (context.parentURL === new URL('../src/remote-devices.js',import.meta.url).href &&
        ['zod','@deepseek-ai/dsh-storage-domain'].includes(name))
      return {url:pathToFileURL(stock.resolve(name)).href,shortCircuit:true};
    return next(name,context);
  },
});
const {openDeviceHistory} = await import('../src/remote-devices.js').finally(()=>hooks.deregister());
const deviceId = n=>n.toString(16).padStart(8,'0')+'-ffff-8fff-8fff-ffffffffffff';
const owner = id=>({id,principal:{kind:'owner'},interactions:'answer',signal:new AbortController().signal});
const live = [{source:'dsh/gateway',status:'live'}];

async function fixture(store={}) {
  const directory = new Map();
  let admit,observe,dispose;
  const ctx = {
    on(name,fn) {
      assert.equal(name,'webserver/upgrade');
      admit = fn;
      return ()=>{admit=null};
    },
    effect(start) { dispose = start(); },
    deviceHub:{
      get:id=>directory.get(id),
      lookup:peer=>directory.get(peer.deviceId),
      hasPresence:peer=>peer.present === true,
      observeLifecycle(fn) {
        observe = fn;
        fn({type:'snapshot',devices:[{id:deviceId(99),kind:'browser',states:live}],bindings:[]});
        return ()=>{observe=null};
      },
    },
    storageDomain:{async open(spec) {
      assert.equal(spec.name,'orbit_devices');
      return {
        global:{
          get:()=>store.data ?? spec.global.initial,
          async set(value) {
            await tick();
            assert.deepEqual(value,spec.global.schema.parse(value));
            store.data = structuredClone(value);
          },
        },
        async close() { store.closed=true; },
      };
    }},
  };
  const history = await openDeviceHistory(ctx);
  function visit(n,{peer=owner(n),type='identified',kind='phone',states=live,
    id=deviceId(n),present=true,upgrade=true}={}) {
    peer.present = present;
    peer.deviceId = id;
    if (upgrade) assert.equal(admit(null,null,null,peer,()=>42),42);
    directory.set(id,{id,kind,states,model:'untrusted',platform:'private',attributes:{sourceIp:'192.0.2.1'}});
    observe({type,peerId:peer.id,deviceId:id,previousId:'provisional'});
    return peer;
  }
  async function close() {
    await dispose();
    assert.equal(admit,null);
    assert.equal(observe,null);
    assert.equal(store.closed,true);
  }
  return {visit,directory,close,previous:history.previous,store};
}

test('only identified interactive owner browsers survive restart, with public fields only',async()=>{
  const a = await fixture();
  const phone = a.visit(1);
  a.visit(2,{peer:{...owner(2),principal:{kind:'member'}}});
  a.visit(3,{type:'bound'});
  a.visit(4,{states:[{source:'dsh/admission',status:'pending'}]});
  a.visit(5,{kind:'ssh'});
  a.visit(6,{id:'provisional'});
  a.visit(7,{peer:{...owner(7),interactions:'none'}});
  a.visit(8,{present:false});
  a.visit(9,{upgrade:false});
  a.visit(10,{peer:{...owner(10),signal:AbortSignal.abort()}});
  assert.deepEqual(a.previous(owner(20)),[]);
  await a.close();
  assert.equal(a.store.data.devices.length,1);
  const [row] = a.store.data.devices;
  assert.deepEqual(row,{id:phone.deviceId,name:'Phone browser',lastSeenAt:row.lastSeenAt});
  assert.ok(Number.isSafeInteger(row.lastSeenAt));
  const b = await fixture(a.store);
  assert.deepEqual(b.previous(owner(20)),[row]);
  assert.deepEqual(b.previous(undefined),[]);
  assert.deepEqual(b.previous({...owner(20),principal:{kind:'member'}}),[]);
  assert.deepEqual(b.previous({...owner(20),signal:AbortSignal.abort()}),[]);
  b.previous(owner(20))[0].name = 'mutated';
  assert.deepEqual(b.previous(owner(20)),[row]);
  b.directory.set(row.id,{...row,states:[{source:'dsh/gateway',status:'disconnected'}]});
  assert.deepEqual(b.previous(owner(20)),[]);
  await b.close();
  assert.deepEqual(b.previous(owner(20)),[]);
});

test('coalesced writes drain before disposal and retain 24 distinct recent profiles',async()=>{
  const f = await fixture();
  for (let i=1;i<=30;i++) f.visit(i);
  f.visit(20,{kind:'desktop'});
  f.directory.clear();
  const rows = f.previous(owner(42));
  assert.equal(rows.length,24);
  assert.equal(new Set(rows.map(row=>row.id)).size,24);
  assert.equal(rows[0].id,deviceId(20));
  assert.equal(rows[0].name,'Desktop browser');
  assert.equal(rows.at(-1).id,deviceId(7));
  await f.close();
  assert.deepEqual(f.store.data.devices,rows);
});

test('invalid persisted metadata is never exposed or allowed to block the dashboard',async()=>{
  const store = {data:{devices:[{id:deviceId(1),name:'192.0.2.1',lastSeenAt:1000}]}};
  const f = await fixture(store);
  assert.equal(store.closed,true);
  assert.deepEqual(f.previous(owner(1)),[]);
  const unavailable = await openDeviceHistory({storageDomain:{open:async()=>{throw Error()}}});
  assert.deepEqual(unavailable.previous(owner(1)),[]);
});

// Run the actual component and its dialog handlers against synthetic hooks.
const script = new Script(transformSync(readFileSync(new URL('../src/ui/previous-devices.jsx',import.meta.url),'utf8'),
  {loader:'jsx',format:'cjs'}).code);
async function panel({permission=true,result,currentDeviceId=deviceId(2)}={}) {
  const row = {id:deviceId(1),name:'Phone browser',lastSeenAt:1000};
  const directory = {hostId:'host',currentDeviceId,devices:[]};
  const module = {}, calls = [], state = [], dialog = {
    open:false,showModal(){this.open=true},close(){this.open=false},
  };
  let cursor,cleanup,withdraw;
  const ctx = {
    on:()=>()=>{},
    remoteAccess:{whenAccess(action,fn) {
      if (action === 'deviceHub/list') return fn();
      assert.equal(action,'deviceHub/requestLogout');
      withdraw = permission ? fn() : ()=>{};
      return withdraw;
    }},
    remote:{deviceHub:{
      list:async()=>({ok:true,value:directory}),
      async requestLogout(id,signal) {
        assert.equal(signal.aborted,false);
        calls.push(id);
        return result;
      },
    }},
  };
  script.runInNewContext({module,AbortSignal,AbortController,
    require:name=>{assert.equal(name,'./remote-path.js');return {remoteRoot};},
    fetch:async(path,options)=>{
      assert.equal(path,'/orbit/remote');
      assert.equal(options.method,'GET');
      assert.equal(options.mode,'same-origin');
      assert.equal(options.cache,'no-store');
      assert.equal(options.redirect,'error');
      return {ok:true,json:async()=>({devices:[{...row}]})};
    },
    React:{
      Fragment:'fragment',useId:()=>String(cursor++),
      useState(value) {
        const i = cursor++;
        if (!(i in state)) state[i] = value;
        return [state[i],v=>{state[i]=v}];
      },
      useRef(value) { return state[cursor++] ??= {current:value}; },
      useEffect(fn) { cleanup ??= fn(); },
      createElement(type,props,...children) {
        if (typeof type === 'function') return type(props);
        if (type === 'dialog') props.ref.current = dialog;
        return {type,props,children:children.flat()};
      },
    },
  });
  function render() {
    cursor = 0;
    const nodes = [];
    function walk(node) {
      if (!node?.type) return;
      nodes.push(node);
      node.children.forEach(walk);
    }
    walk(module.exports.PreviousDevices({ctx}));
    return {
      buttons:nodes.filter(n=>n.type === 'button').map(n=>n.props.onClick),
      message:nodes.find(n=>n.props?.role === 'status')?.children[0],
    };
  }
  render();
  await tick();
  return {render,row,directory,calls,withdraw,cleanup};
}

test('sign-out requires permission and an open, explicitly confirmed dialog',async()=>{
  const provisional = await panel({currentDeviceId:null});
  assert.equal(provisional.render().buttons.length,1);
  assert.match(provisional.render().message,/identifies this browser/);
  provisional.cleanup();
  const self = await panel({currentDeviceId:deviceId(1)});
  assert.equal(self.render().buttons.length,0);
  self.cleanup();
  const denied = await panel({permission:false});
  assert.equal(denied.render().buttons.length,1);
  denied.cleanup();
  const ui = await panel();
  const [,open,cancel,confirm] = ui.render().buttons;
  confirm();
  open();
  cancel();
  confirm();
  open();
  ui.withdraw();
  confirm();
  await tick();
  assert.deepEqual(ui.calls,[]);
  ui.cleanup();
});

test('reconnection, changed owner, host restart or a newer sighting cancel stale confirmations',async()=>{
  for (const change of [
    ui=>ui.directory.devices.push({id:ui.row.id}),
    ui=>{ui.directory.currentDeviceId=ui.row.id},
    ui=>{ui.directory.currentDeviceId=null},
    ui=>{ui.directory.hostId='replacement'},
    ui=>{ui.row.lastSeenAt++},
  ]) {
    const ui = await panel();
    const [,open,,confirm] = ui.render().buttons;
    open();
    change(ui);
    confirm();
    await tick();
    assert.deepEqual(ui.calls,[]);
    assert.match(ui.render().message,/No sign-out was requested/);
    ui.cleanup();
  }
});

test('only one native request is made and the reported outcome preserves uncertainty',async()=>{
  const device = deviceId(1);
  for (const [result,expected] of [
    [{ok:true,value:{status:'completed',deviceId:device}},/confirmed sign-out/],
    [{ok:true,value:{status:'failed',deviceId:device,issuers:[{state:'revoked'},{state:'failed'}]}},/partial/],
    [{ok:true,value:{status:'failed',deviceId:device,issuers:[{state:'partial'}]}},/partial/],
    [{ok:true,value:{status:'failed',deviceId:device,issuers:[{state:'failed'}]}},/failed/],
    [{ok:true,value:{status:'rejected',reason:'not-found'}},/No known sign-in/],
    [{ok:false,error:{code:'gateway/internal'}},/Couldn’t confirm/],
  ]) {
    const ui = await panel({result});
    const [,open,,confirm] = ui.render().buttons;
    open();
    confirm();
    confirm();
    await tick();
    assert.deepEqual(ui.calls,[device]);
    assert.match(ui.render().message,expected);
    ui.cleanup();
  }
});
