import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { zstdCompressSync } from 'node:zlib';
import { harness, runtime } from '../scripts/harness.js';

const load = name => import(pathToFileURL(harness(runtime).resolve('@deepseek-ai/' + name)));
const { Context } = await load('cordis');
const { JsonlSessionPersistence } = await load('dsh-session-persistence-jsonl');
const { sessionFormatCatalog: catalog } = await load('dsh-session-format-catalog');
const { sessionFormatLogFilename } = await load('dsh-session-format');
const { SessionAlreadyExistsError, SessionFormatUnsupportedError, SessionPersistenceCorruptionError,
  SessionPersistenceNotFoundError } = await load('dsh-session-persistence');

async function fixture(t, compression = 'zstd', listConcurrency) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orbit-jsonl-'));
  const ctx = new Context();
  t.after(async () => {
    try { await ctx.fiber.dispose(); }
    finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }); }
  });
  const store = new JsonlSessionPersistence(ctx, { root, compression, listConcurrency });
  const header = (id, project) => ({ id, cwd: join(root, project), version: catalog.currentVersion,
    isSeeded: false, delegationDepth: 0, createdAt: 1700000000000 });
  function line(value) {
    const bytes = Buffer.from(JSON.stringify(value) + '\n');
    return compression === 'none' ? bytes : zstdCompressSync(bytes);
  }
  function event(meta, seq, title) {
    return line(catalog.encodeCurrentEvent({ type: 'session/title', seq, time: meta.createdAt + seq,
      data: { title, source: { kind: 'user' }, messageSeqs: [] } }));
  }
  async function put(meta, title = 'initial', path = store.locate(meta).path) {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, Buffer.concat([line(catalog.encodeCurrentHeader(meta, 0)),
      event(meta, 0, title)]));
    return path;
  }
  return { root, store, header, put, event };
}

for (const compression of ['none', 'zstd']) {
  test('lookup rechecks changes, removal, corruption and header identity · ' + compression, async t => {
    const { store, header, put } = await fixture(t, compression);
    const meta = header('key/~α', 'first');
    const path = await put(meta);
    const h = await store.open(meta.id, 'read');
    try {
      await put(meta, 'changed after open');
      assert.equal((await h.read()).events[0].data.title, 'changed after open');
      await put(header('another', 'first'), 'different id', path);
      await assert.rejects(h.read(), /does not match header id/);
      await put(header(meta.id, 'other'), 'wrong project', path);
      await assert.rejects(h.read(), /and cwd identify/);
      await fs.writeFile(path, 'broken header\n');
      await assert.rejects(h.read(), SessionPersistenceCorruptionError);
      await fs.unlink(path);
      await assert.rejects(h.read(), SessionPersistenceNotFoundError);
      assert.equal(await store.stat(meta.id), undefined);
      const moved = await put(header(meta.id, 'second'), 'another project');
      assert.equal((await store.stat(meta.id)).location.path, moved);
      assert.equal((await h.read()).events[0].data.title, 'another project');
    } finally { await h.close(); }
  });

  test('lookup refuses legacy and mixed logs added after startup · ' + compression, async t => {
    const { store, header, put } = await fixture(t, compression);
    const meta = header('key/~α', 'present');
    const path = await put(meta);
    const h = await store.open(meta.id, 'read');
    try {
      const dir = dirname(store.locate(header(meta.id, 'added')).path);
      await fs.mkdir(dir, { recursive: true });
      for (const suffix of ['.jsonl', '.jsonl.zstd']) {
        const legacy = dir + suffix;
        await fs.writeFile(legacy, 'legacy');
        await assert.rejects(h.read(), /unsupported flat-file layout/);
        await fs.unlink(legacy);
      }
      const incompatible = join(dir, sessionFormatLogFilename(catalog.currentVersion)
        + (compression === 'none' ? '.zstd' : ''));
      await fs.writeFile(incompatible, 'incompatible');
      await assert.rejects(h.read(), /configured for compression/);
      await fs.unlink(incompatible);
      const generation = version => join(dirname(path), sessionFormatLogFilename(version)
        + (compression === 'zstd' ? '.zstd' : ''));
      await fs.writeFile(generation(1), 'unselected');
      assert.equal((await h.read()).events.length, 1);
      await fs.writeFile(generation(10), 'future');
      await assert.rejects(h.read(), SessionFormatUnsupportedError);
    } finally { await h.close(); }
  });
}

