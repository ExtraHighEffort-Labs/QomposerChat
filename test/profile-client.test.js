import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { defaults } from '../src/profile-schema.js';
import { createProfileClient, initialProfileSnapshot } from '../src/ui/profile-client.js';

const builtins = defaults.map(role=>({...role,origin:'builtin',enabled:true}));
const source = {id:'source',revision:'a'.repeat(32),route:'account',writable:true,tools:['read','grep','glob','edit','write']};
const library = {revision:4,roles:builtins,disabledPresets:[],unavailable:false,sources:[source],extension:'ready',busy:false};
const template = {name:'Formatter',instructions:'Follow the local style.\nKeep existing names.',preset:'edit'};
const role = {id:'b'.repeat(32),...template};
const saved = {...role,origin:'personal',enabled:false};
const save = {action:'save',revision:4,role};
const toggle = {action:'toggle',revision:4,id:'builtin-reader',enabled:false};
const delegate = {action:'delegate',confirmed:true,id:'c'.repeat(32),revision:4,roleId:'builtin-implementer',
  sourceId:source.id,sourceRevision:source.revision,task:'Private task',files:['src/example.js'],requestLimit:3,minutes:5,review:true};
const read = {...delegate,roleId:'builtin-reader',files:[],requestLimit:1,review:false};
const digest = 'd'.repeat(64);
const project = {kind:'project',sourceId:source.id};
const preview = {action:'preview',...project};
const pack = {...project,digest,roles:[template]};
const copy = {action:'import',...project,digest,index:0,revision:4};

// The simulated transport can return a response even after the signal aborts.
function fixture(t,root='/',onChange) {
  const calls = [], updates = [];
  const {window,document} = globalThis;
  globalThis.window = new EventTarget();
  globalThis.document = {querySelector:()=>({content:root})};
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(globalThis,'fetch',(path,options)=>{
    const reply = Promise.withResolvers();
    calls.push({path,options,body:JSON.parse(options.body),...reply});
    return reply.promise;
  });
  const client = createProfileClient(next=>{
    updates.push(next);
    onChange?.(next,client);
  });
  t.after(()=>{
    client.dispose();
    if (window===undefined) delete globalThis.window;
    else globalThis.window = window;
    if (document===undefined) delete globalThis.document;
    else globalThis.document = document;
  });
  return {
    calls,updates,client,get view(){return updates.at(-1);},
    async connect(data=library) {
      const disconnect = client.connect();
      assert.deepEqual(calls.at(-1).body,{action:'list'});
      calls.at(-1).resolve(Response.json(data));
      await tick();
      return disconnect;
    },
    async send(body,data,status=200) {
      const count = calls.length;
      const result = client.send(body);
      assert.equal(calls.length,count+1);
      assert.equal(updates.at(-1).pending,true);
      assert.deepEqual(calls.at(-1).body,body);
      calls.at(-1).resolve(Response.json(data,{status}));
      return result;
    },
    async refused(body,error) {
      const count = calls.length;
      const result = client.send(body);
      assert.ok(result instanceof Promise);
      assert.equal(calls.length,count);
      assert.equal(await result,false);
      if (error) assert.equal(updates.at(-1).error,error);
    },
  };
}

test('only one owner request runs at a time, with no automatic reads or retries',async t=>{
  const f = fixture(t,'/workspace/');
  await f.refused(delegate);
  assert.equal(await f.client.refresh(),false);
  const disconnect = await f.connect();
  assert.equal(f.client.connect(),disconnect);
  assert.deepEqual(f.view,{...library,pending:false});
  const start = f.client.send(delegate);
  await f.refused(delegate);
  await f.refused(toggle);
  assert.equal(await f.client.refresh(),false);
  const result = {...library,busy:true,started:delegate.id};
  f.calls.at(-1).resolve(Response.json(result));
  assert.equal(await start,true);
  assert.deepEqual(f.view,{...result,pending:false});
  t.mock.timers.tick(120000);
  assert.deepEqual(f.calls.map(c=>c.body),[{action:'list'},delegate]);
  for (const {path,options} of f.calls) {
    assert.equal(path,'/workspace/orbit/profiles');
    assert.equal(options.method,'POST');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.cache,'no-store');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
    assert.deepEqual(options.headers,{'content-type':'application/json','x-orbit-profiles':'1'});
  }
  assert.equal(await f.send({action:'list'},library),true);
  assert.equal(f.view.started,undefined);
  await f.refused(delegate,'stale_id');
  disconnect();
  assert.deepEqual(f.view,initialProfileSnapshot());
});

