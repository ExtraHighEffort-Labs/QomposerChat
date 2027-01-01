import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { withReviewWeb, steps, file, values } from '../bench/review-web.js';
import { demoPrograms } from '../src/demo-runner.js';

const programs=demoPrograms();
const binary=programs.executablePath || (process.platform==='win32'
  ? join(programs.cache,'chromium_headless_shell-1248','chrome-headless-shell-win64','chrome-headless-shell.exe')
  : chromium.executablePath());

test('real owner capture on an isolated host binds both PNGs to the turn, including undo and asset changes',{
  timeout:110000,skip:existsSync(binary)?false:'Missing local headless Chromium binary',
},()=>withReviewWeb({demo:{...programs,executablePath:binary}},async({env,cwd,sessionId,post,rejected,request,requests})=>{
  const show={action:'show',sessionId,turn:1};
  const diff=await post(show);
  assert.equal(diff.demo,true);
  const pin={sessionId,turn:1,revision:diff.revision};
  const inspect={...pin,action:'demoInspect',load:true};
  const initial=await post(inspect);
  assert.equal(initial.settings.mode,'off');
  assert.equal(initial.evidence,null);
  const path=join(cwd,'web');
  mkdirSync(path);
  const html='<!doctype html><title>private-demo-marker</title><h1>Example</h1>'+
    '<link rel="stylesheet" href="/base.css"><img src="/missing.png">'+
    '<script>console.error("synthetic-console-error");throw Error("synthetic-page-error")</script>';
  writeFileSync(join(path,'index.html'),html);
  writeFileSync(join(path,'base.css'),'h1{color:navy}');
  const save={...pin,action:'demoSave',configuration:initial.configuration,
    mode:'static',target:'web/index.html',routes:['/','/unavailable.html'],viewports:['desktop','mobile'],timeoutMs:30000};
  await rejected(save);
  save.routes=['/'];
  await rejected({...save,target:'../index.html'});
  await rejected({...save,command:'npm test'});
  await rejected(save,{'x-orbit-review':''});
  await rejected(save,{origin:'https://example.invalid'});
  await rejected(save,{cookie:''});
  const saved=await post(save);
  assert.equal(saved.evidence,null);
  assert.equal(requests.length,steps.length);
  await rejected(save);
  const capture={...pin,action:'demoCapture',configuration:saved.configuration};
  const response=await request(capture);
  const result=await response.json();
  assert.equal(response.status,200,result.error);
  assert.equal(response.headers.get('x-content-type-options'),'nosniff');
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const {evidence}=result;
  assert.equal(evidence.revision,pin.revision);
  assert.deepEqual(evidence.exercised,[0,1]);
  assert.deepEqual(evidence.skipped,[]);
  const views=evidence.rows.map(row=>{
    assert.equal(row.status,200);
    assert.ok(row.failed>=1);
    assert.ok(row.consoleErrors.includes('synthetic-console-error'));
    assert.ok(row.pageErrors.includes('synthetic-page-error'));
    assert.ok(row.durationMs>0);
    const png=Buffer.from(row.png,'base64');
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    return [png.readUInt32BE(16),png.readUInt32BE(20)];
  });
  assert.deepEqual(views,[[1280,800],[390,844]]);
  const dir=join(env.DSH_HOME,'pro','demos');
  assert.deepEqual(readdirSync(dir).map(f=>f.endsWith('.json')),[true]);
  assert.deepEqual((await post(inspect)).evidence,evidence);
  assert.equal((await post({...inspect,load:false})).evidence.rows,undefined);
  writeFileSync(join(path,'base.css'),'h1{color:green}');
  const stale=await post(inspect);
  assert.equal(stale.stale,true);
  assert.equal(stale.evidence,null);
  assert.equal(stale.ready,true);
  // Serve a different origin on another loopback port. Neither a redirect,
  // an embedded image nor a script should reach it.
  let outside=0,visits=0;
  const decoy=createServer((req,res)=>{outside++;res.end('unreachable');});
  const app=createServer((req,res)=>{
    visits++;
    const other='http://127.0.0.1:'+decoy.address().port+'/other';
    if (req.url==='/skip') return res.writeHead(302,{Location:other}).end();
    res.writeHead(200,{'Content-Type':'text/html'});
    res.end('<!doctype html><h1>Preview</h1><img src="'+other+'"><script>fetch("'+other+'")</script>');
  });
  try {
    await once(decoy.listen(0,'127.0.0.1'),'listening');
    await once(app.listen(0,'127.0.0.1'),'listening');
    const setup=await post({...save,configuration:saved.configuration,mode:'loopback',
      target:'http://localhost:'+app.address().port+'/',routes:['/','/skip'],viewports:['mobile']});
    assert.equal(visits,0,'save must not contact a server');
    const loop=await post({...capture,configuration:setup.configuration});
    assert.deepEqual(loop.evidence.exercised,[0]);
    assert.deepEqual(loop.evidence.skipped,[1]);
    assert.equal(loop.evidence.rows[1].status,302);
    assert.equal(loop.evidence.rows[1].blocked,1);
    assert.equal(outside,0);
    assert.deepEqual(readdirSync(dir).filter(name=>!name.endsWith('.json')),[]);
  } finally {
    for (const host of [app,decoy]) {
      host.closeAllConnections();
      await new Promise(resolve=>host.close(resolve));
    }
  }
  const selection={...pin,hunks:[diff.files[0].hunks[0].id]};
  const {ticket}=await post({...selection,action:'preview'});
  await post({...selection,action:'undo',ticket});
  const remaining=await post(show);
  assert.notEqual(remaining.revision,pin.revision);
  assert.equal((await post({...inspect,revision:remaining.revision})).stale,true);
  await rejected(capture);
  writeFileSync(join(cwd,file),values(6,8));
  assert.equal((await post({...inspect,revision:remaining.revision})).evidence,null);
  assert.equal(requests.length,steps.length);
  const traces=join(env.DSH_HOME,'pro','reports');
  const events=readdirSync(traces).filter(f=>f.endsWith('.jsonl')).flatMap(name=>
    readFileSync(join(traces,name),'utf8').trim().split('\n').map(s=>JSON.parse(s)));
  const demo=events.filter(e=>e.event==='demo');
  assert.ok(demo.some(e=>e.screenshots===2));
  assert.doesNotMatch(JSON.stringify(events),/private-demo-marker|synthetic-page-error|synthetic-console-error|iVBORw0KGgo|web\/index.html/);
  assert.doesNotMatch(JSON.stringify(demo),/127\.0\.0\.1|https?:|workspace|\.html|\.css|\.png/);
}));
