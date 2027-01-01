import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { harness } from '../scripts/harness.js';
import { defaults } from '../src/profile-schema.js';

// Use the pinned runtime's domain declaration and validator. Each fixture
// owns an isolated global slot and controls when a write becomes durable.
const stock=harness();
const hook=registerHooks({
  resolve(name,context,next) {
    if (context.parentURL===new URL('../src/profile-store.js',import.meta.url).href &&
        ['zod','@deepseek-ai/dsh-storage-domain'].includes(name))
      return {url:pathToFileURL(stock.resolve(name)).href,shortCircuit:true};
    return next(name,context);
  },
});
const {profileStore}=await import('../src/profile-store.js').finally(()=>hook.deregister());

function home(initial) {
  const state={value:initial,writes:0,closes:0};
  state.open=async spec=>{
    state.spec=spec;
    return {global:{
      get:()=>state.value??spec.global.initial,
      async set(value) {
        state.writes++;
        await state.beforeWrite?.();
        state.value=value;
      },
    },async close(){state.closes++;}};
  };
  return state;
}
function delayWrite(storage) {
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  storage.beforeWrite=()=>{
    started.resolve();
    return release.promise;
  };
  return {started:started.promise,finish:release.resolve};
}
const role=n=>({id:n.toString(16).padStart(32,'0'),name:'Role '+n,instructions:'Inspect the code.',preset:'research'});
const save=(revision,n=1)=>({action:'save',revision,role:role(n)});
const toggle=(revision,id,enabled)=>({action:'toggle',revision,id,enabled});
const select=(library,id)=>library.roles.find(item=>item.id===id);
const marker='private-run-marker';

test('built-in definitions stay fixed and only the owner overrides persist in this home',async()=>{
  const storage=home();
  const store=await profileStore(storage);
  assert.equal(storage.spec.name,'orbit_profiles');
  const initial=store.snapshot();
  assert.deepEqual(initial,{revision:0,roles:defaults.map(item=>({...item,enabled:true,origin:'builtin'})),
    disabledPresets:[],unavailable:false});
  const [reader,researcher]=defaults;
  initial.roles[0].instructions=marker;
  assert.equal(store.snapshot().roles[0].instructions,reader.instructions);
  assert(store.current(reader.id,0));
  await store.mutate(toggle(0,reader.id,false));
  const changed=await store.mutate({action:'preset',revision:1,preset:researcher.preset,enabled:false});
  assert(!store.current(reader.id,2));
  assert(!store.current(researcher.id,2));
  assert(select(changed,researcher.id).enabled);
  assert.deepEqual(storage.value,{revision:2,roles:[],disabledBuiltins:[reader.id],disabledPresets:[researcher.preset]});
  await store.close();

  const other=await profileStore(home());
  assert(other.current(reader.id,0));
  assert(other.current(researcher.id,0));
  await other.close();
  const restored=await profileStore(storage);
  assert.deepEqual(restored.snapshot(),changed);
  changed.disabledPresets.length=0;
  assert(!restored.current(researcher.id,2));
  await restored.mutate({action:'preset',revision:2,preset:researcher.preset,enabled:true});
  assert(restored.current(researcher.id,3));
  assert(!restored.current(reader.id,3));
  await restored.mutate(toggle(3,reader.id,true));
  assert(restored.current(reader.id,4));
  assert(!restored.current(researcher.id,3));
  await restored.close();
});

