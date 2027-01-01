import { posix, win32 } from 'node:path';

// Rules come from the launcher or an owner-selected, built-in preset. Never
// consult project files or interpolate a changed path into a command.
const clean = (value, limit) => typeof value === 'string' && value.length > 0 &&
  value.length <= limit && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
const record = (value, keys) => value && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));

function workspace(value) {
  if (!clean(value, 4096)) return;
  const windows = /^[a-z]:[\\/]/i.test(value);
  if (!windows && (!value.startsWith('/') || value.includes('\\'))) return;
  const path = windows ? win32 : posix;
  const absolute = windows ? value.replaceAll('/', '\\') : value;
  // Require canonical components. Folding case can conflate distinct roots.
  if (path.normalize(absolute) !== absolute) return;
  return absolute.length > path.parse(absolute).root.length && absolute.endsWith(path.sep)
    ? absolute.slice(0, -1) : absolute;
}

function components(value, pattern) {
  if (!clean(value, pattern ? 256 : 1024) || /[\\:]/.test(value)) return;
  const parts = value.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return;
    if (pattern && (/[?[\]{}]/.test(part) || (part !== '**' && part.includes('**')))) return;
  }
  return parts;
}

// Validate saved presets with exactly the same glob language and bounds as
// launcher rules, even when no file has changed yet.
export function verificationFilters(include, timeoutMs) {
  if (!Array.isArray(include) || !include.length || include.length > 16 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) return;
  const filters = [];
  for (const glob of include) {
    const parts = components(glob, true);
    if (!parts) return;
    filters.push(parts);
  }
  return filters;
}

// A single star consumes part of one component. Keep only the latest star
// as a retry point, so alternating literals and stars never branch recursively.
function segment(pattern, name) {
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < name.length) {
    if (pattern[i] === '*') {
      star = i++;
      retry = j;
    } else if (pattern[i] === name[j]) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++retry;
    } else return false;
  }
  return i === pattern.length || (i === pattern.length - 1 && pattern[i] === '*');
}

function matches(pattern, file) {
  // reachable[n] means the pattern so far matched exactly n components.
  // ** carries forward the zero-component match and every longer prefix.
  const reachable = new Uint8Array(file.length + 1);
  reachable[0] = 1;
  for (const part of pattern) {
    if (part === '**') {
      for (let i = 1; i <= file.length; i++) reachable[i] |= reachable[i - 1];
    } else {
      for (let i = file.length; i > 0; i--)
        reachable[i] = reachable[i - 1] && segment(part, file[i - 1]);
      reachable[0] = 0;
    }
  }
  return !!reachable[file.length];
}

export function verificationPlan(raw, root, files) {
  if (typeof raw !== 'string' || !raw || raw.length > 16384 ||
      !Array.isArray(files) || !files.length || files.length > 64) return [];
  let config;
  try { config = JSON.parse(raw); } catch { return []; }
  const scope = workspace(root);
  if (!scope || !record(config, ['root', 'rules']) || workspace(config.root) !== scope ||
      !Array.isArray(config.rules) || config.rules.length > 32) return [];

  const paths = [];
  let size = 0;
  for (const file of files) {
    const parts = components(file, false);
    if (!parts) return [];
    paths.push(parts);
    size += file.length;
  }
  const selected = new Map(), timeouts = new Map();
  let budget = 8_000_000, keys = 2;
  for (const rule of config.rules) {
    if (!record(rule, ['include', 'command', 'timeoutMs'])) return [];
    const { include, command, timeoutMs = 15000 } = rule;
    const filters = verificationFilters(include, timeoutMs);
    if (!filters || !clean(command, 2048) || !command.trim() ||
        (timeouts.has(command) && timeouts.get(command) !== timeoutMs)) return [];
    timeouts.set(command, timeoutMs);
    keys += Object.keys(rule).length;
    for (const [index, parts] of filters.entries()) {
      budget -= size * include[index].length;
      if (budget < 0) return [];
      if (paths.some(file => matches(parts, file))) selected.set(command, timeoutMs);
      // Overflow disables the entire plan. Never run an arbitrary first three.
      if (selected.size > 3) return [];
    }
  }
  // JSON.parse silently overwrites duplicate keys. On valid JSON, colons
  // outside string literals count all original keys, including escaped names.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1 !== keys) return [];
  return Array.from(selected, ([command, timeoutMs]) => ({ command, timeoutMs }));
}

