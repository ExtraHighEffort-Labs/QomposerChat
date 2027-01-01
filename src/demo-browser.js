// Isolated child. Only JSON over the launcher's private pipes, never console
// output from the inspected page. No project code is imported into Node.
import { chromium } from 'playwright-core';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { demoSettings, screens, assetLimit, transferLimit } from './demo-target.js';

const policy = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "+
  "connect-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'self'; "+
  "form-action 'none'; sandbox allow-scripts allow-same-origin";
const clean = text => text.slice(0,1000).replace(/(?:https?|file|data|blob):\S+/gi,'[address]')
  .replace(/(?:bearer\s+|(?:token|password|cookie|authorization|api[-_]?key|secret)\s*[:=]\s*)\S+/gi,'[private]')
  .replace(/[A-Za-z0-9_=-]{32,}/g,'[private]').replace(/[\p{C}\s]+/gu,' ').trim().slice(0,180);

// The browser has a rejecting proxy even for loopback. Fulfil intercepted GETs
// ourselves, with a numeric destination, no cookies, no redirect following,
// bounded bytes and no forwarding of browser-supplied headers.
async function resource(url,key,signal,limits) {
  const stream=await new Promise((resolve,reject)=>{
    const req=get({hostname:'127.0.0.1',port:Number(url.port)||80,path:url.pathname,
      signal,agent:false,headers:{Host:url.host,...(key?{'x-orbit-asset':key}:{})}},resolve);
    req.on('error',reject);
  });
  const status=stream.statusCode;
  if (status>=300 && status<400) {stream.destroy();return {status,blocked:true}}
  const chunks=[];
  let size=0;
  for await (const chunk of stream) {
    if ((size+=chunk.length)>assetLimit || (limits.bytes+=chunk.length)>transferLimit) throw Error('limit');
    chunks.push(chunk);
  }
  const type=stream.headers['content-type']??'application/octet-stream';
  const headers={'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff',
    'referrer-policy':'no-referrer','content-security-policy':policy};
  const original=stream.headers['content-security-policy'];
  if (original) headers['content-security-policy']+=', '+original;
  return {status,headers,body:Buffer.concat(chunks)};
}

async function capture(context,url,preset,key,signal,limits) {
  const start=performance.now(), page=await context.newPage();
  const row={viewport:preset,status:0,consoleErrors:[],pageErrors:[],failed:0,blocked:0};
  const add=(list,text)=>{ if (list.length<6) list.push(clean(text)||'Unspecified error'); };
  page.on('console',msg=>{ if (msg.type()==='error') add(row.consoleErrors,msg.text()); });
  page.on('pageerror',error=>add(row.pageErrors,error.message));
  page.on('dialog',dialog=>void dialog.dismiss().catch(()=>{}));
  page.on('popup',popup=>void popup.close().catch(()=>{}));
  let navigated=false;
  await page.route('**/*',async route=>{
    const r=route.request(),dest=new URL(r.url());
    const document=r.isNavigationRequest();
    if (r.method()!=='GET' || dest.origin!==url.origin || dest.username || dest.password ||
        dest.search || dest.pathname.includes('%') || (document && (navigated || dest.href!==url.href)) ||
        ++limits.requests>128) {
      row.blocked++;
      await route.abort().catch(()=>{});
      return;
    }
    if (document) navigated=true;
    try {
      const result=await resource(dest,key,signal,limits);
      if (document) row.status=result.status;
      if (result.blocked) {
        row.blocked++;
        return await route.abort();
      }
      if (result.status>=400) row.failed++;
      await route.fulfill(result);
    } catch {
      row.failed++;
      await route.abort().catch(()=>{});
    }
  });
  try {
    await page.setViewportSize(screens[preset]);
    const reply=await page.goto(url.href,{waitUntil:'load',timeout:10000});
    if (!reply?.ok() || page.url()!==url.href || !navigated) throw Error('navigation');
    // A short, bounded settle for fonts and layout. Never drive page input.
    await page.waitForTimeout(180);
    const png=await page.screenshot({type:'png',animations:'disabled',caret:'hide',timeout:4000});
    if (page.url()!==url.href) throw Error('navigation');
    if (png.length>(1536<<10) || limits.images+png.length>(6<<20)) row.skipped='image-limit';
    else { limits.images+=png.length; row.png=png.toString('base64'); }
  } catch {
    row.skipped='navigation-or-capture';
  } finally { await page.close().catch(()=>{}); }
  row.durationMs=Math.round(performance.now()-start);
  return row;
}

async function run(input,proxyPort) {
  const {profile,executablePath,key}=input;
  const settings=demoSettings(input.settings);
  const base=new URL(settings.mode==='static'?input.origin:settings.target);
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(base.origin)) throw Error('invalid');
  const signal=AbortSignal.timeout(settings.timeoutMs);
  const limits={bytes:0,requests:0,images:0},rows=[];
  const context=await chromium.launchPersistentContext(join(profile,'p'),{
    executablePath,headless:true,chromiumSandbox:true,timeout:Math.min(12000,settings.timeoutMs),
    serviceWorkers:'block',acceptDownloads:false,deviceScaleFactor:1,permissions:[],
    args:['--disable-background-networking','--disable-sync','--disable-extensions','--disable-quic',
      '--disable-component-update','--no-first-run','--proxy-server=http://127.0.0.1:'+proxyPort,
      '--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-notifications'],
  });
  try {
    await context.route('**/*',route=>route.abort());
    await context.routeWebSocket('**/*',socket=>socket.close());
    for (const preset of settings.viewports) for (const [route,path] of settings.routes.entries()) {
      signal.throwIfAborted();
      const url=path==='/' ? base : new URL(path.slice(1),base);
      if (url.origin!==base.origin) throw Error('invalid');
      rows.push({route,...await capture(context,url,preset,key,signal,limits)});
    }
    return {rows};
  } finally { await context.close(); }
}

// Bind our own sink instead of assuming a particular local port is unused.
const proxy=createServer(socket=>socket.destroy());
try {
  const chunks=[];
  for await (const chunk of process.stdin) chunks.push(chunk);
  await once(proxy.listen(0,'127.0.0.1'),'listening');
  const result=await run(JSON.parse(Buffer.concat(chunks)),proxy.address().port);
  process.stdout.write(JSON.stringify(result));
} catch {
  // The host reports only unavailable or timeout. Never print exception
  // messages, page URLs, process environment or Playwright launch output.
  process.exitCode=1;
} finally {proxy.close();}
