import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compatibleProfile, defaults, nameKey, parsePack, presets, validateAssignment, validatePack, validateRole,
} from '../src/profile-schema.js';

const template = { name: 'Trace totals', instructions: 'Find the sum.\nCite its callers.', preset: 'research' };
const role = { id: '0123456789abcdef'.repeat(2), ...template };
const pack = { version: 1, roles: [template] };

function reject(run, code = 'invalid') {
  assert.throws(run, error => {
    assert.ok(error instanceof Error);
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /private-marker/);
    assert.equal(error.cause, undefined);
    return true;
  });
}

test('fixed presets and built-in definitions are immutable at every level', () => {
  assert.ok(Object.isFrozen(presets) && Object.isFrozen(defaults));
  assert.deepEqual(presets.map(({ id, tools, writable }) => [id, tools, writable]), [
    ['read', ['read'], false],
    ['research', ['read', 'grep', 'glob'], false],
    ['edit', ['read', 'grep', 'glob', 'edit'], true],
    ['write', ['read', 'grep', 'glob', 'edit', 'write'], true],
  ]);
  for (const preset of presets) {
    assert.ok(Object.isFrozen(preset) && Object.isFrozen(preset.tools));
    assert.ok(preset.label.trim() && preset.description.trim());
    assert.equal(validateRole({ ...role, preset: preset.id }).preset, preset.id);
  }
  assert.deepEqual(defaults.map(({ id, name, preset }) => [id, name, preset]), [
    ['builtin-reader', 'Code reviewer', 'read'],
    ['builtin-researcher', 'Researcher', 'research'],
    ['builtin-implementer', 'UI implementer', 'edit'],
  ]);
  for (const builtin of defaults) {
    assert.ok(Object.isFrozen(builtin));
    reject(() => validateRole(builtin));
    const copy = { ...builtin, id: role.id };
    assert.deepEqual(validateRole(copy), copy);
  }
});

test('bindings are limited to matching team roles, excluding testers and repairs', () => {
  const roles = ['researcher', 'reviewer', 'implementer', 'integrator', 'tester', 'repair',
    'constructor', 'Reviewer', ['reviewer'], null, undefined];
  for (const [preset, allowed] of [
    ['read', ['researcher', 'reviewer']], ['research', ['researcher', 'reviewer']],
    ['edit', ['implementer', 'integrator']], ['write', ['implementer', 'integrator']],
    ['unknown', []], ['constructor', []], [['read'], []], [null, []],
  ]) {
    assert.deepEqual(roles.filter(item => compatibleProfile(preset, item)), allowed);
  }
});

test('canonical roles and templates are detached, trimmed and stable across validation', () => {
  const input = { ...template, name: '  Trace totals ', instructions: ' ' + template.instructions + '\t' };
  const saved = { id: role.id, ...input };
  const result = validateRole(saved);
  assert.deepEqual(result, role);
  assert.deepEqual(validateRole(result), role);
  const source = { version: 1, roles: [input] };
  const copy = validatePack(source);
  assert.deepEqual(copy, pack);
  assert.deepEqual(validatePack(copy), pack);
  assert.deepEqual(parsePack(JSON.stringify(source)), pack);
  assert.equal(input.name, '  Trace totals ');
  assert.equal(saved.instructions, ' ' + template.instructions + '\t');
  input.preset = 'write';
  saved.id = '0'.repeat(32);
  source.roles.pop();
  assert.deepEqual(copy, pack);
  assert.deepEqual(result, role);
  for (const values of [
    { name: 'A', instructions: 'B' },
    { name: 'n'.repeat(60), instructions: 'i'.repeat(2000) },
    { name: 'Résumé', instructions: 'Read the file.\r\n\tList any gaps.' },
  ]) assert.deepEqual(validateRole({ ...role, ...values }), { ...role, ...values });
});

