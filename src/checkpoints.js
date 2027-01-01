// Private recovery journals precede mutations. Only a verified after-image
// becomes a selectable checkpoint. Never include source in public summaries.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const limit = 2 * 1024 * 1024;
const maxFiles = 16;
const keep = 32;
const windows = process.platform === 'win32';
const digest = value => createHash('sha256').update(value).digest('hex');
const validId = /^[a-f0-9]{32}$/;
const stat = path => lstatSync(path, { bigint:true, throwIfNoEntry:false });
const identity = s => [s.dev,s.ino,s.birthtimeNs].join('-');
const stamp = s => [identity(s),s.size,s.mtimeNs,s.ctimeNs,s.nlink].join('-');
const unsafe = () => { throw Error('Unsafe checkpoint path or link'); };
const invalid = () => { throw Error('Invalid or oversized checkpoint'); };

export function fileIdentity(path) {
  const info=stat(path);
  if (!info) return;
  if (!info.isFile() || info.nlink!==1n || realpathSync.native(path)!==path) unsafe();
  return {source:identity(info),version:stamp(info),mode:Number(info.mode & 0o777n)};
}

function directory(path, create = false) {
  if (create && !stat(path)) {
    try { mkdirSync(path,{mode:0o700}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = stat(path);
  if (!info) return;
  if (!info.isDirectory() || realpathSync.native(path) !== path) unsafe();
  return info;
}

function workspace(root) {
  if (!isAbsolute(root)) unsafe();
  const info = directory(resolve(root));
  if (!info) unsafe();
  return digest(JSON.stringify([resolve(root), identity(info)]));
}

function storage({ home, root }, create = false) {
  const key = workspace(root);
  if (!isAbsolute(home)) unsafe();
  const dir = join(resolve(home),'pro','checkpoints',key);
  const rel = relative(root,dir);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) unsafe();
  // Inspect every existing component before creating anything below it.
  let path = resolve(home);
  if (!directory(dirname(path))) unsafe();
  for (const part of ['', 'pro', 'checkpoints', key]) {
    path = join(path,part);
    const info = directory(path,create);
    if (!info) return;
    if (!windows && (part === 'checkpoints' || part === key) &&
        (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n))) unsafe();
  }
  return { dir, key };
}

function files(changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > maxFiles) invalid();
  const seen = new Set();
  for (const {file} of changes) {
    if (typeof file !== 'string' || !file.isWellFormed() || file.startsWith('-') || file.length > 1024 ||
        /[\\\p{Cc}<>:"|?*]/u.test(file) || file.split('/').some(part =>
          !part || /[. ]$/.test(part) || /^\.git$/i.test(part) ||
          /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part))) unsafe();
    const name = file.normalize().toUpperCase();
    if (seen.has(name)) unsafe();
    seen.add(name);
  }
}

function textBytes(value) {
  if (value === null) return 0;
  if (typeof value !== 'string' || value.length > limit || !value.isWellFormed() || value.includes('\0')) invalid();
  return Buffer.byteLength(value);
}

