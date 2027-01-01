// Explicit preview/import only. A project can supply data at one fixed path.
import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parsePack } from './profile-schema.js';

const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const identity = s => [s.dev,s.ino,s.birthtimeNs].join('/');
const version = s => [identity(s),s.mode,s.nlink,s.size,s.ctimeNs,s.mtimeNs].join('/');

class ProjectError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code = 'invalid_pack') { throw new ProjectError(code); }

function directory(path) {
  const info = lstatSync(path,{bigint:true});
  if (!info.isDirectory() || realpathSync.native(path) !== path) fail();
  return identity(info);
}

function inspect(root,dir,path) {
  const workspace = directory(root);
  const parent = directory(dir);
  const info = lstatSync(path,{bigint:true});
  if (!info.isFile() || info.nlink !== 1n || info.size <= 0n || info.size > 65536n ||
      realpathSync.native(path) !== path) fail();
  return {workspace,parent,file:version(info),size:Number(info.size)};
}

async function permission(authorize,path,signal) {
  const cancelled = Promise.withResolvers();
  const listener = signal && addAbortListener(signal,() => cancelled.resolve());
  try {
    return await Promise.race([authorize(path),cancelled.promise]);
  } catch { fail('permission_denied'); }
  finally { listener?.[Symbol.dispose](); }
}

function checkPermission(guard,signal) {
  if (signal?.aborted || typeof guard !== 'function') fail('permission_denied');
  try {
    const result = guard();
    if (result === true && !signal?.aborted) return;
    // Refuse an accidentally async guard without leaking a late rejection.
    if (result instanceof Promise) result.catch(() => {});
  } catch { /* A failed guard conveys no authority. */ }
  fail('permission_denied');
}

export async function projectPack(root,authorize,signal) {
  try {
    if (signal?.aborted || typeof authorize !== 'function') fail('permission_denied');
    if (typeof root !== 'string' || !root.isWellFormed() || !isAbsolute(root) ||
        resolve(root) !== root || dirname(root) === root || /\p{Cc}/u.test(root) ||
        (process.platform === 'win32' && (!/^[a-z]:\\/i.test(root) ||
          /[:*?"<>|]|[. ](?:\\|$)/.test(root.slice(2))))) fail();
    const dir = join(root,'.orbit');
    const path = join(dir,'roles.json');
    // Bind the native decision to the same parents and file across the await.
    const before = inspect(root,dir,path);
    const guard = await permission(authorize,path,signal);
    const recheck = () => {
      checkPermission(guard,signal);
      const now = inspect(root,dir,path);
      if (now.workspace !== before.workspace || now.parent !== before.parent || now.file !== before.file) fail();
    };
    recheck();
    const fd = openSync(path,flags);
    try {
      const held = () => version(fstatSync(fd,{bigint:true})) === before.file;
      if (!held()) fail();
      const bytes = Buffer.alloc(before.size);
      if (readSync(fd,bytes,0,bytes.length,0) !== bytes.length || !held()) fail();
      const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
      const {roles} = parsePack(text);
      const digest = createHash('sha256').update(bytes).digest('hex');
      recheck();
      return {digest,roles};
    } finally { closeSync(fd); }
  } catch (error) {
    if (signal?.aborted) fail('unavailable');
    if (error instanceof ProjectError) throw error;
    fail();
  }
}
