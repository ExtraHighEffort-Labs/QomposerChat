import assert from 'node:assert/strict';
import test from 'node:test';
import { minimumRequests, validateComparison } from '../src/compare-plan.js';

function plan(modes = ['flash', 'architect'], review = true) {
  return {
    id: '0123456789abcdef'.repeat(2), sourceId: 'source', title: 'Compare totals',
    brief: 'Add the totals.\nKeep amounts in cents.', files: ['src/fee.js', 'src/total.js'],
    check: 'node-test', review, requestLimit: 40, minutes: 20, concurrency: 2,
    variants: modes.map((mode, i) => ({
      id: 'abcd'[i], name: 'Option ' + (i + 1), focus: 'Keep the change small.', mode,
    })),
  };
}

function reject(input, code, host) {
  assert.throws(() => validateComparison(input, host), error => {
    assert.ok(error instanceof Error);
    assert.equal(error.code, code);
    assert.ok(error.message.length > 5);
    assert.doesNotMatch(error.message, /private-marker/);
    return true;
  });
}

test('the canonical comparison is detached, trimmed and stable on a second validation', () => {
  const input = plan();
  input.title = '  Compare totals ';
  input.brief = ' Add the totals.\nKeep amounts in cents.  ';
  input.variants[0].name = ' Option 1 ';
  input.variants[1].focus = ' Keep the change small. ';
  const original = structuredClone(input);
  const result = validateComparison(input);
  assert.deepEqual(result, plan());
  assert.deepEqual(validateComparison(result), result);
  assert.deepEqual(input, original);
  input.files[0] = 'other.js';
  input.variants[0].mode = 'architect';
  input.variants.pop();
  assert.deepEqual(result, plan());
});

test('each role reserves two requests and a reviewed comparison reserves one judge', () => {
  for (const [modes, review, expected] of [
    [['flash', 'flash'], false, 8],
    [['flash', 'architect'], false, 10],
    [['flash', 'flash'], true, 13],
    [['architect', 'flash'], true, 15],
    [['architect', 'flash', 'architect'], false, 16],
    [['flash', 'flash', 'architect'], true, 21],
    [Array(4).fill('architect'), true, 33],
  ]) {
    const input = plan(modes, review);
    assert.equal(minimumRequests({ review, variants: modes.map(mode => ({ mode })) }), expected);
    input.requestLimit = expected;
    assert.deepEqual(validateComparison(input), input);
    reject({ ...input, requestLimit: expected - 1 }, 'invalid_request_limit');
  }
});

test('all four shared check presets and the maximum plan sizes are supported', () => {
  const input = plan(Array(4).fill('flash'));
  Object.assign(input, {
    title: 'x'.repeat(100), brief: 'a'.repeat(2000), sourceId: 's'.repeat(256),
    files: Array.from({ length: 16 }, (_, i) => 'src/fee ' + i + '.js'),
    requestLimit: 100, minutes: 60, concurrency: 4,
  });
  Object.assign(input.variants[0], { name: 'n'.repeat(40), focus: 'f'.repeat(300) });
  for (const check of ['package-json', 'node-test', 'npm-test', 'pytest']) {
    input.check = check;
    assert.deepEqual(validateComparison(input), input);
  }
  reject(input, 'invalid_concurrency', 3);
  reject({ ...plan(), concurrency: 3 }, 'invalid_concurrency', 4);
  for (const host of [0, -1, 1, 2.5, '4', NaN, Infinity, null]) reject(plan(), 'invalid_concurrency', host);
  const small = { ...plan(), concurrency: 1, minutes: 1, title: 'x', brief: 'y', files: ['z'] };
  assert.deepEqual(validateComparison(small, 1), small);
});

test('IDs, free text, check, review and limits reject invalid values without coercion', () => {
  for (const [field, code, values] of [
    ['id', 'invalid_id', ['a'.repeat(31), 'F'.repeat(32), 'g'.repeat(32), 'a'.repeat(33), [plan().id]]],
    ['sourceId', 'invalid_source', ['', ' source', 'x ', 'bad\nid', '\u200b', 's'.repeat(257), null]],
    ['title', 'invalid_title', ['', '  ', 'one\ntwo', '\u202eprivate-marker', 'x'.repeat(101), false]],
    ['brief', 'invalid_brief', ['\r\n\t', 'a\u0000b', '\ud800', 'b'.repeat(2001), {}]],
    ['check', 'invalid_check', ['npm test private-marker', 'constructor', null, ['pytest']]],
    ['review', 'invalid_review', [1, 'false', null, undefined]],
    ['requestLimit', 'invalid_request_limit', [0, 101, 15.1, NaN, '40', true]],
    ['minutes', 'invalid_minutes', [0, 61, 1.5, '1', null]],
    ['concurrency', 'invalid_concurrency', [0, 3, 1.5, '1', Infinity, false]],
  ]) {
    for (const value of values) reject({ ...plan(), [field]: value }, code);
  }
});