// Bound the read even if the file grows between lstat and open. Recheck
// both the open handle and its name before trusting the contents.
function read(path, info, flags = constants.O_RDONLY) {
  if (!info?.isFile() || info.nlink !== 1n || realpathSync.native(path) !== path) unsafe();
  if (info.size > limit) invalid();
  const fd = openSync(path,flags | (constants.O_NOFOLLOW ?? 0));
  try {
    const data = Buffer.alloc(Number(info.size));
    if (stamp(fstatSync(fd,{bigint:true})) !== stamp(info) ||
        readSync(fd,data,0,data.length,0) !== data.length ||
        stamp(fstatSync(fd,{bigint:true})) !== stamp(info) || stamp(stat(path)) !== stamp(info)) unsafe();
    return { fd, data };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// A null after-image requires an absent leaf, never a dangling link.
// The CLI can keep the verified handle for in-place writes to that inode.
export function checkTarget(root, change, writable = false, includeText = false) {
  const {file, afterHash, created} = change;
  files([change]);
  let parent = resolve(root);
  if (!directory(parent)) unsafe();
  for (const part of file.split('/').slice(0,-1)) {
    parent = join(parent,part);
    if (!directory(parent)) unsafe();
  }
  const path = join(root,file);
  const info = stat(path);
  const conflict = () => { throw Error('Checkpoint conflict, file changed: ' + file); };
  if (afterHash === null) {
    if (info) conflict();
    return { path };
  }
  if (!info || info.size !== BigInt(change.afterBytes) || (created && created !== stamp(info)) ||
      (change.afterSource && change.afterSource!==identity(info))) conflict();
  const { fd, data } = read(path,info,writable ? constants.O_RDWR : constants.O_RDONLY);
  const matches = digest(data) === afterHash;
  if (!writable || !matches) closeSync(fd);
  if (!matches) conflict();
  return { path, fd:writable ? fd : undefined, version:stamp(info), source:identity(info),
    ...(includeText ? {text:data.toString('utf8')} : {}),
    ...(writable?{data,mode:Number(info.mode & 0o777n)}:{}) };
}

// Node's mode bits do not restrict Windows ACLs. Grant only the current
// user access to the new, still-empty file before writing any contents.
const run = promisify(execFile);
let userSid;
async function restrictWindows(path) {
  const system = join(process.env.SystemRoot,'System32');
  const options = { windowsHide:true, timeout:5000 };
  if (!userSid) {
    const {stdout} = await run(join(system,'whoami.exe'),['/user','/fo','csv','/nh'],options);
    userSid = stdout.match(/"(S-1-[0-9-]+)"\s*$/)?.[1];
    if (!userSid) unsafe();
  }
  await run(join(system,'icacls.exe'),[path,'/inheritance:r','/grant:r','*' + userSid + ':F','/Q'],options);
}

function entries(dir,suffix='.json',strict=false) {
  return readdirSync(dir).filter(name => validId.test(name.slice(0,32)) && name.slice(32)===suffix).map(name => {
    const path = join(dir,name);
    return { id:name.slice(0,32), path, info:stat(path) };
  }).filter(({info}) => {
    if (info?.isFile() && info.nlink === 1n) return true;
    if (strict) unsafe(); // Never mistake a linked record for an absent turn member.
    return false;
  }).sort((a,b) => Number(b.info.mtimeNs - a.info.mtimeNs || b.info.birthtimeNs - a.info.birthtimeNs));
}

function load(store,id,verified=verifyRecord(store,id,'.json')) {
  const record=decodeRecord(store,verified);
  if (typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at)) ||
      !(record.turn === null || Number.isSafeInteger(record.turn))) invalid();
  files(record.changes);
  for (const entry of record.changes) {
    const {before, afterHash, afterBytes, created} = entry;
    textBytes(before);
    if (afterHash === null ? before === null || afterBytes !== null :
      !/^[a-f0-9]{64}$/.test(afterHash) || !Number.isSafeInteger(afterBytes) || afterBytes < 0 || afterBytes > limit) invalid();
    if (before === null && (typeof created !== 'string' || !created)) invalid();
    if (afterHash!==null && (!entry.afterSource || !entry.afterVersion)) invalid();
  }
  const { at,turn,changes,session,review,checksum }=record;
  return { id,at,turn,changes,session,review,checksum };
}

// A coarse filesystem clock can tie both sides of the retention boundary.
// Prefer the recorded append order for those records, not directory order.
function checkpointEntries(store,strict=false) {
  const rows=entries(store.dir,'.json',strict);
  const cutoff=rows[keep]?.info.mtimeNs;
  if (cutoff!==undefined && rows[keep-1].info.mtimeNs===cutoff) {
    for (const row of rows) {
      if (row.info.mtimeNs!==cutoff) continue;
      try {
        const {order}=historyEntry(store,row.id);
        if (Number.isSafeInteger(order)) row.order=order;
      } catch { /* Keep unfamiliar records on disk. */ }
    }
    rows.sort((a,b)=>Number(b.info.mtimeNs-a.info.mtimeNs) || (b.order??0)-(a.order??0));
  }
  return rows;
}

