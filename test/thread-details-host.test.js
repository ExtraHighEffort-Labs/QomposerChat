import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync,
  symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { saveCheckpoint } from '../src/checkpoints.js';
import { countChanges, locateRepository, readBranch } from '../src/thread-details-git.js';
import { parseThreadDetailsRequest, threadDetailsRoute } from '../src/thread-details-route.js';

// Only the routing carrier is synthetic. No build, host, account or model.
const scope='data:text/javascript,export const scopeTarget=(base,key)=>({base,key})';
const hooks=registerHooks({resolve(name,context,next) {
  return name==='@deepseek-ai/dsh-scope' ? {url:scope,shortCircuit:true} : next(name,context);
}});
const {checkStatus,installThreadDetails}=await import('../src/thread-details.js').finally(()=>hooks.deregister());

const windows=process.platform==='win32';
const headers={host:'localhost:7111',origin:'http://localhost:7111','sec-fetch-site':'same-origin',
  'content-type':'application/json; charset=UTF-8','x-orbit-details':'1'};
const read={action:'read',sessionId:'session-a',workspaceId:'workspace-a'};
const owner=()=>({principal:{kind:'owner'},signal:new AbortController().signal});
const yes=async()=>true;
const signal=()=>AbortSignal.timeout(20000);

async function send(route,options={}) {
  const {input=read,chunks=[Buffer.from(JSON.stringify(input))],peer=owner(),...overrides}=options;
  const req=Object.assign(Readable.from(chunks),{url:'/orbit/thread-details',method:'POST',headers},overrides);
  const res={writeHead(status,head){this.status=status;this.headers=head;},end(json){this.body=JSON.parse(json);}};
  await route.handler(req,res,peer);
  assert.equal(res.headers['Cache-Control'],'private, no-store');
  assert.equal(res.headers['X-Content-Type-Options'],'nosniff');
  return res;
}

function fixture(t) {
  const base=mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-details-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const root=join(base,'work'), home=join(base,'home');
  mkdirSync(root);
  const git=(...args)=>execFileSync('git',['-C',root,'-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgSign=false','-c','core.autocrlf=false',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:windows?'NUL':'/dev/null'}});
  const write=(name,value)=>writeFileSync(join(root,name),value);
  const commit=()=>{git('add','-A');git('commit','-qm','Fixture');};
  const init=()=>{
    git('init','-q','-b','feature/one');
    for (const name of ['a','b','c']) write(name+'.txt',name+' first\n');
    commit();
  };
  const facts=async(allow=yes,at=root)=>{
    const repo=await locateRepository(at,signal());
    return {repo,branch:await readBranch(repo,signal()),changed:await countChanges(repo,signal(),allow)};
  };
  return {base,root,home,git,write,commit,init,facts};
}

test('the parser accepts one exact shape, including a null workspace, and rejects duplicate names',()=>{
  assert.deepEqual(parseThreadDetailsRequest(JSON.stringify(read)),read);
  assert.deepEqual(parseThreadDetailsRequest(JSON.stringify({...read,workspaceId:null})),{...read,workspaceId:null});
  assert.equal(parseThreadDetailsRequest(JSON.stringify({...read,sessionId:'a:"b'})).sessionId,'a:"b');
  for (const bad of [null,[],'read',{},{action:'read'},{...read,action:'write'},{...read,path:'C:\\'},
    {action:'read',sessionId:'session-a'},{...read,sessionId:null},{...read,sessionId:''},{...read,sessionId:'a b'},
    {...read,sessionId:'\ud800'},{...read,sessionId:['session-a']},{...read,workspaceId:''},{...read,workspaceId:1},
    {...read,workspaceId:'x'.repeat(257)}]) assert.throws(()=>parseThreadDetailsRequest(JSON.stringify(bad)),{code:'invalid'});
  const raw=JSON.stringify(read);
  for (const bad of [raw.replace('"sessionId":','"session\\u0049d":"other","sessionId":'),
    raw.replace('"action":','"action":"read","action":')])
    assert.throws(()=>parseThreadDetailsRequest(bad),{code:'invalid'});
});

