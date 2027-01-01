import test from 'node:test';
import assert from 'node:assert/strict';
import { foldShell } from '../src/fold.js';

test('preserves empty, non-string, unknown, and short output verbatim', () => {
  assert.equal(foldShell(''), '');
  assert.equal(foldShell(null), '');
  assert.equal(foldShell(undefined), '');
  const unknown = [
    'hello world',
    'plain key: value',
    'Coverage: 85%',
    '----------',
    '==========',
    'ok sure let us continue',
    'PASS all checks succeeded',
    'Downloading https://example.com/archive.tar.gz',
    '(no output)',
    '',
  ].join('\n');
  assert.equal(foldShell(unknown), unknown);

  const crlf = 'line one\r\nline two\r\n';
  assert.equal(foldShell(crlf), crlf);

  const tinyTap = 'ok 1 - a\nok 2 - b\n';
  assert.equal(foldShell(tinyTap), tinyTap);

  const noInflationTap = 'ok 1\nok 2\nok 3\n';
  assert.equal(foldShell(noInflationTap), noInflationTap);
});

test('strips ANSI CSI, OSC, charset, and simple escapes without swallowing malformed tails', () => {
  const input = [
    '\x1b[32mgreen text\x1b[0m',
    '\x1b]0;terminal title\x07after title',
    '\x1b]8;;https://example.com\x1b\\linked\x1b]8;;\x1b\\',
    '\x1b(Bplain\x1b=end',
    '\x1b[32m\x1b[0m',
    'keep tail after \x1b[' + '0;'.repeat(80) + 'survives',
    'keep tail after \x1b]' + 'a'.repeat(300) + 'survives',
  ].join('\n');
  const folded = foldShell(input);
  assert.equal(folded, [
    'green text',
    'after title',
    'linked',
    'plainend',
    'keep tail after \x1b[' + '0;'.repeat(80) + 'survives',
    'keep tail after \x1b]' + 'a'.repeat(300) + 'survives',
  ].join('\n'));
  assert.equal(foldShell(folded), folded);
});

test('resolves bare carriage returns and erase-line overwrites', () => {
  const input = '10%\r50%\r100%\nCompiling 10%\x1b[2KCompiling 100%\nspinner\r   \r\n   \r   \nDone\n';
  assert.equal(foldShell(input), '100%\nCompiling 100%\nspinner\r\nDone\n');
  assert.equal(foldShell('Error: broken\rDownloading 100%\n'), 'Error: broken\nDownloading 100%\n');
});

test('collapses consecutive progress lines while preserving the final line and errors', () => {
  const input = [
    'Downloading [####----] 10%',
    'Downloading [####----] 20%',
    'Downloading [####----] 30%',
    'Downloading [####----] 40%',
    'Downloading [####----] 50%',
    'Downloading failed 55%',
    'Downloading chunk 1/20',
    'Downloading chunk 2/20',
    'Downloading chunk 3/20',
    'Downloading chunk 4/20',
    '[exit code: 1]',
  ].join('\n');
  const folded = foldShell(input);
  assert.equal(folded, [
    '[folded 4 progress lines]',
    'Downloading [####----] 50%',
    'Downloading failed 55%',
    '[folded 3 progress lines]',
    'Downloading chunk 4/20',
    '[exit code: 1]',
  ].join('\n'));
  assert.equal(foldShell(folded), folded);

  const shortPct = '10%\n20%\n30%\n';
  assert.equal(foldShell(shortPct), shortPct);

  const manyPct = Array.from({ length: 12 }, (_, i) => `${(i + 1) * 8}%`).join('\n') + '\n';
  assert.equal(foldShell(manyPct), '[folded 11 progress lines]\n96%\n');
});

