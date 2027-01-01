import test from 'node:test';
import assert from 'node:assert/strict';
import { verificationOutcome, verificationPlan } from '../src/verify-rules.js';

const root = 'C:\\work\\demo';
const rule = { include: ['src/**/*.ts', 'test/**/*.js'], command: 'npm.cmd test' };
const selected = [{ command: rule.command, timeoutMs: 15000 }];
const plan = (rules, files = ['src/a.ts'], scope = root) =>
  verificationPlan(JSON.stringify({ root: scope, rules }), root, files);

test('matches ** at any depth, * within components, and anchors both ends', () => {
  for (const name of ['src/a.ts', 'src/lib/nested/a.ts', 'test/a.js', 'test/deep/a.js'])
    assert.deepEqual(plan([rule], [name]), selected, name);
  for (const name of ['a.ts', 'src/a.tsx', 'other/src/a.ts', 'src/test.js', 'Src/a.ts'])
    assert.deepEqual(plan([rule], [name]), [], name);
  const check = (pattern, name) => plan([{ ...rule, include: [pattern] }], [name]);
  assert.deepEqual(check('*.ts', 'lib/a.ts'), []);
  assert.deepEqual(check('**/a*bc*d.ts', 'abcd.ts'), selected);
  assert.deepEqual(check('**/a*bc*d.ts', 'a/b/abcXXbcd.ts'), selected);
  assert.deepEqual(check('**/a*bc*d.ts', 'abc/XXd.ts'), []);
  assert.deepEqual(check('src/**/test/**/a.js', 'src/test/a.js'), selected);
  assert.deepEqual(check('src/**', 'src/deep/file.txt'), selected);
  assert.deepEqual(check('src/(a)+.$', 'src/(a)+.$'), selected);
  assert.deepEqual(check('src/(a)+.$', 'src/aaa.x'), []);
  assert.deepEqual(check('*a'.repeat(120) + 'b', 'a'.repeat(1000)), []);
});

test('pins the absolute root without resolving dot segments or folding case', () => {
  for (const scope of ['C:/work/demo/', root]) assert.deepEqual(plan([rule], undefined, scope), selected);
  for (const scope of ['.', '', 'C:work/demo', 'C:/WORK/demo', 'C:/work/demo2', 'C:/other/../work/demo'])
    assert.deepEqual(plan([rule], undefined, scope), []);
  for (const scope of ['.', 'repo', 'C:demo', '/tmp/../demo', 'C:\\a\0b', null])
    assert.deepEqual(verificationPlan(JSON.stringify({ root: scope, rules: [rule] }), scope, ['src/a.ts']), []);
  assert.deepEqual(verificationPlan(JSON.stringify({ root: '/work/demo', rules: [rule] }),
    '/work/demo', ['src/a.ts']), selected);
});

test('keeps only fixed commands in rule order across multiple files and duplicate matches', () => {
  const extra = { command: 'npm.cmd run test:more -- "x y"', timeoutMs: 5000, include: ['**'] };
  assert.deepEqual(plan([rule, extra, rule, { ...rule, timeoutMs: 15000 }],
    ['test/abc.js', 'src/a";echo $PWD.ts', 'src/b.ts']),
  [...selected, { command: extra.command, timeoutMs: 5000 }]);
  assert.deepEqual(plan([rule, { ...rule, timeoutMs: 1000 }]), []);
  const four = [1, 2, 3, 4].map(n => ({ ...rule, command: 'test-' + n }));
  assert.equal(plan([...four.slice(0, 3), { ...rule, include: ['never'] }]).length, 3);
  assert.deepEqual(plan(four), []);
});

test('malformed or ambiguous configuration disables the whole plan', () => {
  for (const raw of [undefined, 4, '', '{', 'null', '{}', '[]', 'a'.repeat(16385),
    JSON.stringify({ root, rules: [rule], extra: true }),
    JSON.stringify({ root, rules: [rule] }).replace('"command":', '"comm\\u0061nd":"other","command":')])
    assert.deepEqual(verificationPlan(raw, root, ['src/a.ts']), []);
  for (const invalid of [null, {}, { ...rule, extra: true },
    ...['', '  ', 5, 'a\nb', 'a\0b', 'a\u2028b', 'x'.repeat(2049)].map(command => ({ ...rule, command })),
    ...[null, '100', 0, -1, 2.5, 120001].map(timeoutMs => ({ ...rule, timeoutMs })),
    ...[[], 42, [null], [''], ['/a'], ['a/../b'], ['a\\b'], ['a//b'], ['a\nb'], ['foo**'],
      ['a?'], ['[ab]'], ['{a,b}'], ['a'.repeat(257)], Array(17).fill('*')].map(include => ({ ...rule, include }))])
    assert.deepEqual(plan([rule, invalid]), []);
  assert.deepEqual(plan(Array(33).fill(rule)), []);
});