test('lookup scans all 128 projects again for collisions and duplicate ids', async t => {
  const { store, header, put } = await fixture(t);
  for (let i = 0; i < 128; i++) await put(header('id-' + i, String(i).padStart(3, '0')));
  assert.equal((await store.list()).length, 128);
  const shadow = header('id-0', '127');
  await assert.rejects(store.create(shadow), SessionAlreadyExistsError);
  const h = await store.open(shadow.id, 'read');
  try {
    const duplicate = await put(shadow);
    await assert.rejects(h.read(), /duplicate JSONL session id/);
    await assert.rejects(store.stat(shadow.id), /duplicate JSONL session id/);
    await assert.rejects(store.open(shadow.id, 'write'), /duplicate JSONL session id/);
    await fs.unlink(duplicate);
    assert.equal((await h.read()).events[0].data.title, 'initial');
  } finally { await h.close(); }
});

for (const compression of ['none', 'zstd']) {
  test('a concurrent open cannot prime a reader with a disputed revision · ' + compression,
    { timeout: 10000 }, async t => {
      const { store, header, put, event } = await fixture(t, compression);
      const source = header('shared', 'original'), other = header('shared', 'later');
      const path = await put(source), duplicate = store.locate(other).path;
      const a = dirname(path), b = dirname(duplicate);
      await fs.mkdir(b, { recursive: true });
      const reader = await store.open(source.id, 'read');
      t.after(() => reader.close());
      assert.equal((await reader.read()).events.length, 1);
      t.mock.method(store, 'listProjectDirs', async () => [dirname(b), dirname(a)]);
      const select = store.resolveGenerationInDirectory;
      const gates = [0, 1].map(() => ({ seen: Promise.withResolvers(), resume: Promise.withResolvers() }));
      let next = 0;
      t.mock.method(store, 'resolveGenerationInDirectory', async function (dir, signal) {
        const item = await select.call(this, dir, signal);
        if (dir === b && next < gates.length) {
          const gate = gates[next++];
          assert.equal(item, undefined);
          gate.seen.resolve();
          await gate.resume.promise;
        }
        return item;
      });

      // Both operations observe the empty project before publication. Let
      // open finish first so it would populate the memo used by the reader.
      const rejected = /duplicate JSONL session id/;
      const reading = assert.rejects(reader.read(), rejected);
      let opening;
      try {
        await gates[0].seen.promise;
        opening = assert.rejects(store.open(source.id, 'read').then(h=>h.close()), rejected);
        await gates[1].seen.promise;
        await put(other);
        await fs.appendFile(path, event(source, 1, 'after collision'));
        gates[1].resume.resolve();
        await opening;
      } finally {
        for (const gate of gates) gate.resume.resolve();
        await Promise.allSettled([opening, reading]);
      }
      await reading;
      await fs.unlink(duplicate);
      assert.equal((await reader.read()).events[1].data.title, 'after collision');
    });

  for (const order of ['first', 'last']) {
    test('a new event after duplicate publication is withheld · ' + compression + ' · source ' + order, async t => {
      const { store, header, put, event } = await fixture(t, compression);
      const source = header('shared', 'a'), other = header('shared', 'b');
      const path = await put(source);
      const a = dirname(path), b = dirname(store.locate(other).path);
      await fs.mkdir(b, { recursive: true });
      const h = await store.open(source.id, 'read');
      try {
        assert.equal((await h.read()).events.length, 1);
        const dirs = (order === 'first' ? [a, b] : [b, a]).map(dir => dirname(dir));
        t.mock.method(store, 'listProjectDirs', async () => dirs);
        const resolve = store.resolveGenerationInDirectory;
        let published = false;
        t.mock.method(store, 'resolveGenerationInDirectory', async function (dir, signal) {
          if (dir === a && !published) {
            published = true;
            await put(other);
            await fs.appendFile(path, event(source, 1, 'after collision'));
          }
          return resolve.call(this, dir, signal);
        });
        await assert.rejects(h.read(), /duplicate JSONL session id/);
        assert.equal(published, true);
        await assert.rejects(h.read(), /duplicate JSONL session id/);
        await fs.unlink(store.locate(other).path);
        assert.equal((await h.read()).events[1].data.title, 'after collision');
      } finally { await h.close(); }
    });
  }
}

test('create sees a publication in the next project while checking the first', async t => {
  const { store, header, put } = await fixture(t);
  const target = header('shared', 'target'), other = header('shared', 'other');
  const dirs = [target, other].map(meta => dirname(dirname(store.locate(meta).path)));
  for (const dir of dirs) await fs.mkdir(dir, { recursive: true });
  await store.list();
  t.mock.method(store, 'listProjectDirs', async () => dirs);
  const resolve = store.resolveGenerationInDirectory;
  t.mock.method(store, 'resolveGenerationInDirectory', async function (dir, signal) {
    if (dirname(dir) === dirs[0]) await put(other);
    return resolve.call(this, dir, signal);
  });
  await assert.rejects(store.create(target), SessionAlreadyExistsError);
});