test('the route needs an exact same-origin owner POST with bounded, strictly decoded JSON',async()=>{
  let calls=0;
  const route=threadDetailsRoute(()=>{calls++;return {ok:true};});
  assert.deepEqual([route.kind,route.path,route.auth],['exact','/orbit/thread-details','required']);
  for (const [status,options] of [
    [405,{method:'GET'}],[403,{url:'/orbit/thread-details?x=1'}],[403,{peer:null}],
    [403,{peer:{principal:{kind:'guest'}}}],[403,{aborted:true}],
    [403,{headers:{...headers,origin:undefined}}],[403,{headers:{...headers,origin:'https://example.invalid'}}],
    [403,{headers:{...headers,'sec-fetch-site':'cross-site'}}],[403,{headers:{...headers,'x-orbit-details':undefined}}],
    [403,{headersDistinct:{origin:['http://localhost:7111','http://localhost:7111']}}],
    [400,{headers:{...headers,'content-type':'text/plain'}}],[400,{headers:{...headers,'content-encoding':'gzip'}}],
    [400,{headers:{...headers,'content-length':'4097'}}],[400,{chunks:[Buffer.from([255])]}],[400,{chunks:[]}],
    [400,{chunks:[Buffer.from(JSON.stringify(read)),Buffer.alloc(4096,32)]}],
  ]) assert.equal((await send(route,options)).status,status);
  assert.equal(calls,0);
  assert.deepEqual((await send(route)).body,{ok:true});
  for (const [code,status,error] of [['unavailable',409,'unavailable'],['forbidden',403,'forbidden'],['private',409,'failed']])
    assert.deepEqual(await send(threadDetailsRoute(()=>{throw Object.assign(Error('private'),{code});}))
      .then(r=>[r.status,r.body]),[status,{error}]);
  const gone=new AbortController();
  const late=await send(threadDetailsRoute(()=>{gone.abort();return {secret:1};}),{peer:{...owner(),signal:gone.signal}});
  assert.deepEqual([late.status,late.body],[403,{error:'forbidden'}]);
});

test('changes count staged, unstaged, deleted and untracked paths once, and ignored files never',async t=>{
  const {root,git,write,init,facts}=fixture(t);
  init();
  const before=readFileSync(join(root,'.git/index'));
  let result=await facts();
  assert.deepEqual([result.branch,result.changed],['feature/one',0]);
  write('a.txt','changed and longer\n');
  assert.equal((await facts()).changed,1);
  write('b.txt','B first\n');                 // Same size, so only the contents can tell.
  assert.equal((await facts()).changed,2);
  unlinkSync(join(root,'c.txt'));
  assert.equal((await facts()).changed,3);
  mkdirSync(join(root,'new'));
  write('new/one.txt','1');write('new/two.txt','2');write('noise.log','x');write('.gitignore','*.log\n');
  assert.equal((await facts()).changed,6);
  assert(readFileSync(join(root,'.git/index')).equals(before),'the index must not be refreshed');
  git('add','a.txt','new/one.txt');
  assert.equal((await facts()).changed,6);
  // A touched file with its original bytes, or only new line endings, is unchanged.
  write('b.txt','b first\n');
  utimesSync(join(root,'b.txt'),new Date(),new Date(Date.now()+5000));
  assert.equal((await facts()).changed,5);
  git('checkout','-q','--detach');
  assert.equal((await facts()).branch,null);
});

test('a repository without commits counts everything and a denied read leaves the count unknown',async t=>{
  const {git,write,init,facts}=fixture(t);
  git('init','-q','-b','main');
  write('a.txt','a');write('b.txt','b');
  git('add','a.txt');
  assert.deepEqual([(await facts()).branch,(await facts()).changed],['main',2]);
  init();
  write('a.txt','A first\n');
  const asked=[];
  await assert.rejects(facts(async file=>{asked.push(file);return file!=='a.txt';}));
  assert(asked.includes('a.txt'));
});

test('project filters, hooks and monitors never run, and converted files stay unknown',async t=>{
  const {base,root,git,write,init,facts}=fixture(t);
  init();
  const marker=join(base,'ran').replaceAll('\\','/');
  const command='sh -c "echo ran > \''+marker+'\'; cat"';
  write('.gitattributes','*.dat filter=trap\n');
  write('x.dat','one\n');
  git('add','-A');git('commit','-qm','Data');
  git('config','filter.trap.clean',command);
  git('config','filter.trap.process',command);
  git('config','core.fsmonitor',command);
  assert.equal((await facts()).changed,0);
  write('x.dat','two\n');
  await assert.rejects(facts());
  assert(!existsSync(marker));
  assert.equal(statSync(join(root,'x.dat')).size,4);
});

