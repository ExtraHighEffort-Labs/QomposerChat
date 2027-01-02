// Local, operator-owned trees only. No staged module is loaded. The caller
// owns serialization, approval of the digest and selection of a release.
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { version } from './harness.js';
import { isAppVersion } from '../src/release-version.js';

const base = 'node_modules/@deepseek-ai/dsh-base/';
const stamp = base + 'intelligence/version.js';
const cache = base + 'intelligence/.ts-cache';
const windows = process.platform === 'win32';
const statOptions = {bigint:true};
const invalid = () => { throw Error('Unsafe or invalid QomposerChat release'); };
const changed = () => { throw Error('QomposerChat release changed during verification'); };
const identity = s => [s.dev,s.ino,s.birthtimeNs].join(':');
const revision = s => [identity(s),s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');

// Drain in-flight operations even on error. No background copies after rejection.
async function each(items, visit) {
  let next = 0, failure;
  async function run() {
    const lane = {};
    while (!failure && next < items.length) {
      try { await visit(items[next++],lane); }
      catch (error) { failure ??= error; }
    }
  }
  await Promise.all(Array.from({length:Math.min(12,items.length)},run));
  if (failure) throw failure;
}

function component(name) {
  if (!name || !name.isWellFormed() || /[\p{Cc}<>:"/\\|?*]|[. ]$/u.test(name) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)) invalid();
}

async function directory(path) {
  // As for worktree allocation, restrict Windows to the system volume.
  // A drive letter by itself doesn't exclude mapped network shares.
  if (typeof path !== 'string' || (windows
    ? !/^[A-Z]:\\/.test(path) || path[0] !== process.env.SystemRoot?.[0]
    : !/^\/[^/]/.test(path)) || resolve(path) !== path) invalid();
  let dir = parse(path).root, info;
  for (const name of path.slice(dir.length).split(sep)) {
    component(name);
    dir = join(dir,name);
    info = await fs.lstat(dir,statOptions);
    if (!info.isDirectory()) invalid();
  }
  if (await fs.realpath(path) !== path ||
      (!windows && (info.uid !== BigInt(process.getuid()) || info.mode & 0o022n))) invalid();
  return info;
}

// Only the builder's optional Node compile cache is mutable. Validate every
// entry, but never transfer bytecode. The worker skips a missing cache. Pool
// copies must stay cache-free, including on subsequent inspections.
function generated(name,dir,pooled) {
  if (name !== cache && !name.startsWith(cache + '/')) return false;
  const suffix = name.slice(cache.length);
  if (pooled || !(dir ? /^(?:\/v\d+\.\d+\.\d+-[a-z0-9_]+-[0-9a-f]{8})?$/
    : /^\/v\d+\.\d+\.\d+-[a-z0-9_]+-[0-9a-f]{8}\/[0-9a-f]{8}$/).test(suffix)) invalid();
  return true;
}

async function inventory(root) {
  const info = await directory(root);
  const pooled = /^[0-9a-f]{16}$/i.test(basename(root));
  const entries = [{path:root,name:'',dir:true,rev:revision(info)}];
  let frontier = entries.slice();
  while (frontier.length) {
    const children = [];
    await each(frontier,async parent => {
      const seen = new Set();
      for (const raw of await fs.readdir(parent.path,{encoding:'buffer'})) {
        if (!isUtf8(raw)) invalid();
        const part = raw.toString();
        component(part);
        const key = windows ? part.toUpperCase() : part;
        if (seen.has(key)) invalid();
        seen.add(key);
        const name = parent.name ? parent.name + '/' + part : part;
        if (windows && name.toLowerCase() === cache && name !== cache) invalid();
        children.push({name,path:join(parent.path,part)});
      }
    });
    await each(children,async entry => {
      const s = await fs.lstat(entry.path,statOptions);
      entry.dir = s.isDirectory();
      if ((!entry.dir && (!s.isFile() || s.nlink !== 1n)) || s.dev !== info.dev ||
          !Number.isSafeInteger(Number(s.size)) || await fs.realpath(entry.path) !== entry.path) invalid();
      entry.rev = revision(s);
      entry.size = Number(s.size);
      entry.mode = Number(s.mode & 0o777n);
      entry.generated = generated(entry.name,entry.dir,pooled);
      entries.push(entry);
    });
    frontier = children.filter(entry => entry.dir);
  }
  return entries;
}

async function read(entry,consume) {
  const file = await fs.open(entry.path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (revision(await file.stat(statOptions)) !== entry.rev) changed();
    return await consume(file);
  } finally { await file.close(); }
}

async function releaseId(entries) {
  const required = name => {
    const entry = entries.find(e => e.name === name);
    if (!entry || entry.dir || !entry.size) invalid();
    return entry;
  };
  required('lib/bin.js');
  required(base + 'remote.js');
  async function text(name,limit) {
    const entry = required(name);
    if (entry.size > limit) invalid();
    const data = await read(entry,file => file.readFile());
    if (data.length !== entry.size || !isUtf8(data)) invalid();
    return data.toString();
  }
  let pkg;
  try { pkg = JSON.parse(await text('package.json',1024 * 1024)); }
  catch { invalid(); }
  // Parse only the two generated declarations (or the legacy build alone).
  // Never load executable code from a staged tree to obtain its version.
  const match = /^export const buildId = "([0-9a-f]{16})";(?:\r?\nexport const appVersion = "([^"\r\n]+)";)?(?:\r?\n)?$/.exec(await text(stamp,192));
  if (pkg?.name !== '@deepseek-ai/dsh' || pkg.version !== version || pkg.bin?.dsh !== 'lib/bin.js' ||
      (pkg.type !== undefined && pkg.type !== 'module') || !match) invalid();
  const folder = basename(entries[0].path);
  if (/^[0-9a-f]{16}$/i.test(folder) && folder !== match[1]) invalid();
  const [,build,appVersion]=match;
  if (appVersion===undefined) return {build};
  if (!isAppVersion(appVersion)) invalid();
  return {build,appVersion};
}

async function hashFile(entry,lane,target) {
  await read(entry,async file => {
    const hash = createHash('sha256');
    const buffer = lane.buffer ??= Buffer.allocUnsafe(256 * 1024);
    let output;
    try {
      if (target) {
        if (await fs.realpath(dirname(target)) !== dirname(target)) changed();
        output = await fs.open(target,'wx',entry.mode);
      }
      let remaining = entry.size;
      while (remaining) {
        const {bytesRead} = await file.read(buffer,0,Math.min(remaining,buffer.length),null);
        if (!bytesRead) changed();
        const chunk = buffer.subarray(0,bytesRead);
        hash.update(chunk);
        if (output) await output.writeFile(chunk);
        remaining -= bytesRead;
      }
      entry.hash = hash.digest('hex');
    } finally { await output?.close(); }
  });
}

async function verify(entries) {
  await each(entries,async entry => {
    if (revision(await fs.lstat(entry.path,statOptions)) !== entry.rev) changed();
  });
  const [root] = entries;
  if (revision(await directory(root.path)) !== root.rev) changed();
}

async function makeDirectories(content,target) {
  // Reserve each directory exclusively. Siblings can be created in parallel.
  const levels = [];
  for (const entry of content) {
    if (!entry.dir) continue;
    const depth = entry.name.split('/').length - 1;
    (levels[depth] ??= []).push(join(target,entry.name));
  }
  for (const level of levels) {
    await each(level,async path => {
      if (await fs.realpath(dirname(path)) !== dirname(path)) changed();
      await fs.mkdir(path,{mode:0o700});
    });
  }
}

async function fingerprint(entries,release,target) {
  const content = entries.filter(e => e.name && !e.generated);
  content.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const files = content.filter(e => !e.dir);
  if (target) {
    // Write the identity last. Never remove or repair an existing tree.
    await makeDirectories(content,target);
    await each(files.filter(e => e.name !== stamp),(e,lane) => hashFile(e,lane,join(target,e.name)));
    await verify(entries);
    await hashFile(files.find(e => e.name === stamp),{},join(target,stamp));
  } else {
    await each(files,hashFile);
  }
  const tree = createHash('sha256');
  let bytes = 0;
  for (const e of content) {
    if (!e.dir) bytes += e.size;
    tree.update(JSON.stringify(e.dir ? ['dir',e.name] : ['file',e.name,e.size,e.hash]) + '\n');
  }
  if (!Number.isSafeInteger(bytes)) invalid();
  return {...release,digest:tree.digest('hex'),files:files.length,bytes};
}

export async function inspectRelease(dir) {
  const entries = await inventory(dir);
  const record = await fingerprint(entries,await releaseId(entries));
  await verify(entries);
  return record;
}

// Stream bounded batches in stable order. Apply the same link,
// identity and mid-copy mutation checks as a managed desktop release.
export async function visitRuntime(dir, visit) {
  const entries = await inventory(dir);
  const stamp = await releaseId(entries);
  const files = entries.filter(e => !e.dir && !e.generated && e.name !== '.pro-source');
  files.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (let i=0; i<files.length;) {
    const batch=[];
    let bytes=0;
    while (i<files.length && batch.length<32 && bytes<16*1024*1024) {
      const file=files[i++];
      if (/(^|\/)(?:\.env|\.npmrc|\.git|[^/]*\.log)(?:$|\/)/i.test(file.name))
        throw Error('Unexpected local files in the runtime. Package a clean offline build.');
      batch.push(file);
      bytes+=file.size;
    }
    await each(batch, async file => { file.data = await read(file, handle => handle.readFile()); });
    for (const file of batch) {
      await visit(file.name, file.data);
      file.data = undefined;
    }
  }
  await verify(entries);
  return stamp;
}

export async function stageRelease(source,pool) {
  const owner = identity(await directory(pool));
  const entries = await inventory(source);
  const release = await releaseId(entries);
  const target = join(pool,release.build);
  if (source === pool || source.startsWith(pool + sep) || pool.startsWith(source + sep)) invalid();
  if (identity(await directory(pool)) !== owner) changed();
  const existing = await fs.lstat(target).catch(error=>{
    if (error.code !== 'ENOENT') throw error;
  });
  // An interruption must not reserve the final build name. Publish the
  // checked copy in a single rename, without repairing any prior tree.
  const working = existing ? target : await fs.mkdtemp(join(pool,'.staging-'));
  const allocated = identity(await directory(working));
  const expected = await fingerprint(entries,release,existing ? undefined : working);
  const staged = await inventory(working);
  if (staged.some(e=>e.generated)) invalid();
  const actual = await fingerprint(staged,await releaseId(staged));
  await verify(entries);
  await verify(staged);
  if (identity(await directory(pool)) !== owner || identity(await directory(working)) !== allocated ||
      actual.build !== release.build || actual.appVersion !== release.appVersion || actual.digest !== expected.digest ||
      actual.files !== expected.files || actual.bytes !== expected.bytes) changed();
  if (!existing) {
    const conflict = await fs.lstat(target).catch(error=>{
      if (error.code !== 'ENOENT') throw error;
    });
    if (conflict) changed();
    await fs.rename(working,target);
    if (identity(await directory(target)) !== allocated) changed();
  }
  return actual;
}
