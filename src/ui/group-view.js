import { appearance } from './studio-state.js';

export const rolePresets = ['Frontend', 'Backend', 'Reviewer', 'Research', 'Tester'];

const handlePattern = /^[a-z](?:[a-z0-9_-]{0,30}[a-z0-9])?$/i;
const lower = (value) => String(value ?? '').toLowerCase();

// A generated handle is a routing address, not a replacement for the chat
// title. Keep the title local to the owner UI, outside shared member records.
export function groupDesk(row, member) {
  if (!member) return row;
  const chatTitle = row.title === 'Untitled agent' ? undefined : row.title;
  const title = member.name === member.handle && chatTitle ? chatTitle : member.name;
  return { ...row, title, chatTitle, handle: member.handle };
}

// The live session row wins. The group snapshot covers sessions that the
// index leaves out, such as a new agent without a message.
export function roster(members, items) {
  const rows = new Map(items.map((row, index) => [row.id, { row, index }]));
  return members.map((member) => {
    const { row, index = -1 } = rows.get(member.sessionId) ?? {};
    const state = row && row.state !== 'unknown' ? row.state : (member.status ?? 'unknown');
    return { member, row, index, state };
  });
}

export function rosterSummary(entries) {
  let active = 0, waiting = 0, failed = 0;
  for (const { state } of entries) {
    const { pose } = appearance(state);
    if (pose === 0) active++;
    else if (pose === 1) waiting++;
    else if (pose === 3) failed++;
  }
  const text = [entries.length + (entries.length === 1 ? ' agent' : ' agents')];
  if (active) text.push(active + ' active');
  if (waiting) text.push(waiting + (waiting === 1 ? ' needs you' : ' need you'));
  if (failed) text.push(failed + ' failed');
  return text.join(' · ');
}

export function findModel(models, { provider, model }) {
  return model ? models.find((item) => item.model === model && item.provider === provider) : undefined;
}

export function memberModel(models, member) {
  return findModel(models, member)?.label ?? member.model ?? 'Default model';
}

