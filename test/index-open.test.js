import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Catalog } from '../src/intelligence/catalog.js';

// Inject the lock error at WAL setup so the test doesn't depend on thread timing.
for (const [name, errcode, failures, attempts] of [
  ['WAL setup recovers from a busy peer and restores the normal timeout', 5, 1, 2],
  ['WAL setup stops after three retries and closes the busy connection', 5, Infinity, 4],
  ['WAL setup propagates unrelated SQLite errors immediately', 10, Infinity, 1],
]) test(name, t => {
  const home = mkdtempSync(join(tmpdir(), 'orbit-index-'));
  const error = Object.assign(new Error('WAL setup'), { code:'ERR_SQLITE_ERROR', errcode });
  const exec = DatabaseSync.prototype.exec;
  let db, calls = 0;
  t.after(() => {
    if (db?.isOpen) db.close();
    rmSync(home, { recursive:true, force:true });
  });
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql.includes('journal_mode=WAL')) {
      db = this;
      if (++calls <= failures) throw error;
    }
    return exec.call(this, sql);
  });
  if (failures === Infinity) {
    assert.throws(() => new Catalog(home, home), e => e === error);
    assert.equal(db.isOpen, false);
  } else {
    const catalog = new Catalog(home, home);
    assert.equal(catalog.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(catalog.db.prepare('PRAGMA busy_timeout').get().timeout, 1000);
  }
  assert.equal(calls, attempts);
});