test('personal roles and imported copies require fresh enablement on every edit',async()=>{
  const storage=home();
  const store=await profileStore(storage);
  let revision=0;
  for (const [i,origin] of ['personal','project','extension'].entries()) {
    const original=role(i+1);
    const request=origin==='personal'?save(revision):{action:'import',origin,revision,role:{...original}};
    const create=store.mutate(request);
    request.role.instructions=marker;
    const added=await create;
    assert.equal(added.revision,++revision);
    const entry=select(added,original.id);
    assert.deepEqual(entry,{...original,origin,enabled:false});
    entry.enabled=true;
    assert(!store.current(original.id,revision));
    await store.mutate(toggle(revision++,original.id,true));
    assert(store.current(original.id,revision));
    const edited={...original,instructions:'Check the update.',preset:'write'};
    const result=await store.mutate({action:'save',revision:revision++,role:edited});
    assert.deepEqual(select(result,original.id),{...edited,origin,enabled:false});
    assert(!store.current(original.id,revision));
    assert(!store.current(original.id,revision-1));
  }
  assert(storage.spec.global.schema.safeParse(storage.value).success);
  assert(!JSON.stringify(storage.value).includes(marker));
  const expected=store.snapshot();
  await store.close();
  const restored=await profileStore(storage);
  assert.deepEqual(restored.snapshot(),expected);
  const {id}=role(1);
  await restored.mutate(toggle(revision++,id,true));
  await restored.mutate({action:'preset',revision:revision++,preset:'write',enabled:false});
  assert(!restored.current(id,revision));
  await restored.mutate({action:'remove',revision:revision++,id});
  assert(!select(restored.snapshot(),id));
  assert(!storage.value.roles.some(entry=>entry.id===id));
  await restored.close();
});

test('reject stale, conflicting and malformed requests without persisting run data or changing grants',async()=>{
  const storage=home();
  const store=await profileStore(storage);
  const first=await store.mutate(save(0));
  const {id}=defaults[0];
  let read=false;
  for (const request of [
    {...save(1),role:defaults[0]}, {action:'remove',id,revision:1}, {...save(1),task:marker},
    Object.create(save(1)), {...save(1),get role(){read=true;return role(2);}},
    {...save(1),role:{...role(1),enabled:true}}, {...save(1),role:{...role(1),instructions:''}},
    {...save(1),action:'import',origin:'personal'}, {...save(1),revision:1.5},
    toggle(1,id,1), {action:'preset',revision:1,preset:'shell',enabled:true},
  ]) await assert.rejects(store.mutate(request),{code:'invalid'});
  assert(!read);
  for (const name of [defaults[0].name.toUpperCase(),'Ｒｏｌｅ  1']) {
    await assert.rejects(store.mutate({...save(1),role:{...role(2),name}}),{code:'duplicate_name'});
  }
  await assert.rejects(store.mutate({...save(1),action:'import',origin:'extension'}),{code:'stale_id'});
  await assert.rejects(store.mutate(toggle(1,role(2).id,true)),{code:'stale_id'});
  await assert.rejects(store.mutate(save(0,2)),{code:'stale_revision'});
  await assert.rejects(store.mutate(save(2,2)),{code:'stale_revision'});
  assert.deepEqual(store.snapshot(),first);
  assert(store.current(id,1));
  assert.equal(storage.writes,1);
  await store.close();
});

test('the 32 saved slots are shared across origins, allow edits at capacity and free on removal',async()=>{
  const store=await profileStore(home());
  await store.mutate({...save(0,0),action:'import',origin:'project'});
  for (let n=1;n<32;n++) await store.mutate(save(n,n));
  await assert.rejects(store.mutate(save(32,32)),{code:'library_full'});
  await assert.rejects(store.mutate({...save(32,32),action:'import',origin:'extension'}),{code:'library_full'});
  await store.mutate({...save(32),role:{...role(1),name:'Renamed'}});
  await store.mutate({action:'remove',revision:33,id:role(0).id});
  const result=await store.mutate(save(34,32));
  assert.equal(result.roles.length,32+defaults.length);
  assert.equal(select(result,role(1).id).name,'Renamed');
  await store.close();
});

test('concurrent owner changes revoke immediately, publish only after durability and compare revisions in order',async()=>{
  const storage=home();
  const store=await profileStore(storage);
  const barrier=delayWrite(storage);
  const {id}=defaults[0];
  const first=store.mutate(toggle(0,id,false));
  assert(!store.current(id,0));
  await barrier.started;
  const second=assert.rejects(store.mutate(save(0)),{code:'stale_revision'});
  assert.equal(store.snapshot().revision,0);
  assert(select(store.snapshot(),id).enabled);
  assert.equal(storage.writes,1);
  barrier.finish();
  const [result]=await Promise.all([first,second]);
  assert.equal(storage.writes,1);
  assert.equal(result.revision,1);
  assert(!store.current(id,1));
  assert(!store.current(id,0));
  await store.mutate(toggle(1,id,true));
  assert(store.current(id,2));
  assert(!store.current(id,0));
  await store.close();
});