test('includes, borrowed objects, nested repositories and unregistered pointers are refused',async t=>{
  const {base,root,git,write,init,facts}=fixture(t);
  init();
  git('config','include.path','../other');
  await assert.rejects(facts());
  git('config','--unset','include.path');
  assert.equal((await facts()).changed,0);
  write('.git/objects/info/alternates',join(base,'elsewhere')+'\n');
  await assert.rejects(facts());
  unlinkSync(join(root,'.git/objects/info/alternates'));
  git('update-index','--add','--cacheinfo','160000,'+git('rev-parse','HEAD').trim()+',nested');
  await assert.rejects(facts());
  const plain=join(base,'plain');
  mkdirSync(plain);
  assert.equal(await locateRepository(plain,signal()),undefined);
  for (const target of [join(root,'.git'),'//example.invalid/share','\\\\example.invalid\\share']) {
    writeFileSync(join(plain,'.git'),'gitdir: '+target+'\n');
    await assert.rejects(locateRepository(plain,signal()));
  }
});

test('a linked worktree has its own branch and count',async t=>{
  const {base,git,init,facts}=fixture(t);
  init();
  const tree=join(base,'tree');
  git('worktree','add','-q','-b','side',tree);
  writeFileSync(join(tree,'extra.txt'),'x');
  const side=await facts(yes,tree);
  assert.deepEqual([side.branch,side.changed,side.repo.dir!==side.repo.common],['side',1,true]);
  const main=await facts();
  assert.deepEqual([main.branch,main.changed,main.repo.dir===main.repo.common],['feature/one',0,true]);
});

test('files behind a replaced folder link count as gone without being read',async t=>{
  const {base,root,write,commit,init,facts}=fixture(t);
  init();
  mkdirSync(join(root,'dir'));
  write('dir/x.txt','x\n');
  commit();
  renameSync(join(root,'dir'),join(base,'outside'));
  symlinkSync(join(base,'outside'),join(root,'dir'),'junction');
  const asked=[];
  const {changed}=await facts(async file=>{asked.push(file);return true;});
  assert(changed>=1);
  assert(!asked.includes('dir/x.txt'));
});

test('check labels report recorded outcomes and never vouch for later edits',()=>{
  const evidence=value=>({evidence:{checks:1,stale:false,...value}});
  assert.deepEqual(checkStatus(undefined,false),{tests:null,testsState:null});
  assert.deepEqual(checkStatus(undefined,false,'npm'),{tests:'npm configured',testsState:null});
  assert.deepEqual(checkStatus(evidence({status:'passed',passed:4,failed:0}),false),{tests:'4 passed',testsState:'passed'});
  assert.deepEqual(checkStatus(evidence({status:'failed',failed:2}),false),{tests:'2 failed',testsState:'failed'});
  assert.deepEqual(checkStatus(evidence({status:'passed',passed:4,failed:0,stale:true}),false),
    {tests:'4 passed before later edits',testsState:'unknown'});
  assert.deepEqual(checkStatus(evidence({status:'timeout'}),false),{tests:'Timed out',testsState:'unknown'});
  assert.deepEqual(checkStatus(evidence({status:'unknown'}),false),{tests:'Result not confirmed',testsState:'unknown'});
  assert.deepEqual(checkStatus({pending:true},true),{tests:'Running',testsState:'running'});
  assert.deepEqual(checkStatus({pending:true},false),{tests:null,testsState:null});
});

function host(t,{root,home},options={}) {
  const saved={...process.env};
  Object.assign(process.env,{DSH_PRO_CHECKPOINTS:'on',DSH_PRO_REVIEW:'on',DSH_PRO_VERIFY:'off',...options.env});
  t.after(()=>{for (const key of ['DSH_PRO_CHECKPOINTS','DSH_PRO_REVIEW','DSH_PRO_VERIFY'])
    if (saved[key]===undefined) delete process.env[key]; else process.env[key]=saved[key];});
  const log=[];
  const session={id:'session-a',inheritedEventCount:0,get seq(){return log.length;},readEvents:async(a,b)=>log.slice(a,b)};
  const agent={id:'session-a',status:'idle',session};
  const definition={name:'read'};
  const state={host:undefined,preset:'workspace-write',mode:'workspace-write',policyRoot:root,gate:()=>'allow',
    guard:()=>undefined,agent,probes:[],workspaces:{'session-a':'workspace-a','session-cold':'workspace-a'}};
  const services={permissionPresets:{current:()=>state.preset}};
  let route, dispose=[];
  const ctx={
    get:name=>services[name],inject:(_,use)=>use(ctx),on(){},
    effect(run){const stop=run();if (typeof stop==='function') dispose.push(stop);},
    webServer:{register(value){route=value;return ()=>{};}},
    workspaceRegistry:{resolveBySession:id=>state.workspaces[id] && {id:state.workspaces[id]}},
    sandboxPolicy:{resolve:()=>({mode:state.mode,workspaceRoot:state.policyRoot})},
    workingDirectory:{get:()=>root,host:()=>state.host},
    agents:{get:id=>id==='session-a' ? state.agent : undefined},
    tools:{get:()=>definition,checkGuards:exec=>state.guard(exec.arguments.file_path)},
    async waterfall(carrier,name,exec){
      assert.deepEqual([carrier.key,name],[agent,'tools/pre-execute']);
      state.probes.push(exec.arguments.file_path);
      return {kind:state.gate(exec.arguments.file_path)};
    },
  };
  installThreadDetails(ctx,home,options.groups);
  t.after(()=>dispose.forEach(stop=>stop()));
  return {state,log,route,agent,stop:()=>dispose.forEach(f=>f())};
}
const blank={branch:null,changed:null,checkpoints:null,tests:null,worktree:null,review:false,testsState:null,peers:[]};

