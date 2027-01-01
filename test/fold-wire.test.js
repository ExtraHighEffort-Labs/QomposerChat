import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { run } from '../bench/harness.js';

const toolResult = (r, step = 1, id = 'call-0-0') =>
  r.requests[step].messages.at(-1).content.find(b => b.type === 'tool_result' && b.tool_use_id === id);
const wireText = (r, step = 1, id = 'call-0-0') => toolResult(r, step, id).content[0].text;
const savedText = r => r.events.find(e => e.type === 'tool/result')?.data.message.content[0].text;

const spillPatch = [{ id: 'spill-policy', config: { maxInlineTokens: 1000 } }];
const tapSpillCommand =
  '1..120 | ForEach-Object { Write-Output "ok $_ - synthetic pass check item $_ validating output folding ok" }; Write-Output "FOLD_END_MARKER"; exit 3';
const mixedFailureCommand = [
  '1..20 | ForEach-Object { Write-Output "PASS src/mod$_.test.js" }',
  'Write-Output "FAIL src/broken.test.js"',
  'Write-Output "AssertionError: expected 1 to equal 2"',
  'Write-Output "    at src/broken.test.js:12:5"',
  '1..10 | ForEach-Object { Write-Output "ok $_ - after failure check $_" }',
  'Write-Output "END_FAIL_MARKER"',
  'exit 2',
].join('; ');
const progressCommand =
  '1..40 | ForEach-Object { Write-Output "Downloading [####----] $_%" }; Write-Output "PROGRESS_END"; exit 4';

function readSpill(text) {
  const match = text.match(/Full formatted result stored at: (.+?)\. Use read/);
  assert(match, 'expected spill locator in:\n' + text);
  assert(existsSync(match[1]), 'expected spill file to exist: ' + match[1]);
  return readFileSync(match[1], 'utf8');
}

function extractStderr(text) {
  const start = text.indexOf('[stderr]\n');
  if (start === -1) return null;
  const end = text.indexOf('\n[exit code:', start);
  return (end === -1 ? text.slice(start) : text.slice(start, end)).replace(/\x1b\[[0-9;]{0,64}m/g, '');
}

for (const client of ['SDK', 'ACP']) {
  const acp = client === 'ACP' ? process.env.DSH_BENCH_ACP : undefined;
  const skip = process.platform !== 'win32' || (client === 'ACP' && !process.env.DSH_BENCH_ACP);

  test(client + ' folds noisy pwsh TAP output before spill-policy retention and preserves markers and stderr', { skip }, async () => {
    const offRun = await run({
      pro: true,
      acp,
      features: { DSH_PRO_FOLD: 'off' },
      readOnlyShell: true,
      patch: spillPatch,
      steps: [[['pwsh', { command: tapSpillCommand }]]],
    });
    const onRun = await run({
      pro: true,
      acp,
      readOnlyShell: true,
      patch: spillPatch,
      steps: [[['pwsh', { command: tapSpillCommand }]]],
    });

    assert.equal(toolResult(offRun).is_error, false);
    assert.equal(toolResult(onRun).is_error, false);

    const offWire = wireText(offRun);
    const onWire = wireText(onRun);
    assert(!offWire.includes('[folded '), 'expected unfolded output when DSH_PRO_FOLD=off');
    assert.match(offWire, /Omitted \d+ bytes\./);
    const offFull = readSpill(offWire);
    assert.match(offFull, /ok 1 - synthetic pass check item 1 validating output folding ok/);
    assert.match(offFull, /FOLD_END_MARKER/);
    assert(offFull.endsWith('\n[exit code: 3]'), 'expected exit code 3 in spill file:\n' + offFull);

    assert(!onWire.includes('Full formatted result stored at:'), 'expected folded output to stay inline without spilling');
    assert.match(onWire, /\[folded 120 passing TAP tests: ok 1\.\.ok 120\]/);
    assert.match(onWire, /FOLD_END_MARKER/);
    assert(onWire.endsWith('\n[exit code: 3]'), 'expected exit code 3 on folded wire text:\n' + onWire);

    const offErr = extractStderr(offFull);
    if (offErr !== null) {
      assert(onWire.includes(offErr), 'expected stderr section to remain intact:\n' + onWire);
    }
    if (client === 'SDK') {
      assert.equal(savedText(onRun), onWire);
    }
  });

  test(client + ' folds Jest PASS and TAP blocks while preserving FAIL, error, stack trace, stderr, and exit code', { skip }, async () => {
    const r = await run({
      pro: true,
      acp,
      readOnlyShell: true,
      steps: [[['pwsh', { command: mixedFailureCommand }]]],
    });
    assert.equal(toolResult(r).is_error, false);
    const text = wireText(r);
    assert.match(text, /\[folded 20 passing Jest suites\]/);
    assert.match(text, /FAIL src\/broken\.test\.js/);
    assert.match(text, /AssertionError: expected 1 to equal 2/);
    assert.match(text, /at src\/broken\.test\.js:12:5/);
    assert.match(text, /\[folded 10 passing TAP tests: ok 1\.\.ok 10\]/);
    assert.match(text, /END_FAIL_MARKER/);
    assert(text.endsWith('\n[exit code: 2]'), 'expected exit code 2:\n' + text);
    if (text.includes('[stderr]')) {
      assert.match(text, /InvalidOperation/);
    }
    if (client === 'SDK') {
      assert.equal(savedText(r), text);
    }
  });
}

test('SDK folds progress lines and keeps final progress line, marker, and exit code', { skip: process.platform !== 'win32' }, async () => {
  const r = await run({
    pro: true,
    features: { DSH_PRO_FOLD: 'on' },
    readOnlyShell: true,
    steps: [[['pwsh', { command: progressCommand }]]],
  });
  assert.equal(toolResult(r).is_error, false);
  const text = wireText(r);
  assert.match(text, /\[folded 39 progress lines\]/);
  assert.match(text, /Downloading \[####----\] 40%/);
  assert.match(text, /PROGRESS_END/);
  assert(text.endsWith('\n[exit code: 4]'), 'expected exit code 4:\n' + text);
});

test('SDK preserves unknown pwsh output and rolls back folding for off and invalid values', { skip: process.platform !== 'win32' }, async () => {
  const plainCommand = '1..3 | ForEach-Object { Write-Output "plain row $_" }; Write-Output "PLAIN_DONE"; exit 5';
  const plainRun = await run({
    pro: true,
    features: { DSH_PRO_FOLD: 'on' },
    readOnlyShell: true,
    steps: [[['pwsh', { command: plainCommand }]]],
  });
  const plainText = wireText(plainRun);
  assert(!plainText.includes('[folded '));
  for (const n of [1, 2, 3]) assert.match(plainText, new RegExp('plain row ' + n));
  assert.match(plainText, /PLAIN_DONE/);
  assert(plainText.endsWith('\n[exit code: 5]'));

  const tapSmall = '1..5 | ForEach-Object { Write-Output "ok $_ - case $_ stays unfolded" }; exit 6';
  for (const features of [{ DSH_PRO_FOLD:'off' }, { DSH_PRO_FOLD: 'true' }, { DSH_PRO_FOLD: 'ON' }]) {
    const r = await run({
      pro: true,
      features,
      readOnlyShell: true,
      steps: [[['pwsh', { command: tapSmall }]]],
    });
    const text = wireText(r);
    assert(!text.includes('[folded '));
    for (const n of [1, 2, 3, 4, 5]) assert.match(text, new RegExp('ok ' + n + ' - case ' + n + ' stays unfolded'));
    assert(text.endsWith('\n[exit code: 6]'));
  }
});