test('save, enable, edit, revoke a preset and remove each require the current library revision',async t=>{
  const f = fixture(t);
  await f.connect();
  const edited = {...role,instructions:'Follow style.'};
  for (const [body,updates] of [
    [save,{roles:[...builtins,saved]}],
    [{action:'toggle',id:role.id,revision:5,enabled:true},{roles:[...builtins,{...saved,enabled:true}]}],
    [{action:'save',role:edited,revision:6},{roles:[...builtins,{...saved,...edited}]}],
    [{action:'preset',revision:7,preset:'edit',enabled:false},{disabledPresets:['edit'],busy:true}],
    [{action:'remove',revision:8,id:role.id},{roles:builtins}],
  ]) {
    const {pending,error,...state} = f.view;
    const next = {...state,...updates,revision:body.revision+1};
    assert.equal(await f.send(body,next),true);
    assert.deepEqual(f.view,{...next,pending:false});
    await f.refused(body,'stale_revision');
  }
  await f.refused({...toggle,revision:9,id:role.id},'stale_id');
  await f.refused({action:'remove',revision:9,id:'builtin-reader'},'stale_id');
  await f.refused({...save,revision:9,role:defaults[0]},'invalid');
});

test('delegation never fills in missing consent or widens a preset, source, file list or budget',async t=>{
  const f = fixture(t);
  await f.connect();
  for (const body of [null,{},'list',{action:'constructor'},{action:'list',path:'other'},
    {...read,review:true,requestLimit:3},{...read,files:['src/example.js']},{...save,role:{...role,tools:[]}},
    {...delegate,get confirmed(){throw Error('not data');}},Object.create(delegate),
    ...[{confirmed:false},{confirmed:1},{confirmed:undefined},{id:'run'},{route:'account'},{task:' '},
      {task:'x'.repeat(4001)},{files:[]},{files:['../file']},{files:['x','X']},{review:1},
      {requestLimit:2},{requestLimit:51},{minutes:0},{minutes:61}].map(fields=>({...delegate,...fields})),
  ]) await f.refused(body,'invalid');
  await f.refused({...delegate,revision:3},'stale_revision');
  await f.refused({...delegate,sourceRevision:'e'.repeat(32)},'source_unavailable');
  await f.refused({...delegate,roleId:role.id},'profile_unavailable');
  for (const [changes,error] of [
    [{busy:true},'busy'],[{sources:[]},'source_unavailable'],
    [{sources:[{...source,writable:false}]},'permission_denied'],
    [{sources:[{...source,tools:['read']}]},'permission_denied'],
    [{disabledPresets:['edit']},'profile_unavailable'],
    [{roles:builtins.map(r=>({...r,enabled:false}))},'profile_unavailable'],
  ]) {
    const revision = f.view.revision+1;
    assert.equal(await f.send({action:'list'},{...library,...changes,revision}),true);
    await f.refused({...delegate,revision},error);
  }
  const revision = f.view.revision+1;
  const limited = {...library,revision,sources:[{...source,writable:false,tools:['read']}]};
  assert.equal(await f.send({action:'list'},limited),true);
  assert.equal(await f.send({...read,revision},{...limited,started:read.id}),true);
  assert.equal(f.calls.filter(c=>c.body.action==='delegate').length,1);
});

test('imports are bound to the explicitly reviewed kind, project, digest, index and current revision',async t=>{
  const f = fixture(t);
  await f.connect();
  await f.refused(copy,'stale_preview');
  await f.refused({...preview,path:'other'},'invalid');
  await f.refused({...preview,kind:'extension'},'invalid');
  await f.refused({...preview,sourceId:'other'},'source_unavailable');
  for (const change of [{digest:'e'.repeat(64)},{index:1},{revision:3},{kind:'extension',sourceId:undefined}]) {
    assert.equal(await f.send(preview,{...library,preview:pack}),true);
    assert.deepEqual(f.view.preview,pack);
    await f.refused({...copy,...change});
    assert.equal(f.view.preview,undefined);
  }
  assert.equal(await f.send(preview,{...library,preview:pack}),true);
  assert.equal(await f.send({action:'list'},{...library,preview:pack}),true);
  assert.equal(f.view.preview,undefined);
  await f.refused(copy,'stale_preview');
  for (const origin of [project,{kind:'extension'}]) {
    const action = {action:'preview',...origin};
    assert.equal(await f.send(action,{...library,preview:{...origin,digest,roles:[template]}}),true);
    const imported = {...saved,origin:origin.kind};
    const body = {action:'import',revision:4,...origin,digest,index:0};
    assert.equal(await f.send(body,{...library,revision:5,roles:[...builtins,imported]}),true);
    assert.equal(f.view.preview,undefined);
    await f.refused(body,'stale_revision');
    f.client.dispose();
    await f.connect();
  }
});