test('IDs, presets and bounded visible text require exact values without coercion', () => {
  for (const id of ['', 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32), 'g'.repeat(32), [role.id], null])
    reject(() => validateRole({ ...role, id }));
  const invalidText = ['', '  ', '\u200b', '\u3164', '\u2800', '\u0301\ufe0f', '\ud800', 'a\udfff',
    'a\u2028b', 'a\u2029b', 'a\u0085b', 'a\u202eb', 'a\u2066b', 'a\u0000b', 'a\u007fb', null, 1, []];
  for (const [key, values] of [
    ['name', [...invalidText, 'a\nb', '\rx', 'a\tb', 'n'.repeat(61)]],
    ['instructions', [...invalidText, '\n\t', 'i'.repeat(2001)]],
    ['preset', ['read ', 'EDIT', 'shell', 'constructor', '__proto__', ['write'], {}, false]],
  ]) {
    for (const value of values) {
      reject(() => validateRole({ ...role, [key]: value }));
      reject(() => validatePack({ version: 1, roles: [{ ...template, [key]: value }] }), 'invalid_pack');
    }
  }
});

test('pack names remain distinct after Unicode, case, whitespace and invisible character folding', () => {
  for (const [a, b] of [['Trace', ' ＴＲＡＣＥ '], ['Résumé', 'Re\u0301sume\u0301'],
    ['Code reviewer', 'CODE\u00a0   REVIEWER'], ['Fast', 'Fa\u200bst'], ['Straße', 'STRAẞE'],
    ['straße', 'STRASSE'], ['Test', 'Test\ufe0f']]) {
    assert.equal(nameKey(a), nameKey(b));
    const roles = [a, b].map(name => ({ ...template, name }));
    reject(() => validatePack({ version: 1, roles }), 'invalid_pack');
  }
  assert.notEqual(nameKey('Résumé'), nameKey('Resume'));
  reject(() => nameKey(null));
});

test('packs allow 1 to 12 templates and cannot set identity, permissions or execution options', () => {
  const roles = Array.from({ length: 12 }, (_, i) => ({ ...template, name: 'Option ' + i }));
  assert.deepEqual(validatePack({ version: 1, roles }), { version: 1, roles });
  for (const input of [null, [], {}, Object.create(pack), { ...pack, version: '1' }, { ...pack, version: 2 },
    { ...pack, extra: true }, { version: 1, roles: [] }, { version: 1, roles: [...roles, template] },
    { version: 1, roles: [role] }, { version: 1, roles: [null] }, { version: 1, roles: new Array(1) }])
    reject(() => validatePack(input), 'invalid_pack');
  for (const key of ['enabled', 'origin', 'tools', 'writable', 'model', 'route', 'files', 'extends',
    'command', 'script', 'path', 'constructor', 'prototype', '__proto__', 'Name', 'name ']) {
    reject(() => validateRole({ ...role, [key]: 'private-marker' }));
    reject(() => validatePack({ version: 1, roles: [{ ...template, [key]: 'private-marker' }] }), 'invalid_pack');
  }
});

test('only own enumerable data and dense arrays are read, including on direct calls', () => {
  let reads = 0;
  const accessor = { enumerable: true, get() { reads++; throw Error('private-marker'); } };
  const inherited = Object.create({ preset: 'read' });
  Object.assign(inherited, role);
  delete inherited.preset;
  for (const item of [inherited, Object.create(role), Object.defineProperty({ ...role }, 'name', accessor),
    Object.defineProperty({ ...role }, 'hidden', { value: true }), { ...role, [Symbol()]: 'extra' },
    new Proxy(role, { ownKeys() { throw Error('private-marker'); } })]) reject(() => validateRole(item));
  for (const make of [
    item => Object.defineProperty([item], 0, accessor),
    item => Object.assign([item], { '01': item }),
    item => Object.assign([item], { [Symbol.iterator]: null }),
    item => Object.setPrototypeOf([item], null),
    () => new Array(1),
  ]) {
    reject(() => validatePack({ version: 1, roles: make(template) }), 'invalid_pack');
    reject(() => validateAssignment(make('file.js'), 'write'));
  }
  reject(() => validatePack(Object.defineProperty({ ...pack }, 'roles', accessor)), 'invalid_pack');
  assert.equal(reads, 0);
});