export function getCheckpoint(options,id) {
  const store = storage(options);
  if (!store) throw Error('Checkpoint not found in this workspace');
  const {at,turn,changes}=load(store,id);
  // An undo can republish the exact revision an earlier edit replaced, on
  // a different inode. Accept only a verified restore of that file/version.
  const links=entries(store.dir,'.restored').slice(0,keep).flatMap(({id})=>{
    try { return readRecord(store,id,'.restored').links??[]; }
    catch { return []; }
  });
  for (const entry of changes) {
    if (!entry.afterVersion) continue;
    const key=digest(JSON.stringify([entry.file,entry.afterVersion]));
    const link=links.find(item=>item?.from===key);
    if (link?.source && link.version) {
      entry.afterSource=link.source;
      entry.created=link.version;
    }
  }
  return {id,at,turn,changes};
}

export function listCheckpoints(options) {
  const store = storage(options);
  if (!store) return [];
  return checkpointEntries(store).slice(0,keep).map(({id}) => {
    try {
      const {at,turn,files} = historyEntry(store,id);
      return {id,at,turn,files};
    } catch { return {id,status:'unavailable'}; }
  });
}

const reviewSession = id => typeof id==='string' && id.length>0 && id.isWellFormed();
const reviewTurn = turn => Number.isSafeInteger(turn) && turn>0;

// Only detached metadata shares this budget. Verified bytes and decoded
// changes belong to a single scan.
const summaries=new Map();
const publishedTime=at=>at.length<=27 && new Date(at).toISOString()===at;
function remember(key,summary) {
  if (summaries.size>=keep*8) {
    // FIFO misses every entry on repeated scans just over budget. Pick
    // among the oldest quarter using the incoming checksum's low byte.
    const slot=Number.parseInt(key.slice(-2),16)%(keep*2);
    summaries.delete([...summaries.keys()][slot]);
  }
  summaries.set(key,structuredClone(summary));
}

function historyEntry(store,id) {
  const verified=verifyRecord(store,id,'.json');
  const {checksum}=verified;
  const key=store.key+checksum;
  const known=summaries.get(key);
  if (known) return {...known,id,checksum,store,verified};
  const record=load(store,id,verified);
  const {session,turn,at,changes,review}=record;
  const summary={session,turn,at,files:changes.length,order:review?.order??0};
  // Cache only the writer's UTC form. Other dates can depend on the time zone.
  if (typeof session==='string' && /^[a-f0-9]{64}$/.test(session) &&
      publishedTime(at) && Number.isSafeInteger(summary.order)) remember(key,summary);
  return {...summary,id,checksum,decoded:record};
}

function* history(store) {
  for (const {id} of checkpointEntries(store,true).slice(0,keep)) yield historyEntry(store,id);
}

// The predecessor belongs to this exact session and turn. A missing prefix
// (including one lost to rotation), a fork or a legacy member invalidates the
// whole turn. Neither filesystem timestamps nor restore aliases order edits.
function collapse(records,turn) {
  const merged=new Map(), previous=new Map();
  const hash=createHash('sha256').update(String(turn)+'\n');
  let prior, order=0;
  for (const record of records) {
    const {review,changes}=record;
    if (!review || review.previous!==(previous.get(record.turn)??null) ||
        (turn===0 && prior && (review.prior!==prior.id || record.turn<prior.turn)) ||
        !Number.isSafeInteger(review.order) ||
        review.order<=order || !Array.isArray(review.after) || review.after.length!==changes.length) return;
    previous.set(record.turn,record.id);
    prior=record;
    order=review.order;
    hash.update(record.checksum);
    for (const [i,entry] of changes.entries()) {
      const {file,before,afterVersion,afterSource,afterHash,afterBytes}=entry;
      const after=review.after[i];
      // The range uses the same objects just checked in every individual
      // turn. Still check continuity across turns, including exact text.
      if (after===null ? afterHash!==null || afterVersion!==undefined || afterSource!==undefined :
          (turn!==0 && (textBytes(after)!==afterBytes || digest(after)!==afterHash)) ||
          typeof afterSource!=='string' || typeof afterVersion!=='string' ||
          !afterVersion.startsWith(afterSource+'-')) return;
      if (before===after || (before===null && entry.created!==afterVersion)) return;
      const first=merged.get(file);
      // Absence has no file identity. A delete followed by a creation
      // cannot prove continuity, even if they occurred in the same turn.
      if (first && (first.after===null || first.after!==before ||
          first.afterVersion!==entry.beforeVersion)) return;
      const change={...entry,after};
      if (first) {
        change.before=first.before;
        change.beforeVersion=first.beforeVersion;
        change.mode=first.mode;
        if (first.before===null) change.created=afterVersion;
      }
      merged.set(file,change);
    }
  }
  const all=[...merged.values()];
  files(all); // Reject aliases across separate checkpoint groups too.
  const changes=all.filter(entry=>entry.before!==entry.after);
  if (!changes.length || changes.reduce((n,c)=>n+textBytes(c.before)+textBytes(c.after),0)>limit) return;
  return {turn,at:prior.at,revision:hash.digest('hex'),changes};
}

