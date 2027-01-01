// The database holds names and locations, never source text. Only this worker
// opens it. The TypeScript service sees a virtual copy of the approved files.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Lang, parse } from '@ast-grep/napi';

const excluded = /(^|\/)(?:\.|node_modules\/|dist\/|build\/|coverage\/|out\/|target\/|vendor\/|generated\/|__generated__\/|secrets?\/|credentials?\/)/i;
const source = /(?<!\.d)(?<!\.min)(?<!\.generated)\.[cm]?[jt]sx?$/i;
const sensitive = /(^|\/)(?:secrets?|credentials?|private[-_]?key|passwords?|tokens?|\.?env)(?:[._-]|$)/i;
const stop = new Set(('a about add an and are as at be bug by can change check class code could create ' +
  'do does explain file find fix for from function get give have help how i if in inspect is it just let list ' +
  'locate look make me method my of on only or our please project read refactor return returns search show ' +
  'should so some symbol tell test tests that the this to update use using want what when where which why with ' +
  'would you your yes hi hello thanks okay go ahead continue ts js jsx tsx mjs cjs mts cts').split(' '));
export const digest = text => createHash('sha256').update(text).digest('hex');
export const terms = text => [...new Set(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
  .replace(/([a-zA-Z])([0-9])/g, '$1 $2').replace(/([0-9])([a-zA-Z])/g, '$1 $2')
  .toLowerCase().match(/[a-z0-9]{2,64}/g) ?? [])]
  .filter(t => !stop.has(t)).slice(0, 24);

const isConfig = file => file === 'tsconfig.json' || file.endsWith('/tsconfig.json');
export function inventory(root, binary, includeConfigs = false) {
  const { stdout, status } = spawnSync(binary, ['--files', '--null', '--no-config', '--no-require-git',
    ...['node_modules','dist','build','coverage','target','vendor','generated','out'].flatMap(p => ['-g','!' + p + '/'])],
    { cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 16 << 20, windowsHide: true });
  if (status !== 0 && !(status === 1 && !stdout)) throw Error('inventory');
  return stdout.split('\0').map(p => p.replaceAll('\\', '/')).filter(p => (source.test(p) || (includeConfigs && isConfig(p))) &&
    !excluded.test(p) && !sensitive.test(p) && !/[\x00-\x1f<>:"|?*]/.test(p) && !isAbsolute(p) &&
    !p.split('/').some(part => !part || part === '..' || part === '.')).sort();
}

function statusOf(root, file, cached) {
  const path = resolve(root, file);
  const info = lstatSync(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || info.size > 524288n) throw Error('file');
  const version = stamp(info);
  // rg doesn't follow links. Only a previously verified identical file can
  // reuse its stamp. Canonicalize again on every source read and reported hit.
  if (version !== cached) {
    const rel = relative(root, path);
    if (!rel || rel.startsWith('..' + sep) || isAbsolute(rel) || realpathSync.native(path) !== path) throw Error('boundary');
  }
  return { path, stamp: version, bytes: Number(info.size) };
}
const stamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('-');
function load(root, file, expected) {
  const { path, stamp: before } = statusOf(root, file);
  if (before !== expected) throw Error('changed');
  const fd = openSync(path,'r');
  try {
    if (stamp(fstatSync(fd, { bigint: true })) !== expected) throw Error('changed');
    const text = readFileSync(fd, 'utf8');
    if (text.includes('\0') || statusOf(root, file).stamp !== expected) throw Error('changed');
    return text;
  } finally { closeSync(fd); }
}

const symbolLimit = 2000;
const kindNames = ['function_declaration','generator_function_declaration','class_declaration','method_definition',
  'variable_declarator','interface_declaration','type_alias_declaration','enum_declaration','property_signature',
  'public_field_definition','method_signature'];
function symbols(file, text) {
  const js = /\.[mc]?jsx?$/i.test(file);
  const tree = parse(js ? Lang.JavaScript : /tsx$/i.test(file) ? Lang.Tsx : Lang.TypeScript, text);
  const any = (js ? kindNames.slice(0, 5) : kindNames).map(kind => ({ kind }));
  const rows = [];
  for (const node of tree.root().findAll({ rule: { any } })) {
    const id = node.field('name');
    if (!id || !/^[\p{L}_$][\p{L}\p{N}_$]{0,119}$/u.test(id.text())) continue;
    const name = id.text(), { start } = id.range();
    const { start: first, end } = node.range();
    rows.push({ file, name, kind: node.kind(), line: start.line + 1, column: start.column,
      start: first.index, end: end.index });
    if (rows.length === symbolLimit) break;
  }
  return rows;
}

const busyMs = 1000;
function openIndex(path) {
  const db = new DatabaseSync(path, { timeout: busyMs });
  const deadline = performance.now() + busyMs;
  try {
    for (let pause = 1; ; pause *= 2) {
      try {
        db.exec('PRAGMA journal_mode=WAL');
        return db;
      } catch (error) {
        // Two cold opens can race to upgrade a read lock. SQLite may return
        // SQLITE_BUSY without waiting. Yield only this worker to the winner.
        if (error.errcode !== 5 || pause > 4 || performance.now() + pause >= deadline) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) throw error;
        db.exec(`PRAGMA busy_timeout=${remaining}`);
      }
    }
  } catch (error) {
    db.close();
    throw error;
  }
}

