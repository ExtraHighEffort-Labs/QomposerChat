import { randomBytes } from 'node:crypto';
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, openSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { privateDirectory } from '../src/project-memory.js';
import { inspectRelease, stageRelease } from './release-files.js';
import { project } from './harness.js';
import { isAppVersion } from '../src/release-version.js';

const id = value => typeof value==='string' && /^[0-9a-f]{16}$/.test(value);
const nonce = () => randomBytes(16).toString('hex');
const validTag = value => typeof value==='string' && /^[a-f0-9]{32}$/.test(value);
const invalid = () => { throw Error('Invalid local QomposerChat release record'); };
const same = (a,b) => a.build===b.build && a.appVersion===b.appVersion &&
  a.digest===b.digest && a.files===b.files && a.bytes===b.bytes;
const identity = stat => [stat.dev,stat.ino,stat.birthtimeNs].join('/');
const stat = path => lstatSync(path,{bigint:true,throwIfNoEntry:false});

function release(value) {
  const versioned=Object.hasOwn(value ?? {},'appVersion');
  if (!id(value?.build) || typeof value.digest!=='string' || !/^[0-9a-f]{64}$/.test(value.digest) ||
      !Number.isSafeInteger(value.files) || value.files<1 || !Number.isSafeInteger(value.bytes) ||
      value.bytes<1 || (versioned && !isAppVersion(value.appVersion)) ||
      Object.keys(value).length!==(versioned ? 5 : 4)) invalid();
  return value;
}

function read(path) {
  const before=stat(path);
  if (!before) return;
  if (!before.isFile() || before.nlink!==1n || before.size>2048n || realpathSync.native(path)!==path) invalid();
  const fd=openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0));
  try {
    if (identity(fstatSync(fd,{bigint:true}))!==identity(before)) invalid();
    const value=JSON.parse(readFileSync(fd,'utf8'));
    if (value?.version!==1 || !validTag(value.tag)) invalid();
    return value;
  } finally { closeSync(fd); }
}

function publish(path,value) {
  const part=path+'.'+nonce();
  const fd=openSync(part,'wx',0o600);
  try {
    try { writeFileSync(fd,JSON.stringify(value)); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(part,path);
  } catch (error) {
    try { unlinkSync(part); } catch {}
    throw error;
  }
}

// Local operator boundary. Only the CLI writes stage.json. The web host
// can select its exact receipt or the most recent successful predecessor.
export async function releaseStore(dir,{create=false}={}) {
  if (!isAbsolute(dir??'') || resolve(dir)!==dir) throw Error('Set DSH_PRO_RELEASE_DIR to a dedicated absolute directory');
  const rel=relative(project,dir);
  if (!isAbsolute(rel) && !rel.startsWith('..'+sep)) throw Error('Keep releases outside the project');
  const root=await privateDirectory(dir,create);
  const stamp=identity(stat(root));
  function guard() {
    if (realpathSync.native(root)!==root || identity(stat(root))!==stamp) invalid();
  }
  const active=join(root,'active.json'),stage=join(root,'stage.json');
  function staged() {
    guard();
    const record=read(stage);
    if (record) release(record.build);
    return record;
  }
  function selection() {
    guard();
    const record=read(active);
    if (!record) {
      const first=staged();
      if (!first) throw Error('Stage a verified offline release before starting the managed server');
      return {version:1,tag:first.tag,current:first.build,previous:null};
    }
    release(record.current);
    if (record.previous!==null) release(record.previous);
    return record;
  }
  return {
    root,selection,staged,
    async stage(source) {
      guard();
      const build=await stageRelease(source,root);
      guard();
      publish(stage,{version:1,tag:nonce(),build:release(build)});
      return build;
    },
    async verify(record) {
      guard();
      const path=join(root,release(record).build);
      const actual=await inspectRelease(path);
      guard();
      if (!same(actual,record)) invalid();
      return path;
    },
    save({current,previous,tag}) {
      guard();
      if (!validTag(tag)) invalid();
      publish(active,{version:1,tag,current:release(current),previous:previous && release(previous)});
    },
  };
}
