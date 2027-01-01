// Shared by the owner's preview and host validation. Profiles select a fixed
// preset. They cannot supply tools, commands, model settings or file grants.
import { isTeamFile } from './team-plan.js';

function preset(id, label, description, tools) {
  return Object.freeze({ id, label, description, tools: Object.freeze(tools), writable: tools.includes('edit') });
}

export const presets = Object.freeze([
  preset('read', 'Read files', 'Read files at known paths. No search or changes.', ['read']),
  preset('research', 'Search and read', 'Find files, search their contents and read them. No changes.',
    ['read', 'grep', 'glob']),
  preset('edit', 'Edit existing files', 'Search and read, then edit only the listed existing files.',
    ['read', 'grep', 'glob', 'edit']),
  preset('write', 'Edit and create files', 'Search and read, then edit or create only the listed files.',
    ['read', 'grep', 'glob', 'edit', 'write']),
]);

export const defaults = Object.freeze([
  Object.freeze({
    id: 'builtin-reader', name: 'Code reviewer', preset: 'read',
    instructions: 'Read the files named in the task. Report concrete bugs, regressions and missing tests ' +
      'with file and line references. Say what you could not check.',
  }),
  Object.freeze({
    id: 'builtin-researcher', name: 'Researcher', preset: 'research',
    instructions: 'Find the relevant code and trace how it works. Cite the files that support your answer ' +
      'and flag any remaining questions.',
  }),
  Object.freeze({
    id: 'builtin-implementer', name: 'UI implementer', preset: 'edit',
    instructions: 'Follow the existing UI patterns. Make the requested change in the assigned files, ' +
      'preserving keyboard access and narrow layouts. Summarize the changes and any checks still needed.',
  }),
]);

const templateKeys = ['name', 'instructions', 'preset'];
const roleKeys = ['id', ...templateKeys];
const packKeys = ['version', 'roles'];
const packLimit = 64 * 1024;
const fold = value => value.toLowerCase().toUpperCase().normalize();

function invalid(code = 'invalid') {
  throw Object.assign(new Error(code), { code });
}

// Match the names an owner can distinguish, including compatibility forms,
// expanded case mappings (e.g. sharp S), repeated spaces and invisible marks.
export function nameKey(name) {
  if (typeof name !== 'string') invalid();
  return fold(name.normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, '')
    .trim().replace(/\s+/gu, ' '));
}

// Read only own, enumerable data properties. Copy before validation so a
// getter, inherited field or extra key cannot change the previewed request.
function field(input, key) {
  const entry = Object.getOwnPropertyDescriptor(input, key);
  if (!entry?.enumerable || !Object.hasOwn(entry, 'value')) invalid();
  return entry.value;
}

function record(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== keys.length) invalid();
  return Object.fromEntries(keys.map(key => [key, field(input, key)]));
}

function list(input, max) {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) invalid();
  const length = Object.getOwnPropertyDescriptor(input, 'length').value;
  if (!Number.isInteger(length) || length < 0 || length > max || Reflect.ownKeys(input).length !== length + 1)
    invalid();
  return Array.from({ length }, (_, i) => field(input, i));
}

function text(value, max, multiline = false) {
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed() ||
      !/[^\s\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(value) ||
      /\p{Bidi_Control}/u.test(value) ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(multiline ? value.replace(/[\r\n\t]/g, '') : value)) invalid();
  return value.trim();
}

function definition(input, saved) {
  const role = record(input, saved ? roleKeys : templateKeys);
  if (saved && (typeof role.id !== 'string' || !/^[a-f0-9]{32}$/.test(role.id))) invalid();
  if (!presets.some(item => item.id === role.preset)) invalid();
  role.name = text(role.name, 60);
  role.instructions = text(role.instructions, 2000, true);
  return role;
}

export function validateRole(input) {
  try { return definition(input, true); }
  catch { invalid(); }
}

export function validatePack(input) {
  try {
    const pack = record(input, packKeys);
    if (pack.version !== 1) invalid();
    const roles = list(pack.roles, 12).map(item => definition(item, false));
    if (!roles.length || new Set(roles.map(role => nameKey(role.name))).size !== roles.length) invalid();
    return { version: 1, roles };
  } catch { invalid('invalid_pack'); }
}

export function parsePack(raw) {
  try {
    if (typeof raw !== 'string' || raw.length > packLimit || new TextEncoder().encode(raw).length > packLimit)
      invalid();
    const pack = validatePack(JSON.parse(raw));
    // On valid JSON every colon outside a string introduces a field. The
    // exact schema fixes their count, even if JSON.parse merged escaped keys.
    const fields = raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
    if (fields !== packKeys.length + templateKeys.length * pack.roles.length) invalid();
    return pack;
  } catch { invalid('invalid_pack'); }
}

export function compatibleProfile(preset, role) {
  if (preset === 'read' || preset === 'research') return role === 'researcher' || role === 'reviewer';
  if (preset === 'edit' || preset === 'write') return role === 'implementer' || role === 'integrator';
  return false;
}

export function validateAssignment(files, preset) {
  try {
    const selected = presets.find(item => item.id === preset);
    if (!selected) invalid();
    const paths = list(files, selected.writable ? 16 : 0);
    if (selected.writable && !paths.length) invalid();

    // Match team ownership at every path component. The host separately
    // checks the worktree, including file existence, types and links.
    const root = new Map();
    for (const path of paths) {
      if (!isTeamFile(path)) invalid();
      let directory = root;
      const parts = path.split('/');
      for (const [i, part] of parts.entries()) {
        const key = fold(part), leaf = i === parts.length - 1;
        const prior = directory.get(key);
        if (prior && (prior.part !== part || prior.leaf || leaf)) invalid();
        if (!prior) directory.set(key, { part, leaf, children: new Map() });
        directory = directory.get(key).children;
      }
    }
    return paths;
  } catch { invalid(); }
}