test('collapses consecutive TAP ok blocks including benign YAML diagnostics and preserves failures, SKIP, and TODO', () => {
  const bashTap = [
    'TAP version 13',
    'ok 1 - handles Error input gracefully',
    '  ---',
    '  duration_ms: 0.42',
    "  type: 'test'",
    '  ...',
    'ok 2 - parses valid payload',
    '  ---',
    '  duration_ms: 1.15',
    "  type: 'test'",
    '  ...',
    'ok 3 - formats output line',
    '  ---',
    '  duration_ms: 0.31',
    '  ...',
    'ok 4 - pending case # SKIP not enabled',
    'ok 5 - future behavior # TODO',
    'not ok 6 - rejects bad token',
    '  ---',
    '  duration_ms: 2.04',
    "  failureType: 'testCodeFailure'",
    "  error: 'Expected values to be strictly equal'",
    '  stack: |-',
    '    TestContext.<anonymous> (test/auth.test.js:18:10)',
    '  ...',
    'ok 7 - attached diagnostic yaml stays visible',
    '  ---',
    '  duration_ms: 0.2',
    '  note: keep this diagnostic line',
    '  ...',
    'ok 8 - post failure check alpha',
    'ok 9 - post failure check beta',
    'ok 10 - post failure check gamma',
    '1..10',
    '# pass 9',
    '# fail 1',
    '[output truncated; full output: /tmp/dsh-spill/bash.txt]',
    '[exit code: 1]',
  ].join('\n');
  const folded = foldShell(bashTap);
  assert.equal(folded, [
    'TAP version 13',
    '[folded 3 passing TAP tests: ok 1..ok 3]',
    'ok 4 - pending case # SKIP not enabled',
    'ok 5 - future behavior # TODO',
    'not ok 6 - rejects bad token',
    '  ---',
    '  duration_ms: 2.04',
    "  failureType: 'testCodeFailure'",
    "  error: 'Expected values to be strictly equal'",
    '  stack: |-',
    '    TestContext.<anonymous> (test/auth.test.js:18:10)',
    '  ...',
    'ok 7 - attached diagnostic yaml stays visible',
    '  ---',
    '  duration_ms: 0.2',
    '  note: keep this diagnostic line',
    '  ...',
    '[folded 3 passing TAP tests: ok 8..ok 10]',
    '1..10',
    '# pass 9',
    '# fail 1',
    '[output truncated; full output: /tmp/dsh-spill/bash.txt]',
    '[exit code: 1]',
  ].join('\n'));
  assert.equal(foldShell(folded), folded);
});

test('collapses Node checkmark pass blocks by indent while preserving failures and TODO', () => {
  const input = [
    '\u25b6 suite alpha',
    '  \u2714 handles alpha case (0.4ms)',
    '  \u2714 handles beta case (0.5ms)',
    '  \u2714 handles gamma case (0.6ms)',
    '  \u2714 handles delta case (0.7ms)',
    '  \u2716 broken assertion (1.2ms)',
    '    AssertionError [ERR_ASSERTION]: expected true to equal false',
    '      at TestContext.<anonymous> (file:///repo/test/a.test.js:9:10)',
    '  \u2714 todo case (0.1ms) # TODO',
    '\u2713 vitest one (2ms)',
    '\u2713 vitest two (3ms)',
    '\u2713 vitest three (4ms)',
    '\u2713 vitest four (5ms)',
    '[exit code: 1]',
  ].join('\n');
  const folded = foldShell(input);
  assert.equal(folded, [
    '\u25b6 suite alpha',
    '[folded 4 passing tests]',
    '  \u2716 broken assertion (1.2ms)',
    '    AssertionError [ERR_ASSERTION]: expected true to equal false',
    '      at TestContext.<anonymous> (file:///repo/test/a.test.js:9:10)',
    '  \u2714 todo case (0.1ms) # TODO',
    '[folded 4 passing tests]',
    '[exit code: 1]',
  ].join('\n'));
  assert.equal(foldShell(folded), folded);
});