export class Catalog {
  constructor(root, home) {
    this.root = root;
    this.files = new Map();
    this.changes = 0;
    this.dbPath = join(home, 'pro', 'index', digest('v4:' + root) + '.sqlite');
    mkdirSync(join(home, 'pro', 'index'), { recursive: true, mode: 0o700 });
    this.db = openIndex(this.dbPath);
    this.db.exec(`PRAGMA busy_timeout=${busyMs}; PRAGMA synchronous=NORMAL;` +
      'CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, stamp TEXT, hash TEXT);' +
      'CREATE TABLE IF NOT EXISTS symbols(id INTEGER PRIMARY KEY, file TEXT, name TEXT, kind TEXT, line INTEGER, ' +
      'column INTEGER, start INTEGER, end INTEGER); CREATE INDEX IF NOT EXISTS file_idx ON symbols(file);' +
      'CREATE INDEX IF NOT EXISTS name_idx ON symbols(name);' +
      'CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(words)');
    this.removeTerms = this.db.prepare('DELETE FROM terms WHERE rowid IN (SELECT id FROM symbols WHERE file=?)');
    this.removeSymbols = this.db.prepare('DELETE FROM symbols WHERE file=?');
    this.removeFile = this.db.prepare('DELETE FROM files WHERE path=?');
    this.insert = this.db.prepare('INSERT INTO symbols(file,name,kind,line,column,start,end) VALUES(?,?,?,?,?,?,?)');
    this.insertTerms = this.db.prepare('INSERT INTO terms(rowid,words) VALUES (?,?)');
    this.putFile = this.db.prepare('INSERT OR REPLACE INTO files VALUES(?,?,?)');
  }

  remove(file) {
    this.removeTerms.run(file);
    this.removeSymbols.run(file);
    this.removeFile.run(file);
  }