// Only a token that starts a word is a mention, so emails and package names
// never open the suggestions.
export function mentionQuery(text, caret) {
  const match = /(?:^|[\s([{"'“‘*~,;!?>—–])@([a-z0-9_-]{0,32})$/i.exec(text.slice(0, caret));
  if (!match) return null;
  const start = caret - match[1].length - 1;
  const tail = /^[a-z0-9_-]*/i.exec(text.slice(caret))[0];
  return { start, end: caret + tail.length, query: match[1] };
}

// Handles that start with the query come first. @all stays last, so an early
// Enter reaches one agent instead of everyone.
export function mentionOptions(members, query, byId) {
  const wanted = lower(query);
  const starts = [], contains = [];
  for (const member of members) {
    if (lower(member.handle).startsWith(wanted)) starts.push(member);
    else if ([member.name, member.role, byId?.get(member.sessionId)?.row?.chatTitle]
      .some((value) => lower(value).includes(wanted))) contains.push(member);
  }
  const options = [...starts, ...contains].map((member) => ({ handle: member.handle, member }));
  if (members.length && 'all'.startsWith(wanted)) options.push({ handle: 'all' });
  return options;
}

export function insertMention(text, { start, end }, handle) {
  const rest = text.slice(end);
  const before = text.slice(0, start) + '@' + handle;
  const gap = /^\s/.test(rest) ? '' : ' ';
  return { text: before + gap + rest, caret: before.length + 1 };
}

// Split display text into strings and known mentions. An unknown @word stays
// plain text rather than looking like an agent.
export function splitMentions(text, members) {
  const known = new Map(members.map((member) => [lower(member.handle), member]));
  const parts = [];
  let last = 0;
  const pattern = /(?<![\p{L}\p{N}_@./\\-])@([a-z][a-z0-9_-]*)(?![a-z0-9_-]|[/\\]|\.[\p{L}\p{N}])/giu;
  for (const match of text.matchAll(pattern)) {
    const handle = match[1].replace(/[_-]+$/, '');
    const member = known.get(lower(handle));
    if (!member && lower(handle) !== 'all') continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(member ? { handle: member.handle, member } : { handle: 'all' });
    last = match.index + 1 + handle.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

// Parse web links before mentions and before collapsing long messages.
// A shortened label must never change the destination the user opens.
const webLink = /\[([^\[\]\r\n]{1,512})\]\((https?:\/\/(?:[^\s<>()"`]|\([^\s<>()"`]*\))+?)\)|<(https?:\/\/[^\s<>"`]+)>|(?<![\p{L}\p{N}])https?:\/\/[^\s<>"`]+/giu;

function bareDestination(value) {
  // Keep balanced parentheses in paths and brackets around IPv6 hosts.
  const pairs = {')':'(', ']':'[', '}':'{'};
  const balance = {'(':0, '[':0, '{':0};
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (Object.hasOwn(balance,c)) balance[c]++;
    else if (pairs[c] && --balance[pairs[c]] < 0) {
      value = value.slice(0,i);
      break;
    }
  }
  return value.replace(/[.,!?:;*'’”。，！？…]+$/u,'');
}

export function groupWords(text, members, limit = text.length) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(webLink)) {
    let start = match.index;
    if (start >= limit) break;
    const [, label, named, angle] = match;
    const destination = named ?? angle ?? bareDestination(match[0]);
    if (!/^https?:\/\/[^/?#]/i.test(destination) || /[\\\p{Cc}\p{Cf}]|\[redacted\]/u.test(destination)) continue;
    let url;
    try { url = new URL(destination); } catch { continue; }
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) continue;
    let end = start + (named || angle ? match[0].length : destination.length);
    for (const marker of ['**','*','`']) {
      if (start - last >= marker.length && text.startsWith(marker,start-marker.length) && text.startsWith(marker,end)) {
        start -= marker.length;
        end += marker.length;
        break;
      }
    }
    if (start > last) parts.push(...splitMentions(text.slice(last,start),members));
    parts.push({href:url.href,label:(label?.trim() || destination).slice(0,limit-start)});
    last = end;
  }
  if (last < limit) parts.push(...splitMentions(text.slice(last,limit),members));
  if (limit < text.length) parts.push('…');
  return parts;
}

export function handleProblem(value, members, sessionId) {
  const handle = value.trim().replace(/^@/, '');
  if (!handle) return 'Enter a handle.';
  if (lower(handle) === 'all') return '@all is reserved for the whole group.';
  if (['system','you'].includes(lower(handle))) return 'This handle is reserved.';
  if (!handlePattern.test(handle))
    return 'Start with a letter and end with a letter or number. Use up to 32 letters, numbers, - or _.';
  if (members.some((member) => member.sessionId !== sessionId && lower(member.handle) === lower(handle)))
    return '@' + handle + ' is already in this project.';
  return '';
}

// Unused optional fields are null. An effort only applies to a chosen model.
export function memberInput(draft) {
  const handle = draft.handle.trim().replace(/^@/, '');
  return {
    handle,
    name: draft.name.trim() || handle,
    role: draft.role.trim() || null,
    provider: draft.provider || null,
    model: draft.model || null,
    effort: (draft.model && draft.effort) || null,
  };
}

const problems = {
  invalid: 'Check the details and try again.',
  duplicate_handle: 'That handle is already in this project. Choose another.',
  no_members: 'No one was available to receive this message. Your draft is still here.',
  routing_changed: 'The recipients changed. Check the To label before sending again.',
  unknown_mention: 'A mentioned agent is not in this group. Check the handle.',
  busy: 'The group is busy. Wait for it to finish or stop it first.',
  unavailable: 'The group is unavailable right now. Try again shortly.',
  forbidden: 'This account cannot change the group.',
  stale: 'The group just changed. Check it and try again.',
  relay_limit: 'The agents reached their handoff limit. Send a new message to continue.',
  delivery_failed: 'An agent could not be reached. Check the chat before sending again.',
  invalid_model: 'That model or effort is not available. Choose another.',
};

// Codes are public but still not copy. Unknown ones get the caller's fallback.
export function groupProblem(error, fallback) {
  const code = typeof error === 'string' ? error : error?.code;
  return Object.hasOwn(problems, code) ? problems[code] : fallback;
}
