// The launcher supplies trust. Listing roles never opens the extension file.
import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { parsePack } from './profile-schema.js';

const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const identity = s => [s.dev,s.ino,s.birthtimeNs].join('/');
const version = s => [identity(s),s.mode,s.nlink,s.size,s.ctimeNs,s.mtimeNs].join('/');
const fail = code => { throw Object.assign(Error(code),{code}); };
let busy = false;

function configuration(env) {
  if (!env || !Object.hasOwn(env,'DSH_PRO_ROLE_EXTENSIONS') || env.DSH_PRO_ROLE_EXTENSIONS !== 'on')
    return {status:'off'};
  const digest = Object.hasOwn(env,'DSH_PRO_ROLE_EXTENSION_SHA256') && env.DSH_PRO_ROLE_EXTENSION_SHA256;
  return typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest)
    ? {status:'ready',digest} : {status:'untrusted'};
}

const startup = configuration(process.env);
const settings = env => env === process.env ? startup : configuration(env);

export function extensionStatus(env = process.env) {
  return settings(env).status;
}

function inspect(dirs,path) {
  const parents = dirs.map(dir => {
    const info = lstatSync(dir,{bigint:true});
    if (!info.isDirectory() || realpathSync.native(dir) !== dir) throw Error();
    return identity(info);
  });
  const info = lstatSync(path,{bigint:true});
  if (!info.isFile() || info.nlink !== 1n || info.size <= 0n || info.size > 80n * 1024n ||
      realpathSync.native(path) !== path) throw Error();
  return {parents:parents.join(':'),file:version(info),size:Number(info.size)};
}

function pinnedBytes(home,digest) {
  if (typeof home !== 'string' || !home.isWellFormed() || !isAbsolute(home) ||
      resolve(home) !== home || dirname(home) === home || /\p{Cc}/u.test(home) ||
      (process.platform === 'win32' && (!/^[a-z]:\\/i.test(home) ||
        /[:*?"<>|]|[. ](?:\\|$)/.test(home.slice(2))))) throw Error();
  const dir = join(home,'pro','extensions');
  const dirs = [home,dirname(dir),dir];
  const path = join(dir,'roles.wasm');
  const before = inspect(dirs,path);
  const fd = openSync(path,flags);
  try {
    const held = () => version(fstatSync(fd,{bigint:true})) === before.file;
    if (!held()) throw Error();
    // An unpooled buffer can be transferred in full. Never reopen by name
    // or give the worker a path after approving this precise byte sequence.
    const bytes = new Uint8Array(before.size);
    if (readSync(fd,bytes,0,bytes.length,0) !== bytes.length || !held()) throw Error();
    const after = inspect(dirs,path);
    if (before.file !== after.file || before.parents !== after.parents ||
        createHash('sha256').update(bytes).digest('hex') !== digest) throw Error();
    return bytes;
  } finally { closeSync(fd); }
}

async function run(bytes,signal) {
  const deadline = performance.now() + 1000;
  const worker = new Worker(new URL('./profile-extension-worker.js',import.meta.url),{
    workerData:bytes,transferList:[bytes.buffer],env:{},execArgv:[],
    resourceLimits:{maxOldGenerationSizeMb:16,maxYoungGenerationSizeMb:4,stackSizeMb:2},
  });
  const {promise,resolve:finish} = Promise.withResolvers();
  const timer = setTimeout(finish,Math.max(0,deadline - performance.now()));
  let abort;
  try {
    worker.once('message',finish);
    worker.once('error',() => finish());
    worker.once('exit',() => finish());
    if (signal) abort = addAbortListener(signal,() => finish());
    const text = await promise;
    if (typeof text !== 'string' || performance.now() > deadline) throw Error();
    return parsePack(text).roles;
  } finally {
    clearTimeout(timer);
    abort?.[Symbol.dispose]();
    await worker.terminate();
  }
}

export async function extensionPack(home,signal,env = process.env) {
  const {status,digest} = settings(env);
  if (status !== 'ready') fail('untrusted');
  if (signal?.aborted) fail('unavailable');
  if (busy) fail('busy');
  busy = true;
  try {
    let bytes;
    try { bytes = pinnedBytes(home,digest); }
    catch { fail('untrusted'); }
    let roles;
    try { roles = await run(bytes,signal); }
    catch { fail(signal?.aborted ? 'unavailable' : 'invalid_pack'); }
    if (signal?.aborted) fail('unavailable');
    return {digest,roles};
  } finally { busy = false; }
}
