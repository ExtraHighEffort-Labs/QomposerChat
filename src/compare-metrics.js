import { channel } from 'node:diagnostics_channel';
import { reviewDiff } from './review-diff.js';

const fields = channel('orbit-code.usage-fields');
const count = value => Number.isSafeInteger(value) && value >= 0;
const add = (a, b) => count(a) && count(b) && count(a + b) ? a + b : null;

// Observe a single native session, even when the performance panel is off.
// The host supplies appended assistant messages and the actual attempt count.
export function compareUsage(sessionId) {
  let inputTokens = 0, outputTokens = 0, messages = 0, observed, result;
  const presence = event => {
    if (event?.sessionId === sessionId)
      observed = { input: event.input === true, output: event.output === true };
  };
  fields.subscribe(presence);
  return {
    message(data) {
      if (result) return;
      messages++;
      const usage = data?.usage;
      // Native translation supplies zero defaults even when both fields
      // were absent. Presence from the wire disambiguates explicit zeros.
      const empty = !observed && usage?.inputTokens === 0 && usage.outputTokens === 0 &&
        !usage.cacheReadTokens && !usage.cacheWriteTokens;
      const input = add(add(usage?.inputTokens, usage?.cacheReadTokens ?? 0), usage?.cacheWriteTokens ?? 0);
      inputTokens = add(inputTokens, empty || observed?.input === false ? null : input);
      outputTokens = add(outputTokens, empty || observed?.output === false ? null : usage?.outputTokens);
      observed = undefined;
    },
    finish(attempts) {
      if (!result) {
        fields.unsubscribe(presence);
        // Discarded attempts have no committed assistant message. A partial
        // sum would understate usage for the stage.
        result = messages > 0 && messages === attempts && !observed
          ? { inputTokens, outputTokens } : { inputTokens: null, outputTokens: null };
      }
      return { ...result };
    },
  };
}

export function compareDiff(before, after, files) {
  const unknown = { added: null, removed: null };
  if (!(before instanceof Map) || !(after instanceof Map) || !Array.isArray(files) || files.length > 16)
    return unknown;
  // Bound decoding too. An absent key denotes a nonexistent file, while
  // an unavailable capture is never equivalent to an empty file.
  let remaining = 2 * 1024 * 1024;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  function read(snapshot, file) {
    if (!snapshot.has(file)) return null;
    const bytes = snapshot.get(file);
    if (!Buffer.isBuffer(bytes) || (remaining -= bytes.length) < 0 || bytes.includes(0))
      throw Error('Unavailable comparison text');
    return decoder.decode(bytes);
  }
  try {
    const changes = [];
    for (const file of files) {
      const left = read(before, file), right = read(after, file);
      if (left === null && right === null) return unknown;
      if (left !== right) changes.push({ file, before: left, after: right });
    }
    // Share the reviewer's row, line length, edit distance and time limits.
    // No hunk, path or source text leaves this function.
    const { added, removed } = reviewDiff(changes);
    return { added, removed };
  } catch {
    return unknown;
  }
}

const issues = {
  correctness: 'correctness', regression: 'regressions', coverage: 'test coverage',
  performance: 'performance', security: 'security', maintainability: 'maintainability',
  scope: 'scope', other: 'other concerns',
};
const reasons = {
  fewer_issues: 'Fewer unresolved review issues.',
  simpler: 'Simpler implementation.',
  smaller_diff: 'Smaller change.',
  better_tests: 'Stronger test coverage.',
  lower_usage: 'Lower usage.',
  maintainability: 'Easier to maintain.',
  performance: 'Better expected performance.',
  closer_fit: 'Closer fit to the assignment.',
};

// Both reply formats are flat objects. Each colon outside a JSON string
// must correspond to one distinct key, including escaped key spellings.
function reply(text) {
  if (typeof text !== 'string' || text.length > 8192) return;
  let value;
  try { value = JSON.parse(text); } catch { return; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  if (text.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1 !== Object.keys(value).length) return;
  return value;
}

// Prose stays in the native session. Render only locally authored labels,
// in a stable order, and never interpret an unreadable review as clean.
export function reviewSummary(text) {
  const report = reply(text);
  const fallback = 'Open the reviewer session to inspect the findings.';
  if (!report || !Array.isArray(report.issues) || report.issues.length > Object.keys(issues).length ||
      Object.keys(report).some(key => key !== 'issues' && key !== 'details') ||
      (Object.hasOwn(report, 'details') && typeof report.details !== 'string')) return fallback;
  const labels = Object.keys(issues).filter(code => report.issues.includes(code)).map(code => issues[code]);
  if (labels.length !== report.issues.length) return fallback;
  return labels.length ? 'Reviewer flagged ' + labels.join(', ') + '.' : 'No unresolved issues reported.';
}

export function parseRecommendation(text, ids) {
  const report = reply(text);
  if (!report || Object.keys(report).length !== 2 || !Object.hasOwn(report, 'recommended') ||
      !Object.hasOwn(report, 'reason')) return {};
  const { recommended, reason } = report;
  if (typeof recommended !== 'string' || !/^[a-d]$/.test(recommended) ||
      !Array.isArray(ids) || !ids.includes(recommended) ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 500 ||
      !reason.isWellFormed() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)) return {};
  return { recommended, reason: Object.hasOwn(reasons, reason) ? reasons[reason]
    : 'Open the judge session for the rationale.' };
}
