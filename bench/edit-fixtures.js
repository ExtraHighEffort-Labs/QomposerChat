// Synthetic edit tasks with fixed answer keys. Expected files are written out
// here, never derived from the scripted edits that are supposed to reach them.
import assert from 'node:assert/strict';
import ts from 'typescript';

export const markers = {
  recovery: 'Closest match',
  fold: '[folded ',
  diagnostics: 'Post-edit diagnostics',
  loop: '[Repeated failure]',
};
export const missing = 'old_string was not found in';
const ambiguous = 'old_string matched 2 times';

// One scripted call plus what its result must show. `adds` names the marker the
// enabled arm must deliver. `keep` must survive in both arms.
const read = file_path => ({ call: ['read', { file_path }] });
const edit = (file_path, old_string, new_string, expect = {}) =>
  ({ call: ['edit', { file_path, old_string, new_string }], ...expect });
const write = (file_path, content) => ({ call: ['write', { file_path, content }] });

// Build a fixed PowerShell check from fixture literals. No model text, input or
// environment value reaches it. Relative paths resolve in the workspace.
// Read-only sandboxed pwsh runs in ConstrainedLanguage, so use cmdlets only.
export function pwshCheck(checks, { noise = 0, exit, adds } = {}) {
  const rows = checks.map(({ file, text, label }) => {
    assert(/^[\w-]+(?:\/[\w-]+)*\.\w+$/.test(file), 'unsafe fixture path');
    assert(/^[\x20-\x7e]+$/.test(text) && !/['"`]/.test(text), 'unsafe fixture text');
    assert(/^[\w ]+$/.test(label), 'unsafe fixture label');
    return "if (Select-String -LiteralPath '" + file + "' -SimpleMatch -CaseSensitive -Quiet -Pattern '" + text +
      "') { Write-Output 'ok - " + label + "' } else { Write-Output 'not ok - " + label + "'; $failed = 1 }";
  });
  const lines = (first, last) => noise
    ? ['foreach ($i in ' + first + '..' + last + ") { Write-Output ('ok ' + $i + ' - synthetic regression case ' + $i) }"] : [];
  // Bury the relevant rows between two long passing sections.
  const middle = Math.floor(noise / 2);
  const command = ['$failed = 0', ...lines(1, middle), ...rows, ...lines(middle + 1, noise),
    "if ($failed) { Write-Output 'VERDICT fail'; exit 1 }", "Write-Output 'VERDICT pass'", 'exit 0'].join('; ');
  return { call: ['pwsh', { description: 'Check the synthetic fixture', command }], checks, exit,
    keep: [exit ? 'VERDICT fail' : 'VERDICT pass'], adds };
}

const rows = (name, count) => Array.from({ length: count }, (_, i) =>
  'export const ' + name + i + ' = { code: ' + (i * 17 + 3) + ", label: '" + name + '-' + i + "' };").join('\n') + '\n\n';

const totals = operator => 'export function subtotal(units: number, rate: number) {\n  return units ' + operator + ' rate;\n}\n\n' +
  'export function padded(units: number, gap: number) {\n  return units + gap;\n}\n';

const legacy = 'function parcelFee(units: number) {\n  return units;\n}\n\n' +
  "export const note = 'parcelFee(2)';\nexport const old = parcelFee(2);\n";

const ledger = body => rows('entry', 60) + 'export function settle(balance: number, paid: number) {\n' + body + '}\n';
const clamped = '  const remaining = Math.max(balance - paid, 0);\n  return remaining;';
const ledgerMiss = edit('src/ledger.ts', '  const remaining = balance - payment;\n  return remaining > 0 ? remaining : 0;', clamped, { error: missing, adds: 'recovery',
  evidence: ['const remaining = balance - paid;', 'return remaining > 0 ? remaining : 0;'] });
const ledgerFix = edit('src/ledger.ts', '  const remaining = balance - paid;\n  return remaining > 0 ? remaining : 0;', clamped);

const tabbed = limit => 'export function admit(age: number) {\n\tif (age >= ' + limit + ') {\n\t\treturn true;\n\t}\n\treturn false;\n}\n';

const tax = rate => 'export function tax(cents: number) {\n  return Math.round(cents * ' + rate + ');\n}\n';
const taxChecks = [{ file: 'src/tax.ts', text: 'cents * 0.08', label: 'tax uses the current rate' }];

const shipping = (limit, fee) => 'export function shipping(total: number) {\n  if (total >= ' + limit + ') return 0;\n  return ' + fee + ';\n}\n';
const shippingChecks = [
  { file: 'src/shipping.ts', text: 'total >= 50', label: 'free shipping threshold' },
  { file: 'src/shipping.ts', text: 'return 6;', label: 'standard shipping fee' },
];

const slugMiss = extra => edit('src/names.ts', '  return name.trim().toLocaleLowerCase();', "  return name.trim().toLowerCase().replaceAll(' ', '-');",
  { error: missing, ...extra });

// `stages` run in separate sessions on the same files. A shell call makes its
// session read-only, so it follows every edit in that stage.
// Only `on` scripts may differ, and only after `evidence` was delivered.
export const scenarios = [
  {
    id: 'local-fix', control: true, prompt: 'subtotal should multiply units by rate. Fix it.',
    files: { 'src/totals.ts': totals('+') },
    expected: { 'src/totals.ts': totals('*') },
    forbid: [{ file: 'src/totals.ts', text: 'units * gap' }],
    stages: [{ off: [[read('src/totals.ts')], [edit('src/totals.ts', 'return units + rate;', 'return units * rate;')]] }],
  }, {
    id: 'alias-refactor', prompt: 'Make the parcel fee rate a required argument. Pass the current rate, 4, from every caller.',
    files: {
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
      'src/fees.ts': 'export function parcelFee(units: number) {\n  return units * 4;\n}\n',
      'src/index.ts': "export { parcelFee as quoteFee } from './fees';\n",
      'src/checkout.ts': "import { quoteFee as charge } from '@/index';\n\nexport const due = charge(3);\n",
      'src/refund.ts': "import { parcelFee } from './fees';\n\nexport const credit = -parcelFee(2);\n",
      'src/legacy.ts': legacy,
    },
    expected: {
      'src/fees.ts': 'export function parcelFee(units: number, rate: number) {\n  return units * rate;\n}\n',
      'src/checkout.ts': "import { quoteFee as charge } from '@/index';\n\nexport const due = charge(3, 4);\n",
      'src/refund.ts': "import { parcelFee } from './fees';\n\nexport const credit = -parcelFee(2, 4);\n",
    },
    calls: [
      { file: 'src/checkout.ts', name: 'charge', arity: 2, count: 1 },
      { file: 'src/refund.ts', name: 'parcelFee', arity: 2, count: 1 },
      { file: 'src/legacy.ts', name: 'parcelFee', arity: 1, count: 1 },
    ],
    forbid: [{ file: 'src/legacy.ts', text: 'parcelFee(2, 4)' }],
    stages: [{ warmMs: 1200, off: [
      ['src/fees.ts', 'src/index.ts', 'src/checkout.ts', 'src/refund.ts', 'src/legacy.ts'].map(read),
      [edit('src/fees.ts', 'parcelFee(units: number) {\n  return units * 4;',
        'parcelFee(units: number, rate: number) {\n  return units * rate;',
        { adds: 'diagnostics', evidence: ['src/checkout.ts:3:', 'src/refund.ts:3:', 'TS2554'] })],
      [edit('src/checkout.ts', 'charge(3)', 'charge(3, 4)'), edit('src/refund.ts', 'parcelFee(2)', 'parcelFee(2, 4)')],
    ] }],
  }, {
    id: 'syntax-repair', prompt: 'The window should open at 9.',
    files: { 'src/window.ts': "export function openWindow(hour: number) {\n  if (hour < 8) {\n    return 'closed';\n  }\n  return 'open';\n}\n" },
    expected: { 'src/window.ts': "export function openWindow(hour: number) {\n  if (hour < 9) {\n    return 'closed';\n  }\n  return 'open';\n}\n" },
    forbid: [{ file: 'src/window.ts', text: 'hour < 8' }],
    stages: [{ warmMs: 1200, off: [
      [read('src/window.ts')],
      [edit('src/window.ts', "  if (hour < 8) {\n    return 'closed';\n  }", "  if (hour < 9) {\n    return 'closed';",
        { adds: 'diagnostics', evidence: ['src/window.ts:', 'TS1005'] })],
      [edit('src/window.ts', "    return 'closed';\n  return 'open';", "    return 'closed';\n  }\n  return 'open';")],
    ] }],
  }, {
    // Preserve CRLF, a non-ASCII character and the missing final newline.
    id: 'crlf-bytes', control: true, prompt: 'Rename the title to New harbor and the hours to Open late. Leave the footer alone.',
    files: { 'src/banner.ts': "export const title = 'Old harbor';\r\nexport const hours = 'Open daily';\r\nexport const footer = 'Old harbor caf\u00e9';" },
    expected: { 'src/banner.ts': "export const title = 'New harbor';\r\nexport const hours = 'Open late';\r\nexport const footer = 'Old harbor caf\u00e9';" },
    stages: [{ off: [
      [read('src/banner.ts')],
      [edit('src/banner.ts', "title = 'Old harbor';\nexport const hours = 'Open daily'", "title = 'New harbor';\nexport const hours = 'Open late'")],
    ] }],
  }, {
    // The baseline rereads after the mismatch. The enabled script goes straight
    // to the repair, provided the failed edit already returned the current lines.
    id: 'recovery-saves-read', savesRead: true, prompt: 'Clamp the remaining balance at zero before returning it.',
    files: { 'src/ledger.ts': ledger('  const remaining = balance - paid;\n  return remaining > 0 ? remaining : 0;\n') },
    expected: { 'src/ledger.ts': ledger('  const remaining = Math.max(balance - paid, 0);\n  return remaining;\n') },
    stages: [{
      off: [[read('src/ledger.ts')], [ledgerMiss], [read('src/ledger.ts')], [ledgerFix]],
      on: [[read('src/ledger.ts')], [ledgerMiss], [ledgerFix]],
    }],
  }, {
    // Same calls in both arms, so this measures only the cost of the hint.
    id: 'whitespace-mismatch', prompt: 'Raise the minimum age to 21 in both policy and copy.',
    files: { 'src/policy.ts': tabbed(18), 'src/copy.ts': "export const rule = 'Guests must be 18.';\nexport const capacity = 18;\n" },
    expected: { 'src/policy.ts': tabbed(21), 'src/copy.ts': "export const rule = 'Guests must be 21.';\nexport const capacity = 18;\n" },
    forbid: [{ file: 'src/copy.ts', text: 'capacity = 21' }],
    stages: [{ off: [
      [read('src/policy.ts'), read('src/copy.ts')],
      [edit('src/policy.ts', '    if (age >= 18) {\n        return true;\n    }', '    if (age >= 21) {\n        return true;\n    }',
        { error: missing, adds: 'recovery', evidence: ['if (age >= 18) {', 'return true;'] })],
      [read('src/policy.ts')],
      [edit('src/policy.ts', '\tif (age >= 18) {', '\tif (age >= 21) {'), edit('src/copy.ts', 'must be 18', 'must be 21')],
    ] }],
  }, {
    id: 'ambiguous-edit', prompt: 'Increase only the retry timeout to 900.',
    files: { 'src/limits.ts': 'export const connect = {\n  timeout: 300,\n};\nexport const retry = {\n  timeout: 300,\n};\n' },
    expected: { 'src/limits.ts': 'export const connect = {\n  timeout: 300,\n};\nexport const retry = {\n  timeout: 900,\n};\n' },
    stages: [{ off: [
      [read('src/limits.ts')],
      [edit('src/limits.ts', '  timeout: 300,', '  timeout: 900,', { error: ambiguous })],
      [edit('src/limits.ts', 'retry = {\n  timeout: 300,', 'retry = {\n  timeout: 900,')],
    ] }],
  }, {
    // A read follows each test in case folding only applies to older results.
    id: 'noisy-tests', shell: true, prompt: 'Run the regression checks, fix the tax rate and confirm they pass.',
    files: { 'src/tax.ts': tax('0.07'), 'src/rates.ts': 'export const reduced = 0.07;\n' },
    expected: { 'src/tax.ts': tax('0.08') },
    forbid: [{ file: 'src/rates.ts', text: '0.08' }],
    stages: [
      { shell: true, off: [[withRows(pwshCheck(taxChecks, { noise: 240, exit: 1, adds: 'fold' }), ['not ok - tax uses the current rate'])],
        [read('src/tax.ts')]] },
      { shell: true, off: [[read('src/tax.ts')], [edit('src/tax.ts', 'cents * 0.07', 'cents * 0.08')],
        [pwshCheck(taxChecks, { noise: 240, exit: 0, adds: 'fold' })], [read('src/rates.ts')]] },
    ],
  }, {
    // The first fix is incomplete and its failing check is run three times unchanged.
    id: 'edit-test-loop', shell: true, prompt: 'Free shipping starts at 50 and the standard fee is 6. Fix it and run the checks.',
    files: { 'src/shipping.ts': shipping(60, 5) },
    expected: { 'src/shipping.ts': shipping(50, 6) },
    stages: [
      { shell: true, off: [[read('src/shipping.ts')], [edit('src/shipping.ts', 'total >= 60', 'total >= 50')],
        ...[undefined, undefined, 'loop'].map(adds => [withRows(pwshCheck(shippingChecks, { exit: 1, adds }),
          ['ok - free shipping threshold', 'not ok - standard shipping fee'])])] },
      { shell: true, off: [[read('src/shipping.ts')], [edit('src/shipping.ts', 'return 5;', 'return 6;')],
        [pwshCheck(shippingChecks, { exit: 0 })]] },
    ],
  }, {
    // Repeat a failed edit three times, then reread, repair and add a module.
    id: 'repeated-mismatch', prompt: 'Replace spaces with dashes in slugs. Add an initials helper in src/format.ts.',
    files: { 'src/names.ts': 'export function slug(name: string) {\n  return name.trim().toLowerCase();\n}\n', 'README.md': 'Slugs use name.trim().toLowerCase() today.\n' },
    expected: {
      'src/names.ts': "export function slug(name: string) {\n  return name.trim().toLowerCase().replaceAll(' ', '-');\n}\n",
      'src/format.ts': 'export function initials(first: string, last: string) {\n  return first.charAt(0) + last.charAt(0);\n}\n',
    },
    stages: [{ off: [
      [read('src/names.ts')],
      [slugMiss({ adds: 'recovery', evidence: ['return name.trim().toLowerCase();'] })],
      [slugMiss()],
      [slugMiss({ adds: 'loop' })],
      [read('src/names.ts')],
      [edit('src/names.ts', '  return name.trim().toLowerCase();', "  return name.trim().toLowerCase().replaceAll(' ', '-');")],
      [write('src/format.ts', 'export function initials(first: string, last: string) {\n  return first.charAt(0) + last.charAt(0);\n}\n')],
    ] }],
  },
];

function withRows(entry, keep) {
  return { ...entry, keep: [...entry.keep, ...keep] };
}

export const answer = scenario => ({ ...scenario.files, ...scenario.expected });

function countCalls(source, name, arity) {
  let count = 0;
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name &&
      node.arguments.length === arity) count++;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

// `actual` maps every workspace file to its bytes. Files absent from the answer
// key are failures, as are changes to files that should have stayed the same.
export function grade(scenario, actual) {
  const failures = [], expected = answer(scenario);
  const bytes = value => Buffer.isBuffer(value) ? value : Buffer.from(value);
  const fail = (check, file) => failures.push({ check, file });
  for (const file of Object.keys(actual)) if (!Object.hasOwn(expected, file)) fail('unexpected-file', file);
  for (const [file, content] of Object.entries(expected)) {
    if (!Object.hasOwn(actual, file)) { fail('missing-file', file); continue; }
    if (!bytes(actual[file]).equals(bytes(content))) fail('bytes', file);
    if (/\.ts$/.test(file) && ts.createSourceFile(file, bytes(actual[file]).toString(), ts.ScriptTarget.Latest, true)
      .parseDiagnostics.length) fail('syntax', file);
  }
  const text = file => Object.hasOwn(actual, file) ? bytes(actual[file]).toString() : '';
  for (const { file, text: banned } of scenario.forbid ?? []) if (text(file).includes(banned)) fail('forbidden', file);
  for (const { file, name, arity, count } of scenario.calls ?? []) {
    const source = ts.createSourceFile(file, text(file), ts.ScriptTarget.Latest, true);
    if (countCalls(source, name, arity) !== count) fail('calls', file);
  }
  return { pass: failures.length === 0, failures };
}

export const shown = text => Object.keys(markers).filter(name => text.includes(markers[name]));

// `first` is the result in the next request. `last` is the same result in the
// final request, after any history rewriting. Returns problems, not a score.
export function inspect(entry, first, last, enabled, control = false) {
  const problems = [], check = (ok, message) => { if (!ok) problems.push(message); };
  check(first.error === !!entry.error, entry.error ? 'expected a tool error' : 'unexpected tool error');
  if (entry.error) check(first.text.includes(entry.error), 'original error missing');
  if (entry.exit !== undefined) for (const { text } of [first, last]) {
    check(entry.exit ? text.includes('[exit code: ' + entry.exit + ']') : !text.includes('[exit code:'), 'wrong exit status');
  }
  for (const row of entry.keep ?? []) for (const { text } of [first, last]) {
    // Full lines, because "ok - x" is also a suffix of "not ok - x".
    check(text.split(/\r?\n/).includes(row), 'lost output: ' + row);
  }
  const found = new Set([...shown(first.text), ...shown(last.text)]);
  if (!enabled || control) check(found.size === 0, 'unexpected marker: ' + [...found].join(', '));
  else if (entry.adds) {
    const at = first.text.indexOf(markers[entry.adds]);
    // Folding may wait until a result is no longer the newest one.
    check(entry.adds === 'fold' ? found.has('fold') : at >= 0, 'missing marker: ' + entry.adds);
    for (const row of entry.evidence ?? []) check(at >= 0 && first.text.slice(at).includes(row), 'missing evidence: ' + row);
  }
  return problems;
}