function reviewTurns(records) {
  const groups=new Map();
  for (const row of records) {
    if (!reviewTurn(row.turn)) continue;
    if (!groups.has(row.turn)) groups.set(row.turn,[]);
    groups.get(row.turn).push(row.decoded??load(row.store,row.id,row.verified));
    row.verified=undefined; // Release this scan's buffer as soon as it has been decoded.
  }
  // Invalid order values must reach collapse without coercion during sorting.
  const order=r=>Number.isSafeInteger(r.review?.order) ? r.review.order : 0;
  const chronological=(a,b)=>order(a)-order(b);
  const ordered=[...groups.values()].map(group=>group.sort(chronological))
    .sort((a,b)=>chronological(b.at(-1),a.at(-1)));
  // An incomplete chain depends on the records. An exception during
  // validation can be transient, so retry it on the next refresh.
  let cacheable=true;
  function select(group,turn) {
    try { return collapse(group,turn); }
    catch { cacheable=false; }
  }
  const turns=ordered.map(group=>select(group,group[0].turn)).filter(Boolean);
  // Zero is a view over the retained range, never a native turn number.
  // Do not bridge a missing session record or skip an ineligible turn.
  if (turns.length>1 && turns.length===ordered.length) {
    const range=select(ordered.flat().sort(chronological),0);
    if (range) turns.unshift(range);
  }
  return {turns,cacheable};
}

// Read a workspace once per refresh, even if it contains many loaded chats.
// An unreadable record cannot safely be attributed to any one session.
function groupedHistory(options,ids,selected) {
  const byDigest=new Map(), grouped=new Map();
  for (const id of ids) if (reviewSession(id)) byDigest.set(digest(id),id);
  try {
    const store=storage(options);
    if (store) for (const record of history(store)) {
      const id=byDigest.get(record.session);
      if (!id || (selected && record.turn!==selected)) continue;
      if (!grouped.has(id)) grouped.set(id,[]);
      grouped.get(id).push(record);
    }
  } catch { grouped.clear(); }
  return grouped;
}

export function reviewCatalog(options,ids) {
  const catalog=[];
  for (const [sessionId,records] of groupedHistory(options,ids)) {
    // Membership, order and all chain checks are bound to these exact bytes.
    const key='catalog:'+digest(records.map(record=>record.checksum).join(''));
    let turns=summaries.get(key);
    if (turns) turns=structuredClone(turns);
    else {
      const result=reviewTurns(records);
      turns=result.turns.map(({turn,at,changes})=>({turn,at,files:changes.length}));
      if (result.cacheable && turns.every(row=>publishedTime(row.at))) remember(key,turns);
    }
    if (turns.length) catalog.push({sessionId,turns});
  }
  return catalog;
}

export function listReviewTurns(options) {
  return reviewCatalog(options,[options.sessionId])[0]?.turns??[];
}

// A newer edit or undo in this workspace also invalidates a demonstration
// of an older turn, even if that turn's own files did not change.
export function reviewHistoryMark(options) {
  const store=storage(options);
  if (!store) invalid();
  return digest(JSON.stringify(['.json','.restored'].map(ext=>
    entries(store.dir,ext,true).slice(0,keep).map(({id,info})=>id+':'+stamp(info)).sort())));
}

export function getReviewTurn(options,turn) {
  const records=groupedHistory(options,[options.sessionId],turn).get(options.sessionId);
  const result=records && (turn===0 || reviewTurn(turn)) && reviewTurns(records).turns.find(row=>row.turn===turn);
  if (result) return result;
  throw Error('Review turn unavailable');
}

