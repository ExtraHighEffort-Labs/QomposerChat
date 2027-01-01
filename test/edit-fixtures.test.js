import test from 'node:test';
import assert from 'node:assert/strict';
import { answer, grade, inspect, markers, missing, pwshCheck, scenarios } from '../bench/edit-fixtures.js';

const byId = id => scenarios.find(s => s.id === id);
const checks = (scenario, files) => grade(scenario, files).failures.map(f => f.check + ' ' + f.file);
const change = (id, file, from, to) => {
  const files = answer(byId(id));
  assert(files[file].includes(from), 'mutation must apply');
  return { ...files, [file]: files[file].replace(from, to) };
};

// A small stand-in for the native tools, enough to check the scripts converge.
function replay(scenario, arm) {
  const files = { ...scenario.files };
  for (const stage of scenario.stages) {
    const seen = new Set();
    let shell = false;
    for (const entry of ((arm === 'on' && stage.on) || stage.off).flat()) {
      const [name, input] = entry.call, file = input.file_path;
      if (name === 'read') { assert(Object.hasOwn(files, file)); seen.add(file); }
      if (name === 'pwsh') {
        assert(stage.shell);
        shell = true;
        assert.equal(entry.exit, entry.checks.every(c => files[c.file].includes(c.text)) ? 0 : 1);
      }
      if (name === 'write' || name === 'edit') assert(!shell, 'edits must precede the first shell call');
      if (name === 'write') { files[file] = input.content; seen.add(file); }
      if (name !== 'edit') continue;
      assert(seen.has(file), 'edit without a full read');
      const crlf = files[file].includes('\r\n');
      const parts = files[file].replaceAll('\r\n', '\n').split(input.old_string);
      if (entry.error) {
        assert.equal(parts.length - 1, entry.error === missing ? 0 : 2);
        assert.equal(files[file], scenario.files[file], 'mismatch must precede mutations of the file');
        continue;
      }
      assert.equal(parts.length, 2, 'expected one match');
      files[file] = parts.join(input.new_string);
      if (crlf) files[file] = files[file].replaceAll('\n', '\r\n');
    }
  }
  return files;
}

test('there are ten distinct tasks and both scripts reach the fixed answer', () => {
  assert.equal(new Set(scenarios.map(s => s.id)).size, 10);
  for (const scenario of scenarios) {
    assert.deepEqual(checks(scenario, answer(scenario)), [], scenario.id);
    assert.equal(grade(scenario, scenario.files).pass, false, scenario.id + ' must not start solved');
    for (const arm of ['off', 'on']) assert.deepEqual(checks(scenario, replay(scenario, arm)), [], scenario.id + ' ' + arm);
  }
});

test('grading rejects missing, stray and collateral file changes', () => {
  for (const scenario of scenarios) {
    const files = answer(scenario);
    assert.deepEqual(checks(scenario, { ...files, 'src/stray.ts': '' }), ['unexpected-file src/stray.ts']);
    for (const file of Object.keys(files)) {
      const { [file]: _, ...rest } = files;
      assert(checks(scenario, rest).includes('missing-file ' + file));
      assert(checks(scenario, { ...files, [file]: files[file] + ' ' }).includes('bytes ' + file));
    }
  }
});

test('grading compares bytes, including line endings, encoding and whitespace', () => {
  const crlf = byId('crlf-bytes'), file = 'src/banner.ts', text = answer(crlf)[file];
  assert(grade(crlf, { [file]: Buffer.from(text) }).pass);
  for (const wrong of [text.replaceAll('\r\n', '\n'), text + '\r\n', '\ufeff' + text, Buffer.from(text, 'latin1')]) {
    assert.deepEqual(checks(crlf, { [file]: wrong }), ['bytes ' + file]);
  }
  assert.deepEqual(checks(byId('whitespace-mismatch'), change('whitespace-mismatch', 'src/policy.ts', '\tif', '    if')), ['bytes src/policy.ts']);
});

test('structure checks catch plausible wrong edits', () => {
  const cases = [
    ['local-fix', 'src/totals.ts', 'units + gap', 'units * gap', 'forbidden'],
    ['alias-refactor', 'src/checkout.ts', 'charge(3, 4)', 'charge(3)', 'calls'],
    ['alias-refactor', 'src/legacy.ts', 'old = parcelFee(2)', 'old = parcelFee(2, 4)', 'calls'],
    ['alias-refactor', 'src/legacy.ts', "'parcelFee(2)'", "'parcelFee(2, 4)'", 'forbidden'],
    ['syntax-repair', 'src/window.ts', "'closed';\n  }", "'closed';", 'syntax'],
    ['whitespace-mismatch', 'src/copy.ts', 'capacity = 18', 'capacity = 21', 'forbidden'],
    ['noisy-tests', 'src/rates.ts', '0.07', '0.08', 'forbidden'],
  ];
  for (const [id, file, from, to, check] of cases) {
    const found = checks(byId(id), change(id, file, from, to));
    assert(found.includes('bytes ' + file) && found.includes(check + ' ' + file), id + ' ' + found);
  }
});

