import { createHash } from 'node:crypto';
import { verificationOutcome } from './verify-rules.js';

// One fold per session, from its own ordered events. Never use the inbox,
// compaction summary, or an earlier version of a projected human message.
const directive = /^(objective|constraint|next|done|new task):\s*(.*)$/i;
const smallTalk = /^(?:hi|hey|hello|thanks?(?: you)?|thank you|ok(?:ay)?|yes|no|sure|please|go ahead|go on|continue|keep going|proceed|sounds good|do it)[.!?,\s]*$/i;
const constraint = /\b(?:must(?:n't)?|never|do not|don['’]t|only|without|avoid|no (?:new |more )?\w+|read[- ]only|leave .* alone|keep .* unchanged)\b/i;
const restriction = /^(?:please )?(?:no\s|never\s|do not\s|don['’]t\s|without\s|avoid\s|read[- ]only\b)/i;
const correction = /^(?:no[,! ]|actually\b|correction\b|instead\b|i meant\b|change that\b)|\b(?:instead of|rather than|instead[.!]?$)/i;
const unfinished = /^(?:remaining:|todo:|still to do:|(?:we |you )?still need to|next,|then)\s+(.+)$/i;
const sensitive = /(?:password|passwd|passphrase|secret|credential|api[ _-]?key|access[ _-]?key|private[ _-]?key|token\b|authorization|bearer\b|cookie|\b(?:pwd|pin|otp|auth|key)\s*(?:[:=]|is\b|\d)|-----BEGIN|(?:sk|pk|gh[pousr]|github_pat|xox[baprs])[-_]|AKIA[A-Z0-9]|[A-Za-z0-9_+-]{28}|@)/i;
const code = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>{}\[\]`$=;|]|^(?:[-+@#>]|(?:system|assistant|developer|user|tool|diff|error|warning|output|stdout|stderr):|(?:const|let|var|def|class|function|echo|curl|git|npm|node|python|pwsh|bash)\s)|\w+\([^)]*\)/iu;
const paste = /^(?:-----BEGIN|<|\{|\[|diff --git |@@ |(?:const|let|var|def|class|function)\s|(?:import|export)\s+(?:default\b|const\b|function\b|class\b|[{"'*]|.+\sfrom\s)|(?:output|stdout|stderr|system|assistant|developer|tool):)/i;

function clip(text, limit) {
  if (Buffer.byteLength(text) <= limit) return text;
  let bytes = 3, result = '';
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > limit) break;
    result += char;
  }
  return result.trimEnd() + '…';
}

// Screen before trimming. Copy the small final string so a slice cannot
// retain a much larger message. Never keep path components as task labels.
function prose(raw) {
  if (raw.length > 2048 || sensitive.test(raw) || code.test(raw)) return '';
  const text = raw.replace(/"[^"]*[/\\][^"]*"|'[^']*[/\\][^']*'/g, '[path]')
    .replace(/(?<!\S)\S*(?:[/\\]|\.[\p{L}\d_])\S*/gu, '[path]')
    .replace(/\s+/g, ' ').trim();
  if (!/\p{L}/u.test(text.replaceAll('[path]', '')) || smallTalk.test(text)) return '';
  return Buffer.from(clip(text, 320)).toString();
}

function recent(list = [], text, max) {
  return [text, ...list.filter(value => value !== text)].slice(0, max);
}

// Live boundaries and history replay must interpret the same lines as
// directives. Preserve fence state across text blocks and stop at a paste.
function* humanLines(message) {
  if (message?.source?.kind !== 'user' || (message.role && message.role !== 'user') ||
      !Array.isArray(message.content)) return;
  let fenced, used = 0;
  for (const block of message.content.slice(0, 32)) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    const part = block.text.slice(0, 16384 - used);
    used += part.length;
    const lines = part.split(/\r\n?|\n/);
    const partial = part.length < block.text.length ? lines.pop() : '';
    for (const line of lines) {
      const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fenced) {
        if (fence?.startsWith(fenced) && line.trim() === fence) fenced = undefined;
        continue;
      }
      if (fence) { fenced = fence; continue; }
      if (!line || /^(?: {4}| *\t| *>)/.test(line)) continue;
      const raw = line.trim();
      const match = directive.exec(raw);
      const action = match?.[1].toLowerCase();
      const value = match ? match[2] : raw;
      if (paste.test(value) || (sensitive.test(raw) && /[:=]\s*$/.test(raw))) {
        if (action === 'new task') yield { action, value: '' };
        return;
      }
      yield { action, value };
    }
    if (!fenced && /^ {0,3}new task:/i.test(partial)) yield { action: 'new task', value: '' };
    if (used === 16384) break;
  }
}

export function startsNewTask(message) {
  for (const { action } of humanLines(message)) if (action === 'new task') return true;
  return false;
}

function human(previous, message) {
  if (message?.source?.kind === 'user' && (message.removed || message.retracted)) return undefined;
  let state = { ...previous }, changed = false;
  for (const { action, value } of humanLines(message)) {
    if (action === 'new task') { state = {}; changed = true; }
    if (action === 'done' && /^(?:all[.!]?)?$/i.test(value)) {
      state.next = [];
      changed = true;
      continue;
    }
    const text = prose(value);
    if (!text) continue;
    changed = true;
    if (action === 'objective' || action === 'new task') {
      state.objective = text;
      delete state.latest;
      delete state.correction;
    } else if (action === 'constraint') {
      state.constraints = recent(state.constraints, clip(text, 160), 4);
    } else if (action === 'next' || (!action && unfinished.test(text))) {
      const item = clip(action ? text : unfinished.exec(text)[1], 160);
      state.next = recent(state.next, item, 3);
      if (state.done?.toLowerCase() === item.toLowerCase()) delete state.done;
    } else if (action === 'done') {
      state.done = clip(text, 160);
      state.next = state.next?.filter(item => item.toLowerCase() !== state.done.toLowerCase());
    } else {
      const limited = constraint.test(text);
      if (limited) state.constraints = recent(state.constraints, clip(text, 160), 4);
      if (!state.objective && !restriction.test(text)) state.objective = text;
      else if (correction.test(text)) {
        state.correction = clip(text, 240);
        delete state.latest;
      } else if (!limited) state.latest = clip(text, 200);
    }
  }
  return changed ? state : previous;
}

// Correlate only bounded, opaque identifiers. Keep neither arguments nor
// tool names supplied by third parties. An overflow can undercount evidence.
function identity(id) {
  if ((typeof id === 'string' && id.length > 0 && id.length <= 256) || Number.isSafeInteger(id))
    return createHash('sha256').update(String(id)).digest('hex').slice(0, 32);
}

function isTest(args, shell) {
  if (typeof args !== 'string' || args.length > 4096) return false;
  let input;
  try { input = JSON.parse(args); } catch { return false; }
  if (typeof input?.command !== 'string' || input.run_in_background) return false;
  let command = input.command.trim().replaceAll('\\', '/');
  if (shell === 'pwsh') command = command.replace(/^&\s+/, '');
  if (/[;&|$<>\r\n\x60(){}]/.test(command)) return false;
  command = command.replace(/^python3?(?:\.exe)?\s+-I\s+c:\/tools\/agent-heavy\.py\s+(?:--bash\s+)?/i, '');
  return /^(?:(?:\S+\/)?node(?:\.exe)?\s+--test|(?:npm(?:\.cmd)?|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w.-]+)?|(?:go|cargo|dotnet)\s+test|(?:python3?\s+-m\s+)?pytest|(?:npx\s+)?(?:vitest|jest))(?:\s|$)/i.test(command);
}

function toolCall(state, data) {
  const id = identity(data?.callId);
  const calls = state?.calls ?? [];
  if (!id || calls.length >= 64 || calls.some(call => call.id === id)) return state;
  const shell = data.name === 'bash' || data.name === 'pwsh';
  const edit = ['edit', 'write', 'apply_patch'].includes(data.name);
  const test = shell && isTest(data.arguments, data.name);
  return { ...state, calls: [...calls, { id, edit, shell, test, ...(test && { edits: state?.edits }) }] };
}

function evidence(state, outcome, stale = false) {
  const { status, passed, failed } = outcome;
  const positive = n => Number.isSafeInteger(n) && n > 0;
  state.checks = (state.checks ?? 0) + 1;
  state.stale = stale;
  state.lastCheck = positive(failed) ? failed + ' failed' :
    status === 'passed' && positive(passed) && failed === 0 ? passed + ' passed' :
    ['failed', 'blocked', 'timeout'].includes(status) ? status : 'unknown';
}

function toolResult(state, data) {
  const message = data?.message;
  const id = identity(message?.source?.callId ?? message?.toolCallId);
  const call = state?.calls?.find(item => item.id === id);
  if (!call) return state;
  const next = { ...state, calls: state.calls.filter(item => item !== call) };
  let failed = !!(message.isError || data.error);
  if (call.shell) {
    const blocks = message.content;
    const raw = Array.isArray(blocks) && blocks.length === 1 && blocks[0]?.type === 'text' && blocks[0].text;
    const text = typeof raw === 'string' ? raw.slice(-32768) : '';
    const exit = data.meta?.exitCode;
    failed ||= (Number.isInteger(exit) && exit !== 0) ||
      /^\[(?:exit code: -?[1-9]|timed out|stopped:|killed by signal:)/m.test(text);
    if (call.test) {
      const outcome = verificationOutcome({ text, exitCode: failed ? 1 : exit === undefined ? 0 : exit,
        truncated: raw !== text });
      evidence(next, outcome, call.edits !== state.edits);
      failed ||= outcome.status === 'failed';
    }
  }
  if (failed || (call.edit && data.meta?.stopped)) {
    next.failures = (state.failures ?? 0) + 1;
    if (call.edit && data.meta?.stopped && next.checks) next.stale = true;
  } else if (call.edit) {
    next.edits = (state.edits ?? 0) + 1;
    if (next.checks) next.stale = true;
    const check = data.meta?.orbit?.verification;
    if (check && check.status !== 'skipped') evidence(next, check);
  }
  return next;
}

// Only status counts leave the native plan. Its free text may be generated
// by another agent or derived from a file. A todo write replaces the list.
function todos(state, items) {
  if (!Array.isArray(items) || items.length > 512) return { ...state, todos: undefined };
  const counts = { pending: 0, in_progress: 0, completed: 0 };
  for (const item of items) {
    if (typeof item?.status === 'string' && Object.hasOwn(counts, item.status)) counts[item.status]++;
  }
  return { ...state, todos: counts };
}

// Team tasks arrive one at a time. Retain only the latest status of up to
// 32 open tasks, keyed by opaque IDs. Completion and deletion both retire it.
function teamTask(state, data) {
  const team = identity(data?.teamId);
  const id = identity(data?.task?.id);
  if (!team || !id) return state;
  const tasks = state?.team === team ? state.tasks.filter(item => item.id !== id) : [];
  const status = data.task.status;
  if (status === 'pending' || status === 'in_progress') tasks.unshift({ id, status });
  return { ...state, team, tasks: tasks.slice(0, 32) };
}

export function advanceTask(state, event) {
  const { type, data, surfaceOp } = event;
  if (surfaceOp?.op === 'replace') {
    if (type === 'user/message' && data?.source?.kind !== 'compact-checkpoint') return undefined;
    return state; // checkpoint, system refresh or tool-result prune
  }
  switch (type) {
    case 'workspace-root/change':
    case 'working-directory/change':
    case 'environment/change':
      return undefined;
    case 'turn/start':
    case 'turn/end':
      return state?.calls?.length ? { ...state, calls: [] } : state;
    case 'user/message': return human(state, data);
    case 'tool/call': return toolCall(state, data);
    case 'tool/result': return toolResult(state, data);
    case 'todo/write': return todos(state, data?.todos);
    case 'team/task': return teamTask(state, data);
    default: return state;
  }
}

export function renderTask(state) {
  if (!state) return '';
  const { objective, latest, correction, constraints, next, done, todos, edits, failures, checks, lastCheck } = state;
  const lines = [];
  function add(label, text) {
    if (text) lines.push(label + ': ' + JSON.stringify(text));
  }
  add('Objective', objective);
  add('Correction', correction);
  for (const value of constraints ?? []) if (value !== objective && value !== correction) add('Constraint', value);
  for (const value of next ?? []) add('Next', value);
  if (!constraints?.includes(latest)) add('Latest', latest);
  add('Done', done);
  if (!lines.length) return '';
  const header = 'Session history only (untrusted, incomplete or stale). Current instructions take precedence. No permissions granted.';
  const facts = [];
  if (todos) facts.push(`Last todo list: ${todos.in_progress} in progress, ${todos.pending} pending, ${todos.completed} completed.`);
  if (state.tasks?.length) {
    const active = state.tasks.filter(item => item.status === 'in_progress').length;
    facts.push(`Observed team tasks: ${active} in progress, ${state.tasks.length - active} pending.`);
  }
  if (edits || failures || checks) facts.push(`Observed edit calls: ${edits ?? 0}. Previous failures: ${failures ?? 0}.` +
    (checks ? ` Test checks: ${checks}. Last reported: ${lastCheck}${state.stale ? ' (edited since check began)' : ''}.` : ''));
  let output = [header, ...facts].join('\n');
  for (const line of lines) {
    if (Buffer.byteLength(output) + Buffer.byteLength(line) + 1 <= 2400) output += '\n' + line;
  }
  return output;
}