test('owner admission is checked at submission, before writing and before returning private data',async()=>{
  const storage=home();
  const store=await profileStore(storage);
  let allowed=true;
  const admitted=()=>allowed;
  const revoked=store.mutate(save(0),admitted);
  allowed=false;
  await assert.rejects(revoked,{code:'forbidden'});
  await assert.rejects(store.mutate(save(0),admitted),{code:'forbidden'});
  await assert.rejects(store.mutate(save(0),()=>{throw Error(marker);}),{code:'forbidden',message:'forbidden'});
  assert.equal(storage.writes,0);
  assert(store.current(defaults[0].id,0));

  allowed=true;
  const barrier=delayWrite(storage);
  const started=store.mutate(save(0),admitted);
  await barrier.started;
  const queued=store.mutate(save(0,2),admitted);
  allowed=false;
  barrier.finish();
  await Promise.all([started,queued].map(write=>assert.rejects(write,{code:'forbidden'})));
  assert.equal(storage.writes,1);
  assert.equal(store.snapshot().revision,1);
  assert(!store.current(role(1).id,1));
  await store.close();
});

test('close revokes grants synchronously, drains a started write once and refuses queued or later mutations',async()=>{
  const idle=home();
  const unused=await profileStore(idle);
  const pending=unused.mutate(save(0));
  await Promise.all([unused.close(),assert.rejects(pending,{code:'storage_unavailable'})]);
  assert.equal(idle.writes,0);
  assert.equal(idle.closes,1);

  const storage=home();
  const store=await profileStore(storage);
  const barrier=delayWrite(storage);
  const started=store.mutate(save(0));
  await barrier.started;
  const queued=store.mutate(save(0,2));
  const closing=store.close();
  assert.equal(store.close(),closing);
  assert.equal(storage.closes,0);
  assert(store.snapshot().unavailable);
  assert(!store.current(defaults[0].id,0));
  barrier.finish();
  await Promise.all([closing,...[started,queued].map(write=>assert.rejects(write,{code:'storage_unavailable'}))]);
  assert.equal(storage.writes,1);
  assert.equal(storage.closes,1);
  assert.equal(storage.value.revision,1);
  await assert.rejects(store.mutate(save(1)),{code:'storage_unavailable'});
  assert(!store.current(defaults[0].id,1));
});

test('bad storage never falls back to enabled defaults or writes over a damaged library',async()=>{
  const entry={...role(1),origin:'project',enabled:true};
  const good={revision:3,disabledBuiltins:[],disabledPresets:[],roles:[entry]};
  const damaged=[
    {revision:Number.MAX_SAFE_INTEGER+1}, {disabledBuiltins:['unknown']}, {disabledPresets:['read','read']},
    {roles:[{...entry,instructions:' '}]}, {roles:[{...entry,task:marker}]}, {roles:[{...entry,origin:'builtin'}]},
    {roles:[entry,{...entry,name:'Duplicate ID'}]}, {roles:[{...entry,name:defaults[0].name}]},
  ];
  for (const storage of [{open(){throw Error(marker);}},...damaged.map(change=>home({...good,...change}))]) {
    const store=await profileStore(storage);
    assert.deepEqual(store.snapshot(),{revision:0,roles:[],disabledPresets:[],unavailable:true});
    assert(!store.current(defaults[0].id,0));
    assert(!store.current(entry.id,3));
    await assert.rejects(store.mutate(save(0)),{code:'storage_unavailable'});
    assert(!storage.writes);
    await store.close();
  }
  const storage=home(good);
  const store=await profileStore(storage);
  assert(store.current(entry.id,3));
  storage.beforeWrite=()=>{throw Error(marker);};
  const writes=[store.mutate(toggle(3,entry.id,false)),store.mutate(save(3,2))];
  await Promise.all(writes.map(write=>assert.rejects(write,{code:'storage_unavailable',message:'storage_unavailable'})));
  assert.equal(storage.writes,1);
  assert(store.snapshot().unavailable);
  assert(!store.current(entry.id,3));
  await assert.rejects(store.mutate(save(3,2)),{code:'storage_unavailable'});
  await store.close();
});