test('alternatives need consecutive IDs, supported modes, visible names and bounded focus', () => {
  reject(plan([]), 'invalid_variants');
  reject(plan(['flash']), 'invalid_variants');
  reject(plan(Array(5).fill('flash')), 'invalid_plan');
  for (const [field, code, values] of [
    ['id', 'invalid_variant_id', ['a', 'c', 'B', 'b ', ['b'], null]],
    ['mode', 'invalid_mode', ['Flash', 'reviewer', 'private-marker', ['flash'], null]],
    ['name', 'invalid_name', ['', '\u200b', 'a\tb', 'x'.repeat(41), '\udfff', false]],
    ['focus', 'invalid_focus', [' ', 'a\nb', '\u2028', 'x'.repeat(301), 'bad\u2066', 2]],
  ]) {
    for (const value of values) {
      const input = plan();
      input.variants[1][field] = value;
      reject(input, code);
    }
  }
  const reversed = plan();
  reversed.variants.reverse();
  reject(reversed, 'invalid_variant_id');
  for (const [a, b] of [['A', 'A'], ['Fast', ' fast '], ['Fast path', 'FAST  PATH'],
    ['Simple', 'Sim\u200bple'], ['É', 'E\u0301'], ['Straße', 'STRASSE'], ['A', 'Ａ']]) {
    const input = plan();
    input.variants[0].name = a;
    input.variants[1].name = b;
    reject(input, 'duplicate_name');
  }
});

test('the shared allowlist follows team exclusions and detects aliases at any depth', () => {
  const valid = { ...plan(), files: ['.gitignore', '.github/workflows/ci.yml', 'docs/résumé.md', 'src/a', 'src/ab'] };
  assert.deepEqual(validateComparison(valid), valid);
  reject({ ...plan(), files: [] }, 'invalid_files');
  reject({ ...plan(), files: Array.from({ length: 17 }, (_, i) => 'f' + i) }, 'invalid_plan');
  for (const file of [null, {}, '', '../x', '/outside', 'C:/work', 'src\\a', 'src//a', 'a:a', 'a/CON.txt',
    'file.', ' src/a', 'src/*', 'a/FOOBA~1', '.git/config', 'node_modules/a', 'private-marker/.env',
    'src/credentials.json', 'a\u200bb', 're\u0301sume\u0301.md']) {
    reject({ ...plan(), files: [file] }, 'invalid_files');
  }
  reject({ ...plan(), files: ['a', 'b', 'a'] }, 'duplicate_file');
  for (const files of [['x', 'x/y'], ['x/y', 'x'], ['X', 'x/y'], ['src/a', 'src/A'],
    ['src/Foo/a', 'src/foo/b'], ['é/x', 'É/y'], ['straße', 'STRAẞE'], ['fıle', 'FILE']]) {
    reject({ ...plan(), files }, 'ambiguous_path');
  }
});

test('only exact own data fields and dense lists are allowed, without inline approval or overrides', () => {
  for (const input of [null, [], Object.create(plan()), new Proxy(plan(), {
    ownKeys() { throw Error('private-marker'); },
  })]) reject(input, 'invalid_plan');
  let reads = 0;
  const accessor = { enumerable: true, get() { reads++; throw Error('private-marker'); } };
  for (const mutate of [
    p => { p.confirmed = true; },
    p => { delete p.review; p.approved = true; },
    p => { p.variants[0].check = 'pytest'; },
    p => { p.variants[1].files = ['other.js']; },
    p => { delete p.variants[0].mode; Object.setPrototypeOf(p.variants[0], { mode: 'flash' }); },
    p => { p.variants[1] = null; },
    p => { p.files = 'src/x'; },
    p => { delete p.files[1]; },
    p => { delete p.variants[0]; },
    p => { p.variants[Symbol.iterator] = null; },
    p => { p.files['01'] = 'other'; },
    p => { Object.defineProperty(p, 'hidden', { value: true }); },
    p => { Object.defineProperty(p, 'brief', accessor); },
    p => { Object.defineProperty(p.variants[0], 'mode', accessor); },
    p => { Object.defineProperty(p.files, 0, accessor); },
  ]) {
    const input = plan();
    mutate(input);
    reject(input, 'invalid_plan');
  }
  assert.equal(reads, 0);
});