test('both legacy probes run in order and each missing pair verifies its Windows parent once', async t => {
  const { store, root } = await fixture(t);
  const project = join(root, 'project');
  await fs.mkdir(project);
  await store.list();
  const { open, stat } = fs;
  const calls = [];
  const denied = Object.assign(new Error('unreadable'), { code: 'EACCES' });
  let fail;
  fs.open = async (path, ...args) => {
    if (dirname(path) === project) {
      calls.push(basename(path));
      if (basename(path) === fail) throw denied;
    }
    return open(path, ...args);
  };
  fs.stat = async (path, ...args) => {
    if (path === project) {
      calls.push('parent');
      if (fail === 'parent') throw denied;
    }
    return stat(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const expect = ['absent.jsonl.zstd', 'absent.jsonl'];
    if (process.platform === 'win32') expect.push('parent');
    assert.equal(await store.stat('absent'), undefined);
    assert.deepEqual(calls, expect);
    for (const [index, step] of expect.entries()) {
      calls.length = 0;
      fail = step;
      await assert.rejects(store.stat('absent'), e => e === denied);
      assert.deepEqual(calls, expect.slice(0, index + 1));
    }
  } finally {
    fs.open = open;
    fs.stat = stat;
    syncBuiltinESMExports();
  }
});

test('a listed project replaced by a file remains an ENOTDIR fault', async t => {
  const { store, root } = await fixture(t);
  await store.list();
  const blocked = join(root, 'blocked');
  await fs.writeFile(blocked, 'file');
  t.mock.method(store, 'listProjectDirs', async () => [blocked]);
  await assert.rejects(store.stat('missing'), { code: 'ENOTDIR' });
});

test('pre-abort and mid-scan abort keep the reason and stop at the first project', async t => {
  const { store, root } = await fixture(t);
  for (let i = 0; i < 12; i++) await fs.mkdir(join(root, String(i)));
  await store.list();
  const controller = new AbortController();
  const reason = new Error('cancel lookup');
  const probe = store.rejectLegacyFlatArtifact;
  let started = 0, active = 0;
  t.mock.method(store, 'rejectLegacyFlatArtifact', async function (...args) {
    started++;
    active++;
    try {
      await setImmediate();
      controller.abort(reason);
      return await probe.apply(this, args);
    } finally { active--; }
  });
  await assert.rejects(store.stat('missing', { signal: AbortSignal.abort(reason) }), e => e === reason);
  assert.equal(started, 0);
  await assert.rejects(store.stat('missing', { signal: controller.signal }), e => e === reason);
  assert.equal(started, 1);
  assert.equal(active, 0);
  assert.equal(store.listLimit.pendingCount, 0);
});

test('cancelling a write releases the claim while all listing slots remain occupied', async t => {
  const { store, header, put } = await fixture(t, 'none', 3);
  for (let i = 0; i < 3; i++) await put(header('busy-' + i, 'one'));
  await put(header('target', 'two'));
  await store.list();
  const busy = Promise.withResolvers(), release = Promise.withResolvers();
  const resolve = store.resolveGenerationInDirectory;
  let blocked = 0, timedOut = false;
  t.mock.method(store, 'resolveGenerationInDirectory', async function (dir, signal) {
    if (basename(dir).startsWith('busy-')) {
      if (++blocked === 3) busy.resolve();
      await release.promise;
    }
    return resolve.call(this, dir, signal);
  });
  const listing = store.list();
  const timeout = setTimeout(() => { timedOut = true; release.resolve(); }, 3000);
  try {
    await Promise.race([busy.promise, listing]);
    assert.equal(blocked, 3);
    const controller = new AbortController(), reason = new Error('stop write open');
    const opening = store.open('target', 'write', { signal: controller.signal });
    await Promise.resolve();
    assert.ok(store.tracker.writers.has('target'));
    controller.abort(reason);
    await assert.rejects(opening, e => e === reason);
    const reservation = await store.reserveDeletion('target');
    await reservation.release();
    assert.equal(timedOut, false);
    assert.equal(store.tracker.writers.size, 0);
  } finally {
    clearTimeout(timeout);
    release.resolve();
    assert.equal((await listing).length, 4);
  }
});

test('a listing drains all workers and reports the earliest directory failure', async t => {
  const { store, root } = await fixture(t, 'none', 2);
  for (let i = 0; i < 9; i++) await fs.mkdir(join(root, String(i)));
  await store.list();
  const projects = await store.listProjectDirs();
  t.mock.method(store, 'listProjectDirs', async () => projects);
  const first = new Error('first');
  let completed = 0;
  t.mock.method(store, 'listSessionDirs', async project => {
    if (project === projects[0]) await setImmediate();
    completed++;
    if (project === projects[0]) throw first;
    if (project === projects[1]) throw new Error('second');
    return [];
  });
  await assert.rejects(store.list(), e => e === first);
  assert.equal(completed, 9);
});
