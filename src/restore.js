import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { checkTarget, recordRestore, writeRecovery } from './checkpoints.js';

function conflict() {
  throw Error('Checkpoint conflict, file changed during restore');
}

function requireAccess(guard) {
  if (guard !== undefined && guard() !== true) throw Error('Restore permission revoked');
}

// Check even partial writes against the held handle. Never open a replacement
// for rollback, or undo another writer's edits to the same inode.
function verify({fd,path,expected},guard,name = path) {
  requireAccess(guard);
  const held = fs.fstatSync(fd,{bigint:true});
  if (held.nlink !== 1n || held.size !== BigInt(expected.length)) conflict();
  const bytes = Buffer.alloc(expected.length);
  if (fs.readSync(fd,bytes,0,bytes.length,0) !== bytes.length || !bytes.equals(expected)) conflict();
  const current = fs.lstatSync(name,{bigint:true});
  if (!current.isFile() || current.nlink !== 1n || held.dev !== current.dev ||
      held.ino !== current.ino || held.size !== current.size || held.mtimeNs !== current.mtimeNs ||
      held.ctimeNs !== current.ctimeNs || fs.realpathSync.native(name) !== name) conflict();
}

// Move before unlinking so even a replacement racing the rename survives.
function removeCreation(target,guard) {
  const {path} = target;
  verify(target,guard);
  requireAccess(guard);
  const directory = fs.mkdtempSync(join(dirname(path),'.orbit-restore-'));
  const moved = join(directory,'original');
  try {
    requireAccess(guard);
    fs.renameSync(path,moved);
    try {
      verify(target,guard,moved);
      requireAccess(guard);
      fs.unlinkSync(moved);
      target.removed = true;
    } catch (error) {
      try { fs.linkSync(moved,path); fs.unlinkSync(moved); }
      catch { throw Error('Restore interrupted. Preserved file at ' + moved); }
      throw error;
    }
  } finally {
    try { fs.rmdirSync(directory); } catch { /* Never remove a non-empty recovery folder. */ }
  }
}

function write(target,data,mode,guard) {
  const {fd} = target;
  const image = Buffer.alloc(Math.max(target.expected.length,data.length));
  target.expected.copy(image);
  let offset = 0;
  while (offset < data.length) {
    verify(target,guard);
    requireAccess(guard);
    const count = fs.writeSync(fd,data,offset,data.length-offset,offset);
    if (!count) throw Error('Restore write made no progress');
    data.copy(image,offset,offset,offset+count);
    offset += count;
    // Until truncate succeeds a shorter write still has the old suffix.
    target.expected = image.subarray(0,Math.max(offset,target.expected.length));
  }
  verify(target,guard);
  requireAccess(guard);
  fs.ftruncateSync(fd,data.length);
  target.expected = data;
  if (mode !== undefined && process.platform !== 'win32') {
    requireAccess(guard);
    fs.fchmodSync(fd,mode & 0o777);
  }
  requireAccess(guard);
  fs.fsyncSync(fd);
  verify(target,guard);
}

// Revocation stops forward work. Compensating writes must still run, subject
// to the same handle, path and byte checks as any interrupted restore.
function rollback(root,target) {
  const {entry,path,data,mode} = target;
  if (target.removed) {
    checkTarget(root,{file:entry.file,afterHash:null});
    const fd = fs.openSync(path,'wx+',0o600);
    try { write({path,fd,expected:Buffer.alloc(0)},data,mode); }
    finally { fs.closeSync(fd); }
  } else if (target.createdHere) {
    removeCreation(target);
  } else if (target.started) {
    verify(target);
    if (!target.expected.equals(data)) write(target,data);
  }
}

// Web callers supply a synchronous eligibility check and the exact reviewed
// version. For partial undo, before is the selected text without beforeVersion.
// The CLI keeps its existing checkTarget rules for successive restores.
export async function restoreEntries({home,root,receipt},entries,commit,guard,validate) {
  const targets = [];
  try {
    for (const change of entries) {
      requireAccess(guard);
      const entry = {...change};
      const target = checkTarget(root,entry,commit);
      targets.push({...target,entry,expected:target.data ?? Buffer.alloc(0)});
      if (guard !== undefined && entry.afterHash !== null && target.version !== entry.afterVersion) conflict();
    }
    requireAccess(guard);
    if (!commit) return;
    const changes = targets.map(({entry,data,mode}) => {
      const before = data?.toString('utf8') ?? null;
      if (data && !Buffer.from(before).equals(data)) conflict();
      return {file:entry.file,before,mode};
    });
    const recheck = ({entry,version}) => {
      requireAccess(guard);
      if (checkTarget(root,entry).version !== version) conflict();
    };
    const verifyResult = target => {
      if (target.removed) {
        requireAccess(guard);
        checkTarget(root,{file:target.entry.file,afterHash:null});
      } else verify(target,guard);
    };
    // Leave removals until all edits and recreations have synced.
    targets.sort((a,b) => (a.entry.before === null) - (b.entry.before === null));
    requireAccess(guard);
    const journal = await writeRecovery({home,root,changes,kind:'restore'});
    let completed = false;
    try {
      targets.forEach(recheck);
      for (const target of targets) {
        recheck(target);
        const {before,mode} = target.entry;
        if (before === null) {
          removeCreation(target,guard);
          continue;
        }
        if (target.fd === undefined) {
          requireAccess(guard);
          target.fd = fs.openSync(target.path,'wx+',0o600);
          target.createdHere = true;
        }
        target.started = true;
        write(target,Buffer.from(before),target.createdHere ? mode : undefined,guard);
      }
      targets.forEach(verifyResult);
      requireAccess(guard);
      if (validate) {
        await validate();
        targets.forEach(verifyResult);
      }
      await recordRestore({home,root,receipt},targets);
      if (guard !== undefined) targets.forEach(verifyResult);
      requireAccess(guard);
      completed = true;
      journal.discard();
    } catch (error) {
      if (completed && guard === undefined) throw Error('Restore completed. Could not discard recovery ' + journal.id);
      let incomplete = false;
      for (const target of targets.reverse()) {
        try { rollback(root,target); }
        catch { incomplete = true; }
      }
      const status = incomplete ? 'Rollback incomplete.' : 'Restore stopped.';
      throw Error(status + ' Recovery ' + journal.id + '. ' + error.message);
    }
  } finally {
    for (const {fd} of targets) if (fd !== undefined) fs.closeSync(fd);
  }
}