test('rejects malformed mutation paths and excessive work even after a valid match', () => {
  for (const file of ['', null, '/a', 'D:/a', 'C:a', '..', './a', 'a/../b', 'a//b', 'a\\b', 'a\rb',
    'a'.repeat(1025)]) assert.deepEqual(plan([rule], ['src/a.ts', file]), []);
  for (const files of [[], null, 'src/a.ts', Array(65).fill('src/a.ts')]) assert.deepEqual(plan([rule], files), []);
  const huge = { ...rule, include: ['**', 'a'.repeat(255)] };
  assert.deepEqual(plan([huge], Array(64).fill('x'.repeat(1000))), []);
});

const outcome = (text, options) => verificationOutcome({ text, exitCode: 0, ...options });
const tap = '# tests 3\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0';
const good = { status: 'passed', passed: 3, failed: 0 };

test('accepts complete Node, Jest, Vitest and framed pytest summaries on a clean exit', () => {
  for (const text of [tap, tap.replaceAll('#', 'ℹ').replaceAll('\n', '\r\n'),
    'ok 1 - handles permission denied\nok 2 - records skipped output\n' + tap,
    '[stderr]\nTest Suites: 1 passed, 1 total\nTests: 3 passed, 3 total',
    '  Tests  \x1b[32m3 passed\x1b[0m (3)', '===== 3 passed in 0.42s ====='])
    assert.deepEqual(outcome(text), good, text);
});

test('explicit failures override exit zero and only test totals supply counts', () => {
  const expected = { status: 'failed', passed: 2, failed: 1 };
  for (const text of ['# tests 3\n# pass 2\n# fail 1', 'Tests: 1 failed, 2 passed, 3 total',
    ' Tests  1 failed | 2 passed (3)', '=== 1 failed, 2 passed in 0.9s ===']) {
    assert.deepEqual(outcome(text), expected);
    assert.deepEqual(outcome(text, { exitCode: 1 }), expected);
  }
  for (const line of ['# fail 1', 'FAIL src/a.test.js', 'Test Suites: 1 failed, 1 total',
    'not ok 1 - broken', 'AssertionError: broken', '[exit code: 3]', '[killed by signal: TERM]',
    'Agent job peak 520 MiB, limit 5120 MiB, exit 1'])
    assert.deepEqual(outcome(tap + '\r' + line), { status: 'failed' }, line);
  assert.deepEqual(outcome('ok', { exitCode: 2 }), { status: 'failed' });
  assert.deepEqual(outcome(tap, { exitCode: 1 }), { status: 'failed' });
});

test('blocks sandbox and PowerShell constrained-language errors and honors timeouts', () => {
  for (const line of ['[sandbox: file access denied under read-only mode]', 'The command did not run',
    '[stderr]\nInvalidOperation: Property setting is supported only on core types in this language mode.',
    'FullyQualifiedErrorId : MethodInvocationNotSupportedInConstrainedLanguage'])
    assert.deepEqual(outcome(tap + '\n' + line), { status: 'blocked' });
  assert.deepEqual(outcome(tap, { blocked: true }), { status: 'blocked' });
  assert.deepEqual(outcome(tap, { timedOut: true, exitCode: 1 }), { status: 'timeout' });
  assert.deepEqual(outcome(tap + '\n[timed out after 5ms]'), { status: 'timeout' });
});

test('never awards a pass for prose, partial, zero, conflicting, skipped or truncated evidence', () => {
  for (const text of ['', undefined, 'ok 1 - looks right', '3 passed', 'All 3 tests passed',
    'Tests: 3 passed', 'Tests: 3 passed, 4 total', 'Tests: 0 passed, 0 total', 'Tests  0 passed (0)',
    '# pass 3\n# fail 0', '# tests 3\n# pass 3', '# tests 0\n# pass 0\n# fail 0',
    '# tests 1\n# pass 3\n# fail 0', '# tests 3\nℹ pass 3\nℹ fail 0',
    'Tests: 1 skipped, 2 passed, 3 total', 'Tests  2 passed | 1 skipped (3)',
    '==== 3 passed, 1 skipped in 0.5s ====', tap.replace('skipped 0', 'skipped 1'),
    'ok 1 - future # TODO\n' + tap, tap + '\n' + tap, tap + '\nTests: 3 passed, 3 total',
    tap + '\n[output truncated; full output: x]', tap + '\nFull formatted result stored at: x',
    tap + '\n[still running after 500ms; moved to background job 7]'])
    assert.deepEqual(outcome(text), { status: 'unknown' }, text);
  for (const options of [{ exitCode: null }, { exitCode: undefined }, { truncated: true }])
    assert.deepEqual(outcome(tap, options), { status: 'unknown' });
});

test('bounds untrusted lines and rejects malformed or oversized runner records', () => {
  for (const extra of ['Tests ' + ' '.repeat(4000), 'sandbox:'.repeat(8000), 'x'.repeat(1_048_576),
    'Tests: 99999999999999999999 passed, 99999999999999999999 total']) {
    assert.deepEqual(outcome(tap + '\n' + extra + '1'), { status: 'unknown' });
  }
});
