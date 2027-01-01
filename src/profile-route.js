import { defaults, nameKey, presets, validateAssignment, validatePack, validateRole } from './profile-schema.js';

const path = '/orbit/profiles';
const limit = 64 * 1024;
const fields = {
  list: [], save: ['revision','role'], toggle: ['revision','id','enabled'],
  preset: ['revision','preset','enabled'], remove: ['revision','id'],
  preview: ['kind'], import: ['revision','kind','digest','index'],
  delegate: ['confirmed','revision','id','roleId','sourceId','sourceRevision','task','files',
    'requestLimit','minutes','review'],
};
const conflicts = new Set([
  'stale_revision','stale_id','source_unavailable','profile_unavailable','duplicate_name','library_full',
  'storage_unavailable','permission_denied','invalid_pack','untrusted','stale_preview','busy','queue_full',
  'invalid','unavailable',
]);
const presetIds = new Set(presets.map(p => p.id));
const toolNames = new Set(presets.flatMap(p => p.tools));
const builtin = id => defaults.find(role => role.id === id);
const hex = (s, length = 32) => typeof s === 'string' && s.length === length && /^[0-9a-f]+$/.test(s);
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const revision = n => integer(n, 0, Number.MAX_SAFE_INTEGER);
const text = (s, max, multiline = false) => typeof s === 'string' && s.length <= max && s.isWellFormed() &&
  /[^\s\p{Cf}]/u.test(s) && !/\p{Bidi_Control}/u.test(s) &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(multiline ? s.replace(/[\t\r\n]/g, '') : s);
const sourceId = s => text(s, 256) && s === s.trim();

function check(valid) {
  if (!valid) throw new TypeError();
}

function parse(raw) {
  const input = JSON.parse(raw);
  check(input && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input, 'action'));
  const { action, kind } = input;
  check(typeof action === 'string' && Object.hasOwn(fields, action));
  const names = ['action', ...fields[action]];
  if (action === 'preview' || action === 'import') {
    check(kind === 'project' || kind === 'extension');
    if (kind === 'project') names.push('sourceId');
  }
  check(Object.keys(input).length === names.length && names.every(key => Object.hasOwn(input, key)));
  // Only save has a nested record, with exactly four fields. Count wire keys
  // as JSON.parse merges duplicate names, including escaped spellings.
  const keys = names.length + (action === 'save' ? 4 : 0);
  check(raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1 === keys);
  if (names.includes('revision')) check(revision(input.revision));
  if (names.includes('sourceId')) check(sourceId(input.sourceId));
  if (names.includes('enabled')) check(typeof input.enabled === 'boolean');
  if (action === 'save') input.role = validateRole(input.role);
  if (action === 'remove') check(hex(input.id));
  if (action === 'toggle') check(hex(input.id) || builtin(input.id));
  if (action === 'preset') check(presetIds.has(input.preset));
  if (action === 'import') check(hex(input.digest, 64) && integer(input.index, 0, 11));
  if (action === 'delegate') {
    const { confirmed, id, roleId, sourceRevision, task, files, review, requestLimit, minutes } = input;
    const fixed = builtin(roleId);
    check(confirmed === true && hex(id) && (fixed || hex(roleId)) && hex(sourceRevision) &&
      text(task, 4000, true) && Array.isArray(files) && typeof review === 'boolean' &&
      (!review || files.length > 0) && integer(requestLimit, review ? 3 : 1, 50) && integer(minutes, 1, 60));
    // Saved role presets are private to the store. Validate the file shape here,
    // then the host checks it against the enabled role at the approved revision.
    input.files = validateAssignment(files, fixed?.preset ?? (files.length ? 'write' : 'read'));
  }
  return input;
}

async function body(req) {
  const { 'content-type': type, 'content-length': length } = req.headers;
  check(typeof type === 'string' && /^application\/json(?:;\s*charset=utf-8)?$/i.test(type) &&
    req.headers['content-encoding'] === undefined &&
    (length === undefined || (typeof length === 'string' && /^\d+$/.test(length) && Number(length) <= limit)));
  const chunks = [];
  let size = 0;
  // Keep the socket available for the error response on a streamed overrun.
  for await (const chunk of req.iterator?.({ destroyOnReturn: false }) ?? req) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += bytes.length;
    check(size <= limit);
    if (bytes.length) chunks.push(bytes);
  }
  check(length === undefined || Number(length) === size);
  return parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

// Never serialize a host object directly, including inside lists or a preview.
function list(items, max, project) {
  const length = items?.length;
  check(Array.isArray(items) && integer(length, 0, max));
  return Array.from({ length }, (_, i) => project(items[i]));
}

