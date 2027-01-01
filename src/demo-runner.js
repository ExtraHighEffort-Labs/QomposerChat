import { spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { once } from 'node:events';
import { demoStorage } from './project-checks.js';
import { fail, screens, serveStatic } from './demo-target.js';

const windows=process.platform==='win32';
let running=false;

function executable(path) {
  if (!isAbsolute(path) || !lstatSync(path,{throwIfNoEntry:false})?.isFile()) fail();
  return path;
}

export function demoPrograms(env=process.env) {
  const python=windows ? env.DSH_PRO_DEMO_PYTHON ||
    join(env.LOCALAPPDATA??'','Programs','Python','Python313','python.exe') : undefined;
  const executablePath=env.DSH_PRO_DEMO_BROWSER || undefined;
  const cache=env.PLAYWRIGHT_BROWSERS_PATH || (windows ? join(env.LOCALAPPDATA??'','ms-playwright') :
    join(homedir(),process.platform==='darwin'?'Library/Caches':'.cache','ms-playwright'));
  return {python,executablePath,cache};
}

function environment(profile,programs) {
  const env={
    HOME:profile,USERPROFILE:profile,TEMP:profile,TMP:profile,TMPDIR:profile,
    XDG_CACHE_HOME:profile,XDG_CONFIG_HOME:profile,XDG_DATA_HOME:profile,
    APPDATA:profile,LOCALAPPDATA:profile,PLAYWRIGHT_BROWSERS_PATH:programs.cache,
    DSH_PRO_OFFLINE:process.env.DSH_PRO_OFFLINE??'0',
  };
  if (windows) Object.assign(env,{SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,
    PATH:dirname(process.execPath)+';'+join(process.env.SystemRoot,'System32'),PATHEXT:'.EXE;.CMD;.BAT;.COM'});
  else env.PATH='/usr/bin:/bin';
  return env;
}

async function launch({profile,settings,origin,key,signal,programs}) {
  const executablePath=programs.executablePath && executable(programs.executablePath);
  if (!executablePath && !isAbsolute(programs.cache)) fail();
  const binary=windows ? executable(programs.python) : process.execPath;
  const args=windows ? ['-I',join(import.meta.dirname,'demo-desktop.py'),process.execPath] :
    [join(import.meta.dirname,'demo-browser.js')];
  signal.throwIfAborted();
  const child=spawn(binary,args,{windowsHide:true,env:environment(profile,programs),cwd:profile,
    stdio:['pipe','pipe','ignore']});
  let size=0;
  const chunks=[];
  const stop=()=>{ if (child.exitCode===null && child.signalCode===null) child.kill(); };
  signal.addEventListener('abort',stop,{once:true});
  try {
    const closed=once(child,'close');
    child.stdin.on('error',()=>{});
    child.stdout.on('data',part=>{
      if ((size+=part.length)>9<<20) return stop();
      chunks.push(part);
    });
    child.stdin.end(JSON.stringify({profile,settings,origin,key,executablePath}));
    const [exit]=await closed;
    if (exit!==0 || signal.aborted) fail();
    return JSON.parse(Buffer.concat(chunks));
  } finally {
    signal.removeEventListener('abort',stop);
  }
}

// Validate even the private worker's output before retaining or exposing it.
export function verifyRows(settings,rows) {
  if (!Array.isArray(rows) || rows.length!==settings.routes.length*settings.viewports.length) fail();
  let bytes=0;
  return rows.map((row,i)=>{
    const {viewport,route,status,consoleErrors,pageErrors,failed,blocked,durationMs,png,skipped}=row;
    const size=screens[viewport];
    const count=n=>Number.isSafeInteger(n) && n>=0;
    const messages=list=>Array.isArray(list) && list.length<=6 &&
      list.every(s=>typeof s==='string' && s.length<=180);
    if (!size || route!==i%settings.routes.length || viewport!==settings.viewports[Math.floor(i/settings.routes.length)] ||
        !count(status) || status>599 || !count(failed) || !count(blocked) || !count(durationMs) ||
        !messages(consoleErrors) || !messages(pageErrors)) fail();
    const base={viewport,route,status,consoleErrors,pageErrors,failed,blocked,durationMs};
    if (skipped==='navigation-or-capture' || skipped==='image-limit') return {...base,skipped};
    if (status<200 || status>=300 || typeof png!=='string' || png.length>2<<20) fail();
    const data=Buffer.from(png,'base64');
    if (data.length<33 || data.toString('base64')!==png || data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' ||
        data.readUInt32BE(16)!==size.width || data.readUInt32BE(20)!==size.height ||
        (bytes+=data.length)>6<<20) fail();
    return {...base,png};
  });
}

// One slot per host, including time spent creating the private Windows desktop.
// Timeout and disconnect close only the scoped worker, never another browser.
export async function captureDemo({scope,settings,access,signal,programs=demoPrograms()},run=launch) {
  if (running) fail('busy');
  running=true;
  let profile,folder,server,store;
  const start=performance.now();
  const timeout=AbortSignal.timeout(settings.timeoutMs);
  const stop=AbortSignal.any([signal,timeout]);
  try {
    store=await demoStorage(scope,true);
    if (!store.current() || !store.scope || settings.mode==='off') fail();
    profile=mkdtempSync(join(store.dir,'p-'));
    folder=store.identity(lstatSync(profile,{bigint:true}));
    if (realpathSync.native(profile)!==profile || windows && profile.length>115) fail();
    if (settings.mode==='static') server=await serveStatic(scope.root,settings,access,stop);
    stop.throwIfAborted();
    const result=await run({settings,profile,signal:stop,origin:server?.origin,key:server?.key,programs});
    stop.throwIfAborted();
    const rows=verifyRows(settings,result.rows);
    const manifest=server?.manifest()??[];
    return {rows,manifest,durationMs:Math.round(performance.now()-start)};
  } catch (error) {
    if (timeout.aborted) fail('timeout');
    if (signal.aborted) fail('forbidden');
    if (['stale','limit','forbidden'].includes(error.code)) throw error;
    fail();
  } finally {
    try {
      await server?.close();
      if (profile) {
        if (!store.current() || realpathSync.native(profile)!==profile ||
            store.identity(lstatSync(profile,{bigint:true}))!==folder) fail();
        rmSync(profile,{recursive:true,maxRetries:8,retryDelay:80});
      }
    } finally {running=false}
  }
}