test('only the recovery task skips a read, after evidence for the exact repair', () => {
  assert.deepEqual(scenarios.filter(s => s.stages.some(stage => stage.on)).map(s => s.id), ['recovery-saves-read']);
  const [{ off, on }] = byId('recovery-saves-read').stages;
  assert.deepEqual(off.filter((_, i) => i !== 2), on);
  assert.equal(off[2][0].call[0], 'read');
  const miss = on[1][0], fix = on[2][0].call[1];
  assert.deepEqual(miss.evidence, fix.old_string.trim().split('\n').map(line => line.trim()));
});

test('result checks require the original error, marker and evidence', () => {
  const [{ on }] = byId('recovery-saves-read').stages, entry = on[1][0];
  const native = { error: true, text: 'Error: ' + missing + ' "x"' };
  const useful = { error: true, text: native.text + '\n\n' + markers.recovery + '\n' + entry.evidence.join('\n') };
  const check = (value, enabled) => inspect(entry, value, value, enabled);
  assert.deepEqual(check(native, false), []);
  assert.deepEqual(check(useful, true), []);
  assert.deepEqual(check(useful, false), ['unexpected marker: recovery']);
  assert(check(native, true).includes('missing marker: recovery'));
  assert(check({ ...useful, error: false }, true).includes('expected a tool error'));
  assert.deepEqual(check({ ...useful, text: useful.text.replace(missing, 'failed') }, true), ['original error missing']);
  assert.deepEqual(check({ ...useful, text: useful.text.replace('- paid', '- payment') }, true), ['missing evidence: ' + entry.evidence[0]]);
  // Evidence elsewhere in the result cannot stand in for the hint.
  assert(check({ error: true, text: entry.evidence.join('\n') + native.text + markers.recovery }, true).length);
  assert.deepEqual(inspect({}, { error: false, text: markers.fold }, { error: false, text: '' }, true, true), ['unexpected marker: fold']);
});

test('the repeated-failure reminder is expected on the third failure only', () => {
  const adds = (id, tool) => byId(id).stages[0].off.flat().filter(e => e.call[0] === tool && (e.error || e.exit)).map(e => e.adds);
  assert.deepEqual(adds('repeated-mismatch', 'edit'), ['recovery', undefined, 'loop']);
  assert.deepEqual(adds('edit-test-loop', 'pwsh'), [undefined, undefined, 'loop']);
  const entry = { error: missing, adds: 'loop' }, plain = { error: true, text: missing };
  const reminded = { ...plain, text: markers.loop + ' Change the approach.\n' + missing };
  assert.deepEqual(inspect(entry, reminded, reminded, true), []);
  assert.deepEqual(inspect(entry, plain, plain, true), ['missing marker: loop']);
  assert.deepEqual(inspect(entry, reminded, reminded, false), ['unexpected marker: loop']);
});

test('folding can be delayed but cannot hide a failure or exit status', () => {
  const entry = byId('noisy-tests').stages[0].off[0][0];
  const failure = 'not ok - tax uses the current rate';
  const raw = { error: false, text: 'ok 1\r\n' + failure + '\r\nVERDICT fail\r\n[stderr]\nInvalidOperation\n[exit code: 1]' };
  const folded = { ...raw, text: raw.text.replace('ok 1', markers.fold + '120 lines]') };
  assert.deepEqual(inspect(entry, raw, folded, true), []);
  assert.deepEqual(inspect(entry, folded, folded, true), []);
  assert.deepEqual(inspect(entry, raw, raw, true), ['missing marker: fold']);
  assert.deepEqual(inspect(entry, raw, { ...folded, text: folded.text.replace(failure, '') }, true), ['lost output: ' + failure]);
  assert.deepEqual(inspect(entry, raw, { ...folded, text: folded.text.replace('[exit code: 1]', '') }, true), ['wrong exit status']);
  const passing = { exit: 0, keep: ['ok - x'] };
  assert.deepEqual(inspect(passing, { error: false, text: 'ok - x' }, { error: false, text: 'ok - x' }, true), []);
  assert(inspect(passing, { error: false, text: 'not ok - x' }, { error: false, text: 'not ok - x' }, true).includes('lost output: ok - x'));
});

test('shell commands stay within fixed fixture paths', () => {
  const commands = scenarios.flatMap(s => s.stages.flatMap(stage => [...stage.off, ...(stage.on ?? [])].flat()))
    .filter(e => e.call[0] === 'pwsh').map(e => e.call[1].command);
  assert.equal(commands.length, 6);
  for (const command of commands) {
    assert.match(command, /exit 0$/);
    assert.doesNotMatch(command, /\$env:|\$input|::|Invoke-|Set-|Remove-|Out-File|NoProfile|"/);
  }
  const ok = { file: 'src/a.ts', text: 'x', label: 'x' };
  for (const bad of [{ file: '../a.ts' }, { file: 'C:/a.ts' }, { file: '/a.ts' }, { text: "x'; exit" }, { text: 'a\nb' }, { label: "x'" }]) {
    assert.throws(() => pwshCheck([{ ...ok, ...bad }]), /unsafe fixture/);
  }
});