test('the host derives the project, reports real facts and shares one scan between polls',async t=>{
  const f=fixture(t);
  f.init();
  f.write('a.txt','changed and longer\n');
  await saveCheckpoint({root:f.root,home:f.home,sessionId:'session-a',turn:1,review:true,
    changes:[{file:'a.txt',before:'a first\n',after:'changed and longer\n'}]});
  const asked=[];
  const groups={peers:async id=>{asked.push(id);return [{sessionId:'session-a',handle:'self'},
    {sessionId:'session-b',handle:'fixer',cwd:'private'},{sessionId:'session-c',handle:'@bad'},null];}};
  const {state,log,route,agent}=host(t,f,{groups});
  const first=await send(route,{input:{...read,workspaceId:null}});
  assert.equal(first.status,200);
  assert.deepEqual(first.body,{branch:'feature/one',changed:1,checkpoints:1,tests:null,worktree:false,
    review:true,testsState:null,peers:[{sessionId:'session-b',handle:'fixer'}]});
  assert.deepEqual(asked,['workspace-a']);
  assert(state.probes.includes('.git') && state.probes.includes(join(f.root,'.git','HEAD')));
  const count=state.probes.length;
  f.write('later.txt','x');
  log.push({type:'turn/start',data:{turn:1}},{type:'tool/call',data:{callId:'1',name:'bash',arguments:'{"command":"npm test"}'}});
  agent.status='running';
  const second=(await send(route)).body;
  assert.deepEqual([second.changed,second.testsState],[1,'running']);
  assert.equal(state.probes.length,count);
  log.push({type:'tool/result',data:{message:{toolCallId:'1',content:[{type:'text',text:'# tests 3\n# pass 3\n# fail 0'}]}}});
  const third=(await send(route)).body;
  assert.deepEqual([third.tests,third.testsState],['3 passed','passed']);
  // A guard that tightens after the scan withdraws the cached facts too.
  state.guard=()=>'denied';
  const denied=(await send(route)).body;
  assert.deepEqual([denied.branch,denied.changed,denied.worktree],[null,null,null]);
});

test('mismatched and unknown chats are refused alike, and an unloaded chat shows only its peers',async t=>{
  const f=fixture(t);
  const {route,stop}=host(t,f,{groups:{peers:async()=>[{sessionId:'session-b',handle:'fixer'}]}});
  for (const input of [{...read,workspaceId:'workspace-b'},{...read,sessionId:'session-x'},
    {...read,sessionId:'session-x',workspaceId:null}])
    assert.deepEqual(await send(route,{input}).then(r=>[r.status,r.body]),[409,{error:'unavailable'}]);
  const cold=await send(route,{input:{...read,sessionId:'session-cold'}});
  assert.deepEqual(cold.body,{...blank,peers:[{sessionId:'session-b',handle:'fixer'}]});
  stop();
  assert.equal((await send(route)).status,409);
});

for (const [name,change] of [
  ['a denied read',state=>{state.gate=()=>'deny';}],
  ['a guarded read',state=>{state.guard=path=>path==='.git' ? 'no' : undefined;}],
  ['auto approval, which would bill a request',state=>{state.preset='auto';}],
]) test('repository facts stay unknown after '+name,async t=>{
  const f=fixture(t);
  f.init();
  const {state,route}=host(t,f);
  change(state);
  assert.deepEqual((await send(route)).body,{...blank,checkpoints:0});
  if (state.preset==='auto') assert.deepEqual(state.probes,[]);
});

test('a remote host or a different policy root exposes nothing, and broken groups are harmless',async t=>{
  const f=fixture(t);
  f.init();
  const {state,route}=host(t,f,{groups:{peers:async()=>{throw Error('private');}}});
  state.host={id:'remote',cwd:'/x'};
  assert.deepEqual((await send(route)).body,blank);
  state.host=undefined;
  state.policyRoot=f.base;
  assert.deepEqual((await send(route)).body,blank);
  assert.deepEqual(state.probes,[]);
});
