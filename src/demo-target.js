import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, posix } from 'node:path';
import { reviewablePath } from './agent-review.js';

export function fail(code='unavailable') { throw Object.assign(Error(code),{code}); }
export const hash = data => createHash('sha256').update(data).digest('hex');
export const screens = Object.freeze({desktop:{width:1280,height:800},mobile:{width:390,height:844}});
export const defaults = () => ({mode:'off',target:'',routes:['/'],viewports:['desktop'],timeoutMs:15000});

const leaf = s => typeof s==='string' && s.length<=256 && /^[a-zA-Z0-9_@/-][a-zA-Z0-9_.@/-]*$/.test(s) &&
  !s.includes('..') && reviewablePath(s);
const pathOnly = s => typeof s==='string' && s.startsWith('/') && s.length<=256 &&
  (s==='/' || leaf(s.slice(1).replace(/\/$/,'')));
const distinct = (items,max,ok) => Array.isArray(items) && items.length>=1 && items.length<=max &&
  new Set(items).size===items.length && items.every(ok);

// Validate the literal input before URL normalization can consume dot segments,
// alternate IP spellings, credentials, escapes or backslashes.
export function demoSettings({mode,target,routes,viewports,timeoutMs}) {
  if (!distinct(routes,4,pathOnly) ||
      !distinct(viewports,2,v=>typeof v==='string' && Object.hasOwn(screens,v)) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs<1000 || timeoutMs>30000 ||
      typeof target!=='string' || target.length>320) fail('invalid');
  if (mode==='static') {
    if (!leaf(target) || (extname(target) && !/\.html?$/i.test(target))) fail('invalid');
  } else if (mode==='loopback') {
    const m=/^http:\/\/(127\.0\.0\.1|localhost):([1-9]\d{0,4})(\/.*)?$/.exec(target);
    if (!m || Number(m[2])>65535 || !pathOnly(m[3]??'/')) fail('invalid');
  } else if (mode!=='off' || target!=='') fail('invalid');
  return {mode,target,routes:[...routes],viewports:[...viewports],timeoutMs};
}

const types = {'.html':'text/html','.htm':'text/html','.css':'text/css','.js':'text/javascript',
  '.mjs':'text/javascript','.svg':'image/svg+xml','.webp':'image/webp','.gif':'image/gif',
  '.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.png':'image/png',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.ico':'image/x-icon','.avif':'image/avif','.json':'application/json'};
const stamp = s => [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs,s.nlink].join('-');
const stat = path => lstatSync(path,{bigint:true,throwIfNoEntry:false});
export const assetLimit=2<<20, transferLimit=16<<20;

// The caller obtains native read approval before either the initial read or
// the later disk check. A missing asset is part of the captured observation.
export function readAsset(root,file) {
  if (!leaf(file) || !types[extname(file).toLowerCase()]) fail('invalid');
  let path=root;
  const parts=file.split('/');
  for (const part of ['',...parts]) {
    if (part) path=join(path,part);
    const info=stat(path);
    if (!info && part) return {version:null};
    if (!info || info.isSymbolicLink() || realpathSync.native(path)!==path) fail('forbidden');
    if (path!==join(root,file) && !info.isDirectory()) fail('forbidden');
  }
  const info=stat(path);
  if (!info?.isFile() || info.nlink!==1n) fail('forbidden');
  if (info.size>assetLimit) fail('limit');
  const version=stamp(info);
  const fd=openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try {
    if (stamp(fstatSync(fd,{bigint:true}))!==version) fail('stale');
    const data=Buffer.alloc(Number(info.size));
    if (readSync(fd,data,0,data.length,0)!==data.length ||
        stamp(fstatSync(fd,{bigint:true}))!==version || stamp(stat(path))!==version ||
        realpathSync.native(path)!==path) fail('stale');
    return {data,version:hash(version+':'+hash(data))};
  } finally { closeSync(fd); }
}

export function staticFiles(config) {
  const entry=/\.html?$/i.test(config.target) ? config.target : config.target+'/index.html';
  const folder=posix.dirname(entry);
  const fileFor=path=>{
    if (!pathOnly(path)) fail('invalid');
    if (path==='/') return entry;
    return (folder==='.'?'':folder+'/')+path.slice(1)+(path.endsWith('/')?'index.html':'');
  };
  return {fileFor,entries:[...new Set([entry,...config.routes.map(fileFor)])]};
}

export async function checkStatic(root,config,access) {
  if (config.mode!=='static') return;
  const {entries}=staticFiles(config);
  const guard=await access(entries);
  for (const file of entries) {
    if (!guard()) fail('forbidden');
    if (!/\.html?$/i.test(file) || !readAsset(root,file).data) fail('invalid');
  }
}

// Bind only after explicit capture. The per-run key stays in the Node
// request broker. No other local client can browse a workspace over HTTP.
export async function serveStatic(root,config,access,signal) {
  const {fileFor}=staticFiles(config);
  const key=randomBytes(24).toString('hex');
  const assets=new Map();
  let requests=0,bytes=0,failure,origin;
  const server=createServer(async(req,res)=>{
    const send=(status,data,type='text/plain')=>{
      if (res.destroyed) return;
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'private, no-store',
        'X-Content-Type-Options':'nosniff','Connection':'close'});
      res.end(data);
    };
    if (signal.aborted || req.method!=='GET' || req.headers['x-orbit-asset']!==key ||
        'http://'+req.headers.host!==origin) return send(403);
    try {
      const file=fileFor(req.url);
      const type=types[extname(file).toLowerCase()];
      if (!type) return send(404);
      if (++requests>128 || assets.size>=128) fail('limit');
      const allowed=await access([file]);
      if (signal.aborted || !allowed()) fail('forbidden');
      const {data,version}=readAsset(root,file);
      if (assets.has(file) && assets.get(file)!==version) fail('stale');
      assets.set(file,version);
      if (!data) return send(404);
      if ((bytes+=data.length)>transferLimit) fail('limit');
      send(200,data,type);
    } catch (e) {
      failure??=e.code??'unavailable';
      send(403);
    }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  origin='http://127.0.0.1:'+server.address().port;
  return {origin,key,manifest(){
    if (failure) fail(failure);
    if (!assets.size) fail();
    return [...assets].map(([file,version])=>({file,version}));
  },async close(){
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }};
}