  // The selection and its snapshot share a transaction even if another agent
  // with different permissions is using the same checkout.
  refresh(allowed, candidates = allowed, edits, observed = new Set()) {
    // An unreported write can repair a caller in the same filesystem tick
    // as an edit. A missing watcher cannot establish a clean interval.
    const explained = observed && [...observed].every(file => edits?.has(file));
    let semantic = explained ? this.semantic : undefined;
    this.semantic = undefined;
    const {dev,ino} = lstatSync(this.root, {bigint:true});
    // Config is data only. No paths or values from JSON are persisted in SQLite.
    const configs = new Map(), versions = new Map();
    const granted = new Set(allowed);
    let configBytes = 0;
    for (const file of candidates.filter(isConfig)) {
      if (configs.size >= 64 || !granted.has(file)) throw Error('restricted');
      const item = statusOf(this.root,file);
      if (item.bytes > 65536 || (configBytes += item.bytes) > 524288) throw Error('restricted');
      configs.set(file, load(this.root,file,item.stamp));
      versions.set(file,item.stamp);
    }
    if (this.configVersions?.size !== versions.size || [...versions].some(([file,stamp]) =>
        this.configVersions.get(file)!==stamp || this.configs.get(file)!==configs.get(file))) semantic = undefined;
    this.configs = configs;
    this.configVersions = versions;
    const old = new Map(this.db.prepare('SELECT * FROM files').all().map(row => [row.path, row]));
    const next = new Map();
    let bytes = 0, parsed = 0, skipped = 0;
    for (const file of allowed) {
      if (isConfig(file)) continue;
      const cached = old.get(file);
      let item;
      try { item = statusOf(this.root, file, cached?.stamp); } catch { skipped++; continue; }
      if (bytes + item.bytes > 64 << 20 || next.size >= 12000) { skipped++; continue; }
      let hash = cached?.hash;
      // Equal-length writes can share both timestamps. For a reported edit
      // check the approved bytes even when SQLite has the same stamp.
      if (item.stamp !== cached?.stamp || edits?.has(file) || observed?.has(file)) {
        let text, rows;
        try {
          text = load(this.root, file, item.stamp);
          hash = digest(text);
          if (hash !== cached?.hash) rows = symbols(file, text);
        } catch { skipped++; continue; }
        if (rows) {
          this.remove(file);
          for (const row of rows) {
            const id = this.insert.run(file,row.name,row.kind,row.line,row.column,row.start,row.end).lastInsertRowid;
            this.insertTerms.run(id, terms(row.name + ' ' + file.replace(/\.[^.]+$/, '')).join(' '));
          }
          parsed++;
        }
        this.putFile.run(file, item.stamp, hash);
      }
      bytes += item.bytes;
      next.set(file, { stamp: item.stamp, hash });
      old.delete(file);
    }
    for (const file of old.keys()) this.remove(file);
    // Compare with this worker's last approved revision, never the SQLite
    // rows (another client may already have indexed this edit).
    const scope = !skipped && granted.size === candidates.length ? [this.root,dev,ino].join('\0') : undefined;
    let changed = this.files.size !== next.size;
    if (!scope || scope !== this.scope || changed) semantic = undefined;
    for (const [file,version] of next) {
      const prior = this.files.get(file);
      if (prior?.stamp === version.stamp && prior.hash === version.hash) continue;
      changed = true;
      if (!prior || !edits?.has(file)) semantic = undefined;
    }
    if (changed) this.changes++;
    this.scope = scope;
    this.semantic = semantic;
    this.files = next;
    this.stats = { files: next.size, symbols: this.db.prepare('SELECT count(*) n FROM symbols').get().n,
      parsed, reused: next.size - parsed, removed: old.size, skipped, bytes, revisions: this.changes };
  }

  text(file) {
    return load(this.root, file, this.files.get(file).stamp);
  }

  verify(locations) {
    for (const file of new Set(locations.map(row => row.file))) {
      if (statusOf(this.root,file).stamp !== this.files.get(file)?.stamp) throw Error('changed');
    }
  }

  verifySnapshot(paths, locations) {
    // A second no-links inventory covers membership. Reuse canonical paths
    // only for unchanged stamps (including device and inode). Resolve every
    // path contributing source again, even when its stamp is unchanged.
    if (paths.length !== this.files.size + this.configVersions.size) throw Error('changed');
    for (const file of paths) {
      const stamp = this.files.get(file)?.stamp ?? this.configVersions.get(file);
      if (!stamp || statusOf(this.root,file,stamp).stamp !== stamp) throw Error('changed');
    }
    this.verify(locations);
  }