async function publish({home,root},record,suffix,review) {
  const store = storage({home,root},true);
  const at = new Date().toISOString();
  const envelope={version:1,workspace:store.key,nonce:randomUUID(),at,...record};
  let body=Buffer.from(JSON.stringify({...envelope,review}));
  // Escaping can push an otherwise valid checkpoint past the on-disk cap.
  // Keep ordinary undo available, but never publish a partial review.
  if (review && body.length>limit) body=Buffer.from(JSON.stringify(envelope));
  if (body.length > limit) invalid();
  const id = digest(body).slice(0,32);
  const temp = join(store.dir,id + '.tmp');
  const fd = openSync(temp,'wx',0o600);
  const owned = () => {
    const info = stat(temp);
    return info?.isFile() && info.nlink === 1n && identity(info) === identity(fstatSync(fd,{bigint:true}));
  };
  let published = false;
  try {
    if (windows) await restrictWindows(temp);
    if (storage({home,root})?.dir !== store.dir || !owned()) unsafe();
    writeFileSync(fd,body);
    fsyncSync(fd);
    renameSync(temp,join(store.dir,id + suffix));
    published = true;
  } finally {
    try { if (!published && owned()) unlinkSync(temp); }
    finally { closeSync(fd); }
  }
  return {store,id,at};
}

function verifyRecord(store,id,suffix) {
  if (typeof id!=='string' || !validId.test(id)) invalid();
  const path=join(store.dir,id+suffix);
  const info=stat(path);
  if (!info) throw Error('Checkpoint not found in this workspace');
  const {fd,data}=read(path,info);
  closeSync(fd);
  const checksum=digest(data);
  if (checksum.slice(0,32)!==id) invalid();
  return {data,checksum};
}

function decodeRecord(store,{data,checksum}) {
  const value=JSON.parse(data);
  if (value.version!==1 || value.workspace!==store.key) invalid();
  return {...value,checksum};
}

function readRecord(store,id,suffix) {
  return decodeRecord(store,verifyRecord(store,id,suffix));
}

// A receipt contains only hashes and file identities for the changes we
// undid. Read any remaining text only after native read authorization and
// only from a revision produced by this exact review. Never rebase a diff
// onto unknown content, even when the same bytes reappear on a new inode.
export function remainingReview(options,record) {
  const initial={base:record.revision,step:0,results:[]};
  const store=storage(options);
  if (!store) invalid();
  let latest;
  for (const {id} of entries(store.dir,'.restored',true).slice(0,keep)) {
    const {receipt,checksum}=readRecord(store,id,'.restored');
    if (receipt?.base!==record.revision) continue;
    if (!reviewTurn(receipt.step) || !Array.isArray(receipt.results)) invalid();
    if (receipt.step===latest?.receipt.step) invalid();
    if (!latest || receipt.step>latest.receipt.step) latest={receipt,checksum};
  }
  if (!latest) return {...record,receipt:initial};
  const {receipt,checksum}=latest;
  files(receipt.results);
  const updated=new Map(receipt.results.map(item=>[item.file,item]));
  const changes=[];
  for (const original of record.changes) {
    const result=updated.get(original.file);
    if (!result) { changes.push(original); continue; }
    updated.delete(original.file);
    const {afterHash,afterSource,afterVersion,afterBytes}=result;
    const proof={file:original.file,afterHash,afterSource,afterVersion,afterBytes};
    const {version,text}=checkTarget(options.root,proof,false,true);
    if (version!==afterVersion || (afterHash!==null && digest(text)!==afterHash)) invalid();
    const after=afterHash===null?null:text;
    if (original.before===after) continue;
    if (original.before===null || original.after===null || after===null) invalid();
    changes.push({...original,...proof,after});
  }
  if (updated.size) invalid();
  return {...record,revision:checksum,receipt,changes};
}

// Report only file identities confirmed by the restore's final handle check.
export async function recordRestore(options,targets) {
  const links=targets.flatMap(({entry,fd})=>{
    if (!entry.beforeVersion || entry.before===null) return [];
    const info=fstatSync(fd,{bigint:true});
    return [{from:digest(JSON.stringify([entry.file,entry.beforeVersion])),source:identity(info),version:stamp(info)}];
  });
  let receipt;
  if (options.receipt) {
    const {base,step,results}=options.receipt;
    const next=new Map(results.map(item=>[item.file,item]));
    for (const {entry:{file,before},fd} of targets) {
      const info=before===null ? null : fstatSync(fd,{bigint:true});
      next.set(file,info ? {file,afterHash:digest(before),afterBytes:textBytes(before),
        afterSource:identity(info),afterVersion:stamp(info)} : {file,afterHash:null});
    }
    receipt={base,step:step+1,results:[...next.values()]};
  }
  if (!links.length && !receipt) return;
  const {store}=await publish(options,{links,receipt},'.restored');
  for (const old of entries(store.dir,'.restored').slice(keep)) {
    try { readRecord(store,old.id,'.restored'); unlinkSync(old.path); } catch { /* Preserve unfamiliar entries. */ }
  }
}