test('collapses Jest PASS suite blocks while preserving FAIL blocks and console text', () => {
  const input = [
    'PASS src/a.test.ts (1.23 s)',
    'PASS src/b.test.ts (45 ms)',
    'PASS test\\c.test.js',
    'PASS ./d.spec.ts (0.4s)',
    'FAIL src/broken.test.ts',
    '  \u25cf throws unexpected error',
    '    Expected: 1',
    '    Received: 2',
    '      at Object.<anonymous> (src/broken.test.ts:14:7)',
    'PASS src/e.test.ts error text prevents fold',
    'PASS src/f.test.ts',
    'PASS src/g.test.ts',
    'PASS src/h.test.ts',
    'Test Suites: 1 failed, 7 passed, 8 total',
    '[exit code: 1]',
  ].join('\n');
  const folded = foldShell(input);
  assert.equal(folded, [
    '[folded 4 passing Jest suites]',
    'FAIL src/broken.test.ts',
    '  \u25cf throws unexpected error',
    '    Expected: 1',
    '    Received: 2',
    '      at Object.<anonymous> (src/broken.test.ts:14:7)',
    'PASS src/e.test.ts error text prevents fold',
    '[folded 3 passing Jest suites]',
    'Test Suites: 1 failed, 7 passed, 8 total',
    '[exit code: 1]',
  ].join('\n'));
  assert.equal(foldShell(folded), folded);
});

test('preserves stderr contents without line folding while stripping ANSI and bare CR inside stderr', () => {
  const input = [
    'ok 1 - pwsh pass check item one\r',
    'ok 2 - pwsh pass check item two\r',
    'ok 3 - pwsh pass check item three\r',
    'MARKER_TAIL\r',
    '[stderr]',
    '\x1b[31;1mInvalidOperation: Cannot set property.\x1b[0m',
    '10%\r50%\r100%',
    'ok 1 - stderr line must stay unfolded',
    'ok 2 - stderr line must stay unfolded',
    'ok 3 - stderr line must stay unfolded',
    '[exit code: 3]',
  ].join('\n');
  const folded = foldShell(input);
  assert.equal(folded, [
    '[folded 3 passing TAP tests: ok 1..ok 3]\r',
    'MARKER_TAIL\r',
    '[stderr]',
    'InvalidOperation: Cannot set property.',
    '100%',
    'ok 1 - stderr line must stay unfolded',
    'ok 2 - stderr line must stay unfolded',
    'ok 3 - stderr line must stay unfolded',
    '[exit code: 3]',
  ].join('\n'));
  assert.equal(foldShell(folded), folded);
});

test('handles pwsh CRLF stdout mixed with LF stderr and exit/sandbox markers', () => {
  const input =
    'ok 1 - synthetic pass check item 1\r\n' +
    'ok 2 - synthetic pass check item 2\r\n' +
    'ok 3 - synthetic pass check item 3\r\n' +
    'ok 4 - synthetic pass check item 4\r\n' +
    'TAIL_MARKER\r\n' +
    '[stderr]\n' +
    'InvalidOperation: Property setting is supported only on core types in this language mode.\r\n' +
    '[sandbox: file access denied under read-only mode]\n' +
    '[exit code: 5]';
  const expected =
    '[folded 4 passing TAP tests: ok 1..ok 4]\r\n' +
    'TAIL_MARKER\r\n' +
    '[stderr]\n' +
    'InvalidOperation: Property setting is supported only on core types in this language mode.\r\n' +
    '[sandbox: file access denied under read-only mode]\n' +
    '[exit code: 5]';
  assert.equal(foldShell(input), expected);
});

test('handles large pathological inputs quickly without unbounded backtracking', () => {
  const csiSpam = '\x1b[' + ';'.repeat(20000) + 'text\n';
  const oscSpam = '\x1b]' + 'x'.repeat(20000) + 'text\n';
  const bracketSpam = '['.repeat(10000) + '] 50%\n';
  const slashSpam = 'Downloading ' + '1/'.repeat(5000) + '2\n';
  const start = performance.now();
  const res = foldShell(csiSpam + oscSpam + bracketSpam + slashSpam);
  assert(performance.now() - start < 200, 'foldShell took too long on adversarial input');
  assert.equal(res, csiSpam + oscSpam + bracketSpam + slashSpam);
});