// Parse only complete runner records. Bare "N passed" is indistinguishable
// from prose. Jest and Vitest print a total, pytest frames its timed summary.
function runnerCounts(line) {
  const jest = /^Tests:\s+(\d.*),\s+(\d{1,9}) total$/.exec(line);
  const vitest = /^Tests\s+(\d.*) \((\d{1,9})\)$/.exec(line);
  const pytest = /^=+ (\d.*) in \d+(?:\.\d+)?s =+$/.exec(line);
  const summary = jest ?? vitest ?? pytest;
  if (!summary) return;
  const fields = new Map();
  for (const part of summary[1].split(vitest ? ' | ' : ', ')) {
    const item = /^(\d{1,9}) (passed|failed|skipped|todo|pending|deselected|xfailed|xpassed)$/.exec(part);
    if (!item || fields.has(item[2])) return;
    fields.set(item[2], Number(item[1]));
  }
  const passed = fields.get('passed') ?? 0, failed = fields.get('failed') ?? 0;
  const total = [...fields.values()].reduce((a, b) => a + b, 0);
  if (!pytest && total !== Number(summary[2])) return;
  return { passed, failed, total };
}

const denied = /the command did not run|permission denied|access is denied|^\[sandbox:.*(?:denied|blocked)|constrained[ -]?language|in this language mode/i;
const failure = /^(?:not ok\b|FAIL(?:ED|URES?)?\b|[✖✗×]|\w*Error\b|InvalidOperation\b|Exception:|Fatal:|panic:|npm (?:ERR!|error\b)|test result: FAILED\b)|\b[1-9]\d* (?:failed|failures?|errors?)\b|\[(?:exit code: -?[1-9]|killed by signal:|stopped:)/i;
const incomplete = /\b(?:skip(?:ped)?|todo|pending|cancelled|deselected|xfailed|xpassed)\b|no tests (?:found|ran|collected)|\[(?:output truncated|still running after)|full formatted result stored at:|omitted \d+ bytes/i;

export function verificationOutcome({ text, exitCode, blocked, timedOut, truncated } = {}) {
  if (blocked) return { status: 'blocked' };
  if (timedOut) return { status: 'timeout' };
  let failed = Number.isInteger(exitCode) && exitCode !== 0;
  if (typeof text !== 'string' || text.length > 1_048_576)
    return { status: failed ? 'failed' : 'unknown' };

  let counts, prefix, ambiguous = false;
  const node = new Map();
  for (const raw of text.split(/[\r\n]/)) {
    const line = raw.replace(/\x1b\[[0-9;]{0,64}m/g, '').trim();
    if (!line) continue;
    // Test names can include words like "skipped" or "permission denied".
    if (/^(?:ok \d+\b|[✔✓] )/.test(line) && !/#\s*(?:skip|todo)\b/i.test(line)) continue;
    if (denied.test(line)) return { status: 'blocked' };
    if (/^Agent job peak .*, exit -?[1-9]\d*\s*$/i.test(line)) failed=true;
    if (line.startsWith('[timed out')) return { status: 'timeout' };
    if (failure.test(line)) failed = true;
    if (line.length > 4096 || line.includes('\x1b')) {
      ambiguous = true;
      continue;
    }

    const metric = /^(#|ℹ)\s+(tests|pass|fail|cancelled|skipped|todo)\s+(\d{1,9})$/.exec(line);
    if (metric) {
      const [, mark, name, value] = metric;
      if ((prefix && prefix !== mark) || node.has(name)) ambiguous = true;
      prefix = mark;
      node.set(name, Number(value));
      if (name === 'fail' && Number(value)) failed = true;
      if (['cancelled', 'skipped', 'todo'].includes(name) && Number(value)) ambiguous = true;
      continue;
    }
    const summary = runnerCounts(line);
    if (summary) {
      if (counts) ambiguous = true;
      counts = summary;
      if (counts.failed) failed = true;
    } else if (incomplete.test(line) || /^(?:[#ℹ] (?:tests|pass|fail)\b|Tests:?\s+\d)/.test(line)) {
      ambiguous = true;
    }
  }
  if (node.size) {
    if (counts) ambiguous = true;
    counts = { passed: node.get('pass'), failed: node.get('fail'), total: node.get('tests') };
  }
  if (truncated || ambiguous || !counts || !counts.total ||
      counts.passed + counts.failed !== counts.total)
    return { status: failed ? 'failed' : 'unknown' };
  if (counts.failed) return { status: 'failed', passed: counts.passed, failed: counts.failed };
  if (failed) return { status: 'failed' };
  if (exitCode !== 0) return { status: 'unknown' };
  return { status: 'passed', passed: counts.passed, failed: 0 };
}