// Preserve interrupted work separately. Never evict it as part of the
// ordinary history rotation or treat its unconfirmed contents as restorable.
export async function writeRecovery({home,root,kind,changes}) {
  if (kind!=='edit' && kind!=='restore') invalid();
  files(changes);
  let bytes=0;
  const images=changes.map(({file,before,mode})=>{
    bytes+=textBytes(before);
    if (bytes>limit) invalid();
    return {file,before,mode};
  });
  const {store,id}=await publish({home,root},{kind,changes:images},'.recovery');
  return {id,discard(){
    if (storage({home,root})?.dir!==store.dir) unsafe();
    readRecord(store,id,'.recovery');
    unlinkSync(join(store.dir,id+'.recovery'));
  }};
}

export function listRecovery(options) {
  const store=storage(options);
  if (!store) return [];
  return readdirSync(store.dir).filter(name=>/^[a-f0-9]{32}\.recovery$/.test(name)).map(name=>{
    const id=name.slice(0,32);
    const {at,kind,changes}=readRecord(store,id,'.recovery');
    files(changes);
    return {id,at,kind,files:changes.map(c=>c.file),path:join(store.dir,name)};
  });
}

// Serialize review appends in this process across the asynchronous Windows
// ACL step. A competing writer that forks a predecessor fails closed on read.
const writers=new Map();
async function appendReview(options,record,after) {
  const store=storage(options,true);
  async function append() {
    if (storage(options)?.dir!==store.dir) unsafe();
    let order=0, previous, prior;
    try {
      for (const item of history(store)) {
        const n=item.order;
        if (!Number.isSafeInteger(n) || n<0 || n===Number.MAX_SAFE_INTEGER) invalid();
        order=Math.max(order,n);
        if (item.session!==record.session) continue;
        if (!prior || n>prior.order) prior={id:item.id,order:n};
        if (item.turn===record.turn && (!previous || n>previous.order)) previous={id:item.id,order:n};
      }
    } catch { return publish(options,record,'.json'); }
    return publish(options,record,'.json',{order:order+1,previous:previous?.id??null,prior:prior?.id??null,after});
  }
  const prior=writers.get(store.dir)??Promise.resolve();
  const pending=prior.then(append,append);
  writers.set(store.dir,pending);
  try { return await pending; }
  finally { if (writers.get(store.dir)===pending) writers.delete(store.dir); }
}

export async function saveCheckpoint({home,root,sessionId,turn,changes,review=false}) {
  files(changes);
  let bytes = 0;
  const texts=[];
  const images = changes.map(({file,before,after,mode,beforeVersion,afterVersion}) => {
    bytes += textBytes(before) + textBytes(after);
    if (before === after || bytes > limit) invalid();
    const entry = { file, before, afterHash:after === null ? null : digest(after),
      afterBytes:after === null ? null : Buffer.byteLength(after),mode,beforeVersion };
    const {version,source} = checkTarget(root,entry);
    if (afterVersion!==undefined && afterVersion!==version) invalid();
    texts.push(after);
    entry.afterSource=source;
    entry.afterVersion=version;
    if (before === null) entry.created = version;
    return entry;
  });
  const record={session:digest(String(sessionId)),turn:Number.isSafeInteger(turn) ? turn : null,changes:images};
  const {store,id,at}=review===true && reviewSession(sessionId) && reviewTurn(turn) ?
    await appendReview({home,root},record,texts) :
    await publish({home,root},record,'.json');
  for (const old of checkpointEntries(store).slice(keep)) {
    // Prune only intact records from this workspace.
    try { load(store,old.id); unlinkSync(old.path); } catch { /* Leave unfamiliar files alone. */ }
  }
  return { id, at, files:images.length };
}
