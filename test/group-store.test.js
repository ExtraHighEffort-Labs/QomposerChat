import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { groupLimits, openGroupStore } from '../src/group-store.js';

const windows=process.platform==='win32';
const code=value=>({code:value,message:value});
const say=(text,extra)=>({kind:'user',sessionId:null,handle:'You',text,mentions:[],root:'root-1',hop:0,...extra});

function fixture(t) {
  const base=mkdtempSync(join(realpathSync.native(tmpdir()),'group-store-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const home=join(base,'home'), dir=join(home,'pro','groups');
  const file=()=>join(dir,readdirSync(dir).find(name=>name.endsWith('.json')));
  return {base,home,dir,file,store:openGroupStore(home)};
}

test('reads, no-ops and invalid requests leave no storage behind',async t=>{
  const {home,store}=fixture(t);
  const empty={revision:0,members:[],messages:[]};
  assert.deepEqual(await store.read('w'),empty);
  assert.deepEqual(await store.ensure('w',[]),empty);
  assert.deepEqual(await store.forget('w','s'),empty);
  for (const id of [null,'','a b','a\0','x'.repeat(513),'\udfff',{}]) await assert.rejects(store.read(id),code('invalid'));
  for (const ids of [null,'s',[''],[1],Array(4097).fill('s')]) await assert.rejects(store.ensure('w',ids),code('invalid'));
  for (const bad of [null,{},say(''),say(' \n'),say(5),say('\udfff'),say('x'.repeat(groupLimits.textBytes+1)),
    say('x',{kind:'tool'}),say('x',{handle:'@You'}),say('x',{handle:'all'}),say('x',{sessionId:undefined}),
    say('x',{mentions:'Nova'}),say('x',{mentions:['@Nova']}),say('x',{mentions:['Nova','nova']}),
    say('x',{root:''}),say('x',{root:null}),say('x',{hop:-1}),say('x',{hop:1.5}),say('x',{hop:1001})])
    await assert.rejects(store.append('w',bad),code('invalid'));
  await assert.rejects(store.append('w',say('x',{sessionId:'s'})),code('unknown_member'));
  await assert.rejects(store.update('w','s',{role:'qa'}),code('unknown_member'));
  await assert.rejects(store.seen('w','s',0),code('unknown_member'));
  assert(!existsSync(home));
});

test('members, edits, messages and cursors survive a reopen with an exact shape',async t=>{
  const {home,dir,store,file}=fixture(t);
  const first=await store.ensure('w',['s1','s2','s1']);
  assert.deepEqual(first,{revision:1,messages:[],members:['s1','s2'].map((sessionId,i)=>({sessionId,
    handle:['Atlas','Nova'][i],name:['Atlas','Nova'][i],role:null,model:null,provider:null,effort:null,seen:0}))});
  assert.deepEqual(await store.ensure('w',['s2']),first);
  const before=Date.now();
  let state=await store.append('w',say('Hi @all\r\nand @Nova',{mentions:['all','Nova'],extra:'dropped'}));
  assert.deepEqual(Object.keys(state.messages[0]),['seq','time','kind','sessionId','handle','text','mentions','root','hop']);
  assert(state.messages[0].time>=before && state.messages[0].time<=Date.now());
  assert.equal(state.messages[0].text,'Hi @all\nand @Nova');
  state=await store.append('w',say('Done',{kind:'agent',sessionId:'s1',handle:'Atlas',hop:1}));
  assert.deepEqual(state.messages.map(item=>item.seq),[1,2]);
  await store.update('w','s2',{handle:'@Rex',role:' Reviewer ',model:'m',provider:'p',effort:'high'});
  state=await store.seen('w','s2',2);
  assert.deepEqual(state.members[1],{sessionId:'s2',handle:'Rex',name:'Rex',role:'Reviewer',
    model:'m',provider:'p',effort:'high',seen:2});
  assert.equal(state.revision,5);
  assert.deepEqual(await store.seen('w','s2',1),state);
  await assert.rejects(store.seen('w','s2',3),code('invalid'));
  assert.deepEqual(await openGroupStore(home).read('w'),state);
  state.members[0].handle='Mutated';
  assert.equal((await store.read('w')).members[0].handle,'Atlas');
  assert.equal(readdirSync(dir).length,1);
  assert.match(file(),/[a-f0-9]{64}\.json$/);
});

test('legacy group records keep history, lead identity and send-time recipients across renames and deletion',async t=>{
  const {home,store,file}=fixture(t);
  await store.ensure('w',['s1','s2']);
  await store.append('w',say('legacy message'));
  const group=openGroupStore(home);
  await assert.rejects(group.setLead('w','foreign'),code('unknown_member'));
  const lead=await group.setLead('w','s2');
  assert.deepEqual(await group.setLead('w','s2'),lead);
  await group.append('w',say('ask @Atlas',{mentions:['Nova']}));
  await group.append('w',say('On it.',{kind:'agent',sessionId:'s2',handle:'Nova',mentions:['You']}));
  await group.update('w','s2',{handle:'Echo'});
  const state=await openGroupStore(home).read('w');
  assert.equal(state.members[0].sessionId,'s2');
  assert.deepEqual(state.messages.map(m=>m.mentions),[[],['Nova'],['You']]);
  assert.deepEqual(Object.keys(state),['revision','members','messages']);
  for (const item of state.messages)
    assert.deepEqual(Object.keys(item),['seq','time','kind','sessionId','handle','text','mentions','root','hop']);
  await group.forget('w','s2');
  assert.equal((await openGroupStore(home).read('w')).members[0].sessionId,'s1');
  assert(!readFileSync(file(),'utf8').includes('"s2"'));
});

test('partial edits keep other fields and reject collisions, @all and unknown fields',async t=>{
  const {store}=fixture(t);
  await store.ensure('w',['s1','s2']);
  await store.update('w','s1',{name:'Lead',role:'qa'});
  let state=await store.update('w','s1',{handle:'atlas',role:null});
  assert.deepEqual([state.members[0].handle,state.members[0].name,state.members[0].role],['atlas','Lead',null]);
  assert.deepEqual(await store.update('w','s1',{handle:'atlas',model:undefined}),state);
  await assert.rejects(store.update('w','s1',{handle:'NOVA'}),code('handle_taken'));
  for (const patch of [null,[],{handle:'all'},{handle:'@ALL'},{handle:null},{handle:'a b'},{seen:1},{sessionId:'x'},
    {name:'x'.repeat(81)},{name:'a\nb'},{name:5},{role:'a\u202eb'},{model:'sk-proj-example12345'}])
    await assert.rejects(store.update('w','s1',patch),code('invalid'));
  assert.deepEqual(await store.read('w'),state);
  state=await store.update('w','s1',{name:''});
  assert.equal(state.members[0].name,'atlas');
});

test('forget removes identity and cursor, keeps attribution and never reuses the name',async t=>{
  const {store,file}=fixture(t);
  await store.ensure('w',['private-session','s2']);
  await store.append('w',say('Mine',{kind:'agent',sessionId:'private-session',handle:'Atlas'}));
  const state=await store.forget('w','private-session');
  assert.deepEqual(state.members.map(item=>item.sessionId),['s2']);
  assert.deepEqual([state.messages[0].sessionId,state.messages[0].handle],[null,'Atlas']);
  assert(!readFileSync(file(),'utf8').includes('private-session'));
  assert.deepEqual(await store.forget('w','private-session'),state);
  await assert.rejects(store.append('w',say('Late',{kind:'agent',sessionId:'private-session',handle:'Atlas'})),
    code('unknown_member'));
  assert.equal((await store.ensure('w',['s3'])).members[1].handle,'Pulse');
});

test('common credentials and terminal controls never reach the disk',async t=>{
  const {store,file}=fixture(t);
  const {messages:[item]}=await store.append('w',say(['ghp_neverprint123456','GITHUB_TOKEN=neverprint','"apiKey": "neverprint"',
    '--password neverprint','Authorization: Bearer neverprint123','https://me:neverprint@host/','https://x/?code=neverprint',
    'password is neverprint1','eyJneverprint.abc.def','-----BEGIN RSA PRIVATE KEY-----\nneverprint',
  ].join('\n')));
  assert(!item.text.includes('neverprint') && item.text.includes('[redacted]'));
  assert(!readFileSync(file(),'utf8').includes('neverprint'));
  const plain='Use token: string, 128 tokens, password is required 👩‍💻\n\tnext';
  const state=await store.append('w',say('\u001b'+plain+'\u202e'));
  assert.equal(state.messages[1].text,plain);
});

test('workspaces are independent and their IDs never become filenames',async t=>{
  const {base,dir,store}=fixture(t);
  const ids=['w1','../../escape','W1','C:\\x'];
  await Promise.all(ids.map((id,i)=>store.ensure(id,['s'+i])));
  for (const [i,id] of ids.entries())
    assert.deepEqual((await store.read(id)).members.map(item=>[item.sessionId,item.handle]),[['s'+i,'Atlas']]);
  assert.equal(readdirSync(dir).length,4);
  assert(readdirSync(dir).every(name=>/^[a-f0-9]{64}\.json$/.test(name)));
  assert.deepEqual(readdirSync(base),['home']);
});

test('member, count and byte limits keep a valid recent transcript',async t=>{
  const {home,file,store}=fixture(t);
  const ids=Array.from({length:groupLimits.members},(_,i)=>'s'+i);
  const full=await store.ensure('w',ids);
  await assert.rejects(store.ensure('w',['extra']),code('limit'));
  assert.deepEqual(await store.read('w'),full);
  const text='"'.repeat(groupLimits.textBytes);
  let state;
  for (let i=0;i<35;i++) state=await store.append('w',say(text));
  assert.equal(state.messages.at(-1).seq,35);
  assert(state.messages.length>20 && state.messages.length<35);
  assert(statSync(file()).size<=groupLimits.recordBytes);
  assert.deepEqual(await openGroupStore(home).read('w'),state);
});

test('the transcript keeps the newest messages at its count limit',async t=>{
  const {home,store,file}=fixture(t);
  await store.append('w',say('m1'));
  // Fill the same published file in place, one message short of the limit.
  const {checksum,...record}=JSON.parse(readFileSync(file()));
  const [first]=record.messages;
  record.messages=Array.from({length:groupLimits.messages-1},(_,i)=>({...first,seq:i+1,text:'m'+(i+1)}));
  const digest=createHash('sha256').update(JSON.stringify(record)).digest('hex');
  assert.notEqual(digest,checksum);
  writeFileSync(file(),JSON.stringify({...record,checksum:digest}));
  let state;
  for (let i=0;i<3;i++) state=await store.append('w',say('new'+i));
  assert.equal(state.messages.length,groupLimits.messages);
  assert.deepEqual([state.messages[0].seq,state.messages.at(-1).seq],[3,groupLimits.messages+2]);
  assert.equal(state.messages[0].text,'m3');
  assert.deepEqual(await openGroupStore(home).read('w'),state);
});

test('concurrent stores and processes lose no writes, and reads stay consistent',async t=>{
  const {home,dir,store}=fixture(t);
  const other=openGroupStore(home);
  const url=new URL('../src/group-store.js',import.meta.url).href;
  const child=name=>promisify(execFile)(process.execPath,['--input-type=module','-e',`
    const {openGroupStore}=await import(${JSON.stringify(url)});
    const store=openGroupStore(process.argv[1]);
    for (let i=0;i<5;i++) await store.append('w',${JSON.stringify(say(name))});`,home],{windowsHide:true});
  const reads=(async()=>{ for (let i=0;i<15;i++) await other.read('w'); })();
  await Promise.all([child('p1'),child('p2'),reads,
    ...Array.from({length:10},(_,i)=>(i%2 ? store : other).append('w',say('in'+i))),
    ...Array.from({length:4},(_,i)=>(i%2 ? store : other).ensure('w',['s'+i]))]);
  const state=await other.read('w');
  assert.deepEqual(state,await store.read('w'));
  assert.deepEqual(state.messages.map(item=>item.seq),Array.from({length:20},(_,i)=>i+1));
  assert.equal(new Set(state.members.map(item=>item.handle)).size,4);
  assert.equal(state.revision,24);
  assert.equal(readdirSync(dir).length,1);
});

test('damaged, copied and linked records fail closed without being replaced',async t=>{
  const {base,home,file,store}=fixture(t);
  await store.ensure('w',['s1']);
  const path=file(), good=readFileSync(path);
  const refuse=async()=>{
    const before=readFileSync(path);
    await assert.rejects(store.read('w'),code('unavailable'));
    await assert.rejects(openGroupStore(home).append('w',say('x')),code('unavailable'));
    assert.deepEqual(readFileSync(path),before);
  };
  for (const bytes of ['','{',good.toString().replace('Atlas','Btlas'),good.toString().replace('{','{"x":1,'),
    ' '.repeat(groupLimits.recordBytes+1)]) { writeFileSync(path,bytes); await refuse(); }
  writeFileSync(path,good);
  assert.equal((await store.read('w')).members.length,1);
  const linked=join(base,'linked');
  linkSync(path,linked);
  await refuse();
  unlinkSync(linked);
  renameSync(path,linked);
  writeFileSync(path,good);
  await refuse();
});

test('linked storage directories, bad homes and project overlap are refused',async t=>{
  const {base,home,dir}=fixture(t);
  for (const bad of [undefined,'','relative',base+'/../x']) assert.throws(()=>openGroupStore(bad),code('unavailable'));
  const target=join(base,'target'), alias=join(base,'alias');
  mkdirSync(target);
  symlinkSync(target,alias,'junction');
  await assert.rejects(openGroupStore(alias).ensure('w',['s']),code('unavailable'));
  await assert.rejects(openGroupStore(join(alias,'home')).ensure('w',['s']),code('unavailable'));
  mkdirSync(join(home,'pro'),{recursive:true});
  symlinkSync(target,dir,'junction');
  await assert.rejects(openGroupStore(home).ensure('w',['s']),code('unavailable'));
  assert.deepEqual(readdirSync(target),[]);
  rmSync(dir);
  const work=join(base,'work');
  mkdirSync(work);
  for (const root of [base,home,undefined,join(base,'gone')])
    await assert.rejects(openGroupStore(home,{rootOf:()=>root}).ensure('w',['s']),code('unavailable'));
  assert(!existsSync(dir));
  await openGroupStore(home,{rootOf:()=>work}).ensure('w',['s']);
  assert.deepEqual(readdirSync(work),[]);
});

test('widened permissions on the record or folder are refused',async t=>{
  const {home,dir,file,store}=fixture(t);
  await store.ensure('w',['s']);
  const icacls=join(process.env.SystemRoot??'','System32','icacls.exe');
  const widen=path=>windows ? execFileSync(icacls,[path,'/grant','*S-1-1-0:R','/Q'],{windowsHide:true}) : chmodSync(path,0o755);
  const restore=(path,mode)=>windows ? execFileSync(icacls,[path,'/remove','*S-1-1-0','/Q'],{windowsHide:true}) : chmodSync(path,mode);
  for (const [path,mode] of [[file(),0o600],[dir,0o700]]) {
    widen(path);
    await assert.rejects(store.read('w'),code('unavailable'));
    await assert.rejects(openGroupStore(home).append('w',say('x')),code('unavailable'));
    restore(path,mode);
    assert.equal((await store.read('w')).members.length,1);
  }
});

test('a held lock is never stolen and a finished write leaves none',{timeout:60000},async t=>{
  const {dir,file,store}=fixture(t);
  const before=await store.ensure('w',['s']);
  const lock=file().replace(/json$/,'lock');
  writeFileSync(lock,'');
  await assert.rejects(store.append('w',say('x')),code('busy'));
  assert.deepEqual(await store.read('w'),before);
  assert(existsSync(lock));
  unlinkSync(lock);
  assert.equal((await store.append('w',say('x'))).messages.length,1);
  assert.equal(readdirSync(dir).length,1);
});