test('an invalid or replaced preview cannot be imported, including after a failed refresh',async t=>{
  const f = fixture(t);
  await f.connect();
  for (const change of [
    {sourceId:'another'},{kind:'extension'},{digest:'short'},{roles:[]},{roles:[template,template]},
    {roles:[{...template,preset:'other'}]},
  ]) {
    assert.equal(await f.send(preview,{...library,preview:{...pack,...change}}),false);
    assert.equal(f.view.preview,undefined);
    await f.refused(copy);
    assert.equal(await f.send({action:'list'},library),true);
  }
  assert.equal(await f.send(preview,{...library,preview:pack,sources:[{...source,revision:'e'.repeat(32)}]}),false);
  assert.equal(await f.send({action:'list'},{...library,extension:'untrusted'}),true);
  await f.refused({action:'preview',kind:'extension'},'untrusted');
  assert.equal(await f.send(preview,{...library,preview:pack}),true);
  assert.equal(await f.send({action:'list'},{}),false);
  assert.equal(f.view.preview,undefined);
  await f.refused(copy,'unavailable');
});

test('projection allows only role, source and preview fields, never server details or run inputs',async t=>{
  const f = fixture(t,'//other.example/');
  const clean = {...library,roles:[...builtins,saved]};
  const data = {...clean,pending:'private',started:delegate.id,preview:pack,raw:'private',
    roles:clean.roles.map(r=>({...r,command:'private'})),sources:[{...source,provider:'private'}]};
  await f.connect(data);
  assert.equal(f.calls[0].path,'/orbit/profiles');
  assert.deepEqual(f.view,{...clean,pending:false});
  const result = {...data,preview:{...pack,path:'private',roles:[{...template,script:'private'}]}};
  assert.equal(await f.send(preview,result),true);
  assert.deepEqual(f.view,{...clean,preview:pack,pending:false});
  assert.equal(await f.send(copy,{error:'duplicate_name',message:'private'},409),false);
  assert.equal(f.view.error,'duplicate_name');
  assert.equal(f.view.preview,undefined);
  assert.equal(await f.send(delegate,{error:'private'},409),false);
  assert.equal(f.view.error,'unconfirmed');
  assert.doesNotMatch(JSON.stringify(f.updates),/private|example\.js|confirmed":true/i);
});

test('a malformed or regressing library cannot replace the last good revision, even after storage loss',async t=>{
  const f = fixture(t);
  await f.connect();
  for (const fields of [
    {revision:-1},{revision:4.1},{revision:3},{revision:4,disabledPresets:['edit']},
    {revision:4,roles:[{...builtins[0],enabled:false},...builtins.slice(1)]},
    {roles:[{...builtins[0],instructions:'Changed'}]},{roles:[saved,saved]},
    {roles:[saved,{...saved,id:'d'.repeat(32),name:'FORMATTER'}]},{roles:[{...saved,origin:'other'}]},
    {roles:[{...saved,enabled:1}]},{roles:[{...saved,preset:'shell'}]},
    {sources:[source,source]},{unavailable:true},{busy:1},{extension:'unknown'},
    {disabledPresets:['read','read']},{disabledPresets:['other']},
    ...[{id:''},{route:'other'},{revision:'bad'},{writable:'yes'},{tools:['shell']},{tools:['read','read']}]
      .map(change=>({sources:[{...source,...change}]})),
  ]) {
    assert.equal(await f.send({action:'list'},{...library,revision:5,...fields}),false);
    assert.deepEqual(f.view,{...library,pending:false,error:'unavailable'});
    await f.refused(save,'unavailable');
  }
  const empty = {...library,revision:0,roles:[],unavailable:true};
  assert.equal(await f.send({action:'list'},empty),true);
  await f.refused({...save,revision:0},'storage_unavailable');
  assert.equal(await f.send({action:'list'},{...library,revision:2}),false);
  assert.equal(await f.send({action:'list'},library),true);
});

test('a stale library is read-only until refreshed, and changes to the display cannot grant consent',async t=>{
  const f = fixture(t);
  await f.connect({...library,disabledPresets:['edit']});
  f.view.disabledPresets.length = 0;
  f.view.revision++;
  await f.refused({...delegate,revision:5},'stale_revision');
  await f.refused(delegate,'profile_unavailable');
  assert.equal(await f.send(toggle,{error:'stale_revision'},409),false);
  await f.refused(save,'stale_revision');
  assert.equal(await f.send({action:'list'},{...library,revision:5}),true);
  await f.refused(delegate,'stale_revision');
  assert.equal(await f.send({...toggle,revision:5},{error:'invalid'},400),false);
  assert.equal(f.view.error,'invalid');
});

test('losing a source blocks old consent without preventing role revocation',async t=>{
  const f = fixture(t);
  await f.connect();
  assert.equal(await f.send(delegate,{error:'source_unavailable'},409),false);
  assert.deepEqual(f.view.sources,[]);
  await f.refused({...delegate,id:'e'.repeat(32)},'source_unavailable');
  const roles = builtins.map(r=>r.id===toggle.id ? {...r,enabled:false} : r);
  assert.equal(await f.send(toggle,{...library,revision:5,roles,sources:[]}),true);
  const refresh = f.client.refresh();
  assert.deepEqual(f.calls.at(-1).body,{action:'list'});
  const updated = {...source,route:'api-key',revision:'f'.repeat(32)};
  f.calls.at(-1).resolve(Response.json({...library,revision:5,roles,sources:[updated]}));
  assert.equal(await refresh,true);
  await f.refused({...delegate,id:'e'.repeat(32),revision:5},'source_unavailable');
});

test('only a matching acknowledgement can complete an owner write',async t=>{
  const f = fixture(t);
  await f.connect();
  const advanced = {...library,revision:5};
  for (const [body,reply] of [
    [save,library],[save,advanced],[save,{...advanced,roles:[...builtins,{...saved,enabled:true}]}],
    [toggle,advanced],[{action:'preset',preset:'edit',enabled:false,revision:4},advanced],
    [copy,{...advanced,roles:[...builtins,saved]}],[delegate,{...library,started:'f'.repeat(32)}],
  ]) {
    if (body===copy) assert.equal(await f.send(preview,{...library,preview:pack}),true);
    assert.equal(await f.send(body,reply),false);
    assert.deepEqual(f.view,{...library,pending:false,error:'unconfirmed'});
    await f.refused(body,'unconfirmed');
    assert.equal(await f.send({action:'list'},library),true);
  }
  const withRole = {...advanced,roles:[...builtins,saved]};
  assert.equal(await f.send(save,withRole),true);
  assert.equal(await f.send({action:'remove',id:saved.id,revision:5},{...withRole,revision:6}),false);
  assert.equal(f.view.error,'unconfirmed');
});

test('a lost receipt never replays a run, including after refresh and reconnect',async t=>{
  const f = fixture(t);
  await f.connect();
  const start = f.client.send(delegate);
  f.calls.at(-1).reject(Error('private network detail'));
  assert.equal(await start,false);
  await f.refused(delegate,'unconfirmed');
  await f.refused(toggle,'unconfirmed');
  t.mock.timers.tick(120000);
  assert.equal(f.calls.length,2);
  assert.equal(await f.send({action:'list'},library),true);
  await f.refused(delegate,'stale_id');
  f.client.dispose();
  await f.connect();
  await f.refused(delegate,'stale_id');
  assert.deepEqual(f.calls.map(c=>c.body.action),['list','delegate','list','list']);
  assert.doesNotMatch(JSON.stringify(f.updates),/private/i);
});

test('disconnect, disposal and sign-out erase state and late replies cannot affect a new connection',async t=>{
  const f = fixture(t);
  for (const reason of ['disconnect','dispose','signout',401,403]) {
    const disconnect = await f.connect();
    assert.equal(await f.send(preview,{...library,preview:pack}),true);
    const change = f.client.send(copy);
    const request = f.calls.at(-1);
    if (reason==='disconnect') disconnect();
    else if (reason==='dispose') f.client.dispose();
    else if (reason==='signout') window.dispatchEvent(new Event('orbit:signout'));
    else {
      request.resolve(new Response(null,{status:reason}));
      assert.equal(await change,false);
    }
    if (typeof reason==='string') assert.equal(request.options.signal.aborted,true);
    const empty = initialProfileSnapshot();
    if (reason!=='disconnect' && reason!=='dispose') empty.error = 'forbidden';
    assert.deepEqual(f.view,empty);
    await f.refused(copy);
    assert.equal(await f.client.refresh(),false);
    const newConnection = f.client.connect();
    const count = f.updates.length;
    disconnect();
    request.resolve(reason==='signout' ? Response.json({...library,revision:8}) : new Response(null,{status:403}));
    assert.equal(await change,false);
    assert.equal(f.updates.length,count);
    f.calls.at(-1).resolve(Response.json(library));
    await tick();
    assert.deepEqual(f.view,{...library,pending:false});
    newConnection();
  }
});

test('a synchronous sign-out while publishing pending state prevents dispatch',async t=>{
  let revoke = false;
  const f = fixture(t,'/',next=>{
    if (revoke && next.pending) window.dispatchEvent(new Event('orbit:signout'));
  });
  await f.connect();
  revoke = true;
  await f.refused(delegate,'forbidden');
  assert.equal(f.calls.length,1);
});