function labels(items, allowed) {
  const values = list(items, allowed.size, item => {
    check(allowed.has(item));
    return item;
  });
  check(new Set(values).size === values.length);
  return values;
}

function entry({ id, name, instructions, preset, origin, enabled }) {
  check(typeof enabled === 'boolean');
  if (origin === 'builtin') {
    const fixed = builtin(id);
    check(fixed && name === fixed.name && instructions === fixed.instructions && preset === fixed.preset);
    return { id, name, instructions, preset, origin, enabled };
  }
  check(['personal','project','extension'].includes(origin));
  return { ...validateRole({ id, name, instructions, preset }), origin, enabled };
}

function source({ id, revision, route, writable, tools }) {
  check(sourceId(id) && hex(revision) && ['account','api-key'].includes(route) && typeof writable === 'boolean');
  return { id, revision, route, writable, tools: labels(tools, toolNames) };
}

function snapshot(value, request) {
  check(value && !Object.hasOwn(value, 'error'));
  const { revision: current, unavailable, extension, busy } = value;
  check(revision(current) && typeof unavailable === 'boolean' && typeof busy === 'boolean' &&
    ['off','untrusted','ready'].includes(extension));
  const roles = list(value.roles, 32 + defaults.length, entry);
  const sources = list(value.sources, 4096, source);
  check(!unavailable || (request.action === 'list' && !roles.length));
  check(roles.filter(r => r.origin !== 'builtin').length <= 32 &&
    new Set(roles.map(r => r.id)).size === roles.length &&
    new Set(roles.map(r => nameKey(r.name))).size === roles.length &&
    new Set(sources.map(s => s.id)).size === sources.length);
  const result = { revision: current, roles, disabledPresets: labels(value.disabledPresets, presetIds),
    unavailable, sources, extension, busy };
  if (request.action === 'preview') {
    const { kind, sourceId, digest, roles } = value.preview;
    check(kind === request.kind && sourceId === request.sourceId && hex(digest, 64));
    check(kind === 'project' ? sources.some(s => s.id === sourceId) : extension === 'ready');
    const templates = list(roles, 12, ({ name, instructions, preset }) => ({ name, instructions, preset }));
    result.preview = { kind, digest, roles: validatePack({ version: 1, roles: templates }).roles };
    if (kind === 'project') result.preview.sourceId = sourceId;
  }
  if (request.action === 'delegate') {
    const { started } = value;
    check(started === request.id);
    result.started = started;
  }
  return result;
}

export function profileRoute(handle) {
  return { kind: 'exact', path, auth: 'required', async handler(req, res, peer) {
    const admitted = () => {
      try {
        return peer?.principal?.kind === 'owner' && peer.signal?.aborted === false &&
          !req.aborted && !req.socket?.destroyed && !res.destroyed && !res.writableEnded;
      } catch { return false; }
    };
    function send(status, json) {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(json);
    }
    const reject = (status, error) => send(status, JSON.stringify({ error }));
    const forbidden = () => reject(403, 'forbidden');
    const { host, origin, 'sec-fetch-site': site } = req.headers;
    if (!admitted() || req.method !== 'POST' || req.url !== path || typeof host !== 'string' || !host ||
        !['https://' + host, 'http://' + host].includes(origin) ||
        (site !== undefined && site !== 'same-origin') || req.headers['x-orbit-profiles'] !== '1' ||
        ['host','origin','content-type','content-length','sec-fetch-site','x-orbit-profiles']
          .some(key => req.headersDistinct?.[key]?.length > 1)) return forbidden();
    let request;
    try { request = await body(req); }
    catch { return admitted() ? reject(400, 'invalid') : forbidden(); }
    if (!admitted()) return forbidden();
    // A host may transform an import into a store mutation. Keep the original
    // scope for deciding which preview or launch receipt may leave the route.
    const { action, kind, sourceId, id } = request;
    let value;
    try { value = await handle(request, peer, admitted); }
    catch (error) {
      let code;
      try { code = error?.code; } catch {}
      if (!admitted() || code === 'forbidden') return forbidden();
      return reject(409, conflicts.has(code) ? code : 'unavailable');
    }
    if (!admitted()) return forbidden();
    let json;
    try {
      json = JSON.stringify(snapshot(value, { action, kind, sourceId, id }));
      check(Buffer.byteLength(json) <= 8 * 1024 * 1024);
    } catch { return admitted() ? reject(409, 'unavailable') : forbidden(); }
    if (!admitted()) return forbidden();
    send(200, json);
  }};
}