test('raw JSON rejects duplicate keys even when escaped and preserves literal text and escapes', () => {
  const input = { ...pack, roles: [{ ...template, instructions: 'Look for "x": "y" and \\ in the file.' }] };
  const raw = JSON.stringify(input, null, 2);
  assert.deepEqual(parsePack(raw), input);
  assert.deepEqual(parsePack(raw.replace('"name"', '"n\\u0061me"')), input);
  for (const text of [null, pack, '', '\ufeff' + raw, raw + 'private-marker', raw + raw, '/*note*/' + raw,
    raw.replace('"version"', '"version": 2, "version"'),
    raw.replace('"roles"', '"r\\u006fles": [], "roles"'),
    raw.replace('"preset"', '"pre\\u0073et": "write", "preset"'),
    raw.replace('"name"', '"name": "private-marker", "name"'),
    raw.replace('"instructions"', '"instructions": {"extra": 1}, "instructions"'),
    raw.replace('"name"', '"n\\u200bame"'), raw.replace('"name"', '"name": "x", "__proto__"')])
    reject(() => parsePack(text), 'invalid_pack');
});

test('the raw 64 KiB limit counts UTF-8 bytes, including surrounding whitespace', () => {
  const input = { ...pack, roles: [{ ...template, name: 'Résumé ✨' }] };
  const raw = JSON.stringify(input);
  const exact = raw + ' '.repeat(64 * 1024 - Buffer.byteLength(raw));
  assert.deepEqual(parsePack(exact), input);
  assert.ok(exact.length + 1 < 64 * 1024);
  reject(() => parsePack(exact + '\n'), 'invalid_pack');
  reject(() => parsePack(' '.repeat(64 * 1024) + raw), 'invalid_pack');
});

test('readers have no file grants and writers receive a detached list of 1 to 16 exact paths', () => {
  for (const preset of ['read', 'research']) {
    assert.deepEqual(validateAssignment([], preset), []);
    reject(() => validateAssignment(['src/a.js'], preset));
    reject(() => validateAssignment(undefined, preset));
  }
  for (const preset of ['edit', 'write']) {
    const files = ['.gitignore', '.github/workflows/ci.yml', 'docs/résumé.md', 'src/fee totals.js',
      ...Array.from({ length: 12 }, (_, i) => 'src/file' + i)];
    const result = validateAssignment(files, preset);
    assert.deepEqual(result, files);
    assert.notEqual(result, files);
    assert.deepEqual(validateAssignment(['one'], preset), ['one']);
    for (const bad of [[], [...files, 'another'], 'src/file', null]) reject(() => validateAssignment(bad, preset));
  }
  for (const preset of ['unknown', 'constructor', ['read'], null]) reject(() => validateAssignment([], preset));
});

test('team exclusions and naming conflicts apply to every path component in either order', () => {
  for (const file of [null, {}, '', '/outside', '../outside', 'src/./file', 'src\\file', 'a//b', 'C:/src',
    'a:b', 'src/*', 'src/FOOBA~1', 'CON.txt', 'name.', ' src/file', 'file ', 'a\u200db', 're\u0301sume\u0301',
    '.git/config', '.orbit/roles.json', 'node_modules/x', 'private-marker/.env', 'src/credentials.json',
    'a'.repeat(256), 'a'.repeat(255) + '/b/' + 'c'.repeat(255)]) {
    reject(() => validateAssignment([file], 'edit'));
  }
  for (const files of [['a', 'a'], ['a', 'A'], ['a', 'a/b'], ['src/X/a', 'src/x/b'], ['É/x', 'é/y'],
    ['src/straße', 'src/STRAẞE'], ['fıle', 'FILE']]) {
    reject(() => validateAssignment(files, 'write'));
    reject(() => validateAssignment(files.toReversed(), 'edit'));
  }
});