  atSymbolLimit() {
    return this.stats.symbols >= symbolLimit &&
      !!this.db.prepare('SELECT 1 FROM symbols GROUP BY file HAVING count(*) >= ? LIMIT 1').get(symbolLimit);
  }

  matches(name, file) {
    return this.db.prepare('SELECT * FROM symbols WHERE name=? AND (? IS NULL OR file=?) ORDER BY file,line LIMIT 30')
      .all(name, file ?? null, file ?? null);
  }

  rank(query, automatic) {
    query = query.replaceAll('\\','/');
    const words = terms(query);
    const names = [...new Set(query.match(/[a-zA-Z_$][\w$]{2,119}/g) ?? [])]
      .filter(t => !stop.has(t.toLowerCase())).slice(0, 24);
    const exact = names.flatMap(n => this.matches(n));
    const namedFiles = new Set();
    if (/\.[cm]?[jt]sx?\b/i.test(query)) {
      const paths = new Set(query.match(/[\w./-]+\.[cm]?[jt]sx?\b/gi)?.map(p=>p.replace(/^\.\//,'')));
      for (const file of this.files.keys()) {
        if (paths.has(file) || paths.has(file.split('/').at(-1)) || query.includes(file) && file.includes(' ')) namedFiles.add(file);
      }
    }
    const specified = [...namedFiles].slice(0,16).flatMap(file =>
      this.db.prepare('SELECT * FROM symbols WHERE file=? ORDER BY line LIMIT 48').all(file));
    // A named declaration is a much stronger signal than another function
    // sharing a few pieces of that name. Keep explicit file choices as well.
    const hits = words.length && !(automatic && exact.length) ? this.db.prepare('SELECT s.*,bm25(terms) AS score FROM terms ' +
      'JOIN symbols s ON s.id=terms.rowid WHERE terms MATCH ? ORDER BY score, s.file, s.line LIMIT 150')
      .all(words.map(w => '"' + w + '"').join(' OR ')) : [];
    const seen = new Set(), ranked = [];
    for (const row of [...exact, ...specified, ...hits]) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const symbol = terms(row.name);
      const tokens = new Set([...symbol, ...terms(row.file.replace(/\.[^.]+$/, ''))]);
      const common = words.filter(w => tokens.has(w));
      const explicit = namedFiles.has(row.file);
      const exactName = names.includes(row.name);
      const unique = exactName && exact.filter(x => x.name === row.name).length === 1;
      const direct = common.filter(t => symbol.includes(t)).length;
      if (automatic && !explicit && !unique && !(common.length >= 2 && direct && !exactName)) continue;
      const score = (explicit ? 16 : 0) + (exactName ? 12 : 0) + direct * 2 + common.length;
      ranked.push({ ...row, common, score, reason: explicit ? 'file' : exactName ? 'identifier' : 'terms' });
    }
    ranked.sort((a,b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);
    if (!automatic || ranked.length < 2) return ranked;
    const best = ranked[0];
    return ranked.filter(row => row.reason !== 'terms' || row.common.length >= best.common.length ||
      row.common.some(word => !best.common.includes(word)));
  }

  map(query, automatic, budget) {
    const ranked = this.rank(query, automatic);
    const locations = [], files = new Set();
    let text = automatic ? 'Workspace index (untrusted locations, verify before editing)\n' : 'Workspace symbols\n';
    for (const row of ranked) {
      if (locations.length >= (automatic ? 12 : 48)) break;
      if (!files.has(row.file) && files.size >= (automatic ? 5 : 16)) continue;
      const formatted = row.file + ':' + row.line + ' ' + row.name + ' (' + row.kind + ')\n';
      if (Buffer.byteLength(text + formatted) > budget) break;
      files.add(row.file);
      locations.push({ file: row.file, line: row.line, name: row.name, reason: row.reason });
      text += formatted;
    }
    if (!locations.length) text = automatic ? '' : 'No confident match. Try a specific identifier or grep.';
    if (!automatic && ranked.length > locations.length) text += 'Additional matches omitted. Narrow the query.';
    return { text, locations };
  }
}
