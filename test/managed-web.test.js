import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { project } from '../scripts/harness.js';
import { managedPort } from '../scripts/managed-web.js';
import { releaseStore } from '../scripts/releases.js';
import { environment } from '../bench/harness.js';

// The fixture uses the tagged baseline ID with a synthetic, build-only stamp.
const first='f96c848d4f2d4e1f',second='2'.repeat(16),broken='3'.repeat(16);
const flags=port=>['--host','127.0.0.1','--port',String(port),'--no-open'];

test('managed launches keep a fixed loopback listener across generations',()=>{
  assert.equal(managedPort(flags(12345)),12345);
  for (const args of [[],flags(0),flags(65536),flags(4).slice(0,-1),[...flags(4),'--host','0.0.0.0'],
    [...flags(4),'--port=5678'],['--host','localhost','--port','10','--no-open']])
    assert.throws(()=>managedPort(args));
});

// Only the synthetic fixture's private mailbox drives the child protocol.
// No model, credentials, application profiles or installed releases are used.
function makeRelease(root,build) {
  const dir=join(root,'fixture-'+build);
  const base=join(dir,'node_modules','@deepseek-ai','dsh-base');
  mkdirSync(join(base,'intelligence'),{recursive:true,mode:0o700});
  mkdirSync(join(dir,'lib'));
  writeFileSync(join(dir,'package.json'),JSON.stringify({type:'module',name:'@deepseek-ai/dsh',
    version:'0.4.0-rc.1',bin:{dsh:'lib/bin.js'}}));
  writeFileSync(join(base,'remote.js'),'export const fixture = true;');
  writeFileSync(join(base,'intelligence','version.js'),'export const buildId = "'+build+'";\n'+
    (build===second ? 'export const appVersion = "0.1.1";\n' : ''));
  writeFileSync(join(dir,'lib','bin.js'),build===broken?'process.exit(4);':`
    import {createServer} from 'node:http';
    import {existsSync,writeFileSync,readFileSync,unlinkSync,appendFileSync} from 'node:fs';
    const build=${JSON.stringify(build)},port=Number(process.argv[process.argv.indexOf('--port')+1]);
    if(process.env.ORBIT_MANAGED_BUILD!==build)process.exit(8);
    const send=msg=>process.send({orbit:1,build,...msg});
    const close=()=>server.close(()=>process.exit(0));
    const server=createServer((req,res)=>res.writeHead(401).end('unauthorized'));
    server.listen(port,'127.0.0.1',()=>{
      appendFileSync('started',build+'\\n');
      send({type:'ready',port});
    });
    process.once('disconnect',close);
    process.on('message',msg=>{
      if(msg.type==='stop'){
        if(existsSync('busy'))send({type:'refused'});
        else{send({type:'stopping'});close()}
      }
      if(msg.type==='reply')writeFileSync('response-'+msg.id,JSON.stringify({build,value:msg.value}));
    });
    setInterval(()=>{
      if(!existsSync('next'))return;
      const message=JSON.parse(readFileSync('next'));
      unlinkSync('next');send(message);
    },15);
  `);
  return dir;
}

test('the launcher switches verified builds, refuses busy, stale and modified targets, and recovers boot failure', {timeout:70000},async()=>{
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-manager-'));
  const root=join(dir,'releases');
  let supervisor,closed,sequence=0;
  const path=name=>join(dir,name);
  async function until(check) {
    const end=Date.now()+10000;
    do {
      if (supervisor.exitCode!==null) assert.fail('launcher exited '+supervisor.exitCode);
      const result=await check();
      if (result) return result;
      await wait(40);
    } while (Date.now()<end);
    assert.fail('fixture did not settle');
  }
  async function send(action) {
    const id=String(++sequence);
    writeFileSync(path('part'),JSON.stringify({id,type:action?'switch':'status',action}));
    renameSync(path('part'),path('next'));
    return until(()=>{
      try { return JSON.parse(readFileSync(path('response-'+id))); }
      catch { return false; }
    });
  }
  async function settled(build) {
    return until(async()=>{
      const result=await send();
      return result.build===build && !result.value.updating && result.value;
    });
  }
  try {
    const probe=createServer();
    await once(probe.listen(0,'127.0.0.1'),'listening');
    const {port}=probe.address();
    await new Promise(resolve=>probe.close(resolve));
    const store=await releaseStore(root,{create:true});
    await store.stage(makeRelease(dir,first));
    supervisor=spawn(process.execPath,[join(project,'scripts/qomposerchat.js'),'web',...flags(port)],{
      cwd:dir,windowsHide:true,stdio:'ignore',env:{...environment(dir,'http://127.0.0.1:9'),
        DSH_PRO_RELEASE_DIR:root,DSH_PRO_REMOTE:'on',DSH_PRO_OFFLINE:'1'},
    });
    closed=once(supervisor,'close');
    await until(()=>existsSync(join(root,'active.json')));
    const initial=await settled(first);
    assert.equal(initial.appVersion,'0.1.0');
    assert.equal(initial.available,null);
    assert.equal(initial.availableVersion,undefined);
    assert.equal(store.selection().current.appVersion,undefined);
    await store.stage(makeRelease(dir,second));
    const offered=(await send()).value;
    assert.equal(offered.available,second);
    assert.equal(offered.availableVersion,'0.1.1');
    const update={action:'update',build:first,target:second};
    assert.equal((await send({...update,build:broken})).value,false);
    assert.equal((await send({...update,target:broken})).value,false);
    writeFileSync(path('busy'),'1');
    assert.equal((await send(update)).value,true);
    assert.equal((await settled(first)).reason,'failed');
    rmSync(path('busy'));
    assert.equal((await send(update)).value,true);
    const switched=await settled(second);
    assert.equal(switched.appVersion,'0.1.1');
    assert.equal(switched.rollback,first);
    assert.equal(switched.rollbackVersion,'0.1.0');
    assert.equal(switched.availableVersion,undefined);
    assert.equal(store.selection().current.build,second);
    assert.equal((await send({action:'rollback',build:second,target:first})).value,true);
    const restored=await settled(first);
    assert.equal(restored.rollback,second);
    assert.equal(restored.rollbackVersion,'0.1.1');
    assert.equal(restored.appVersion,'0.1.0');
    await store.stage(makeRelease(dir,broken));
    const bad={action:'update',build:first,target:broken};
    assert.equal((await send(bad)).value,true);
    assert.equal((await settled(first)).reason,'rollback');
    assert.equal(store.selection().current.build,first);
    writeFileSync(join(root,broken,'lib','bin.js'),'throw Error("changed");');
    assert.equal((await send(bad)).value,true);
    assert.equal((await settled(first)).reason,'invalid_stage');
    await store.stage(join(dir,'fixture-'+second));
    const fresh=await settled(first);
    assert.equal(fresh.reason,null);
    assert.equal(fresh.available,second);
    assert.deepEqual(readFileSync(path('started'),'utf8').trim().split('\n'),[first,second,first,first]);
  } finally {
    if(supervisor && supervisor.exitCode===null)supervisor.kill();
    if(closed)await closed;
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
});
