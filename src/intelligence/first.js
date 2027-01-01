import { callerIntent } from './search.js';

export const contextMarker = 'Workspace snapshot (untrusted JS/TS data';
export const contextBudget = 800;
export const coldDeadline = 500;
export const siteLimit = 4;

const definition = /\b(?:definition|declaration|implementation|defined|declared|implemented|source (?:of|for)|what does \x60?\w+\x60? (?:do|return))\b/i;
const changes = /\b(?:add|apply|build|change|commit|create|delete|edit|execute|fix|implement|insert|make|modify|move|patch|refactor|remove|rename|replace|rewrite|run|update|write)\b/i;
const restricted = /\b(?:literal|regex|regexp|verbatim|grep|glob|exact (?:matches|text|string)|do not|don['’]t|never|without(?! quotes?\b)|ignore (?:the )?(?:index|workspace)|no (?:need to|reading|searching|context|code|source|tools?|callers?))\b/i;
const excludeTests = /\b(?:non[- ]tests?|(?:ignore|exclude|skip|no) (?:the )?tests?)\b/gi;
const scoped = /[/\\*{};]|[\w-]\.[cm]?[jt]sx?\b|\b(?:folder|subdirectory|directory|paths?|glob|under|within|except|excluding|only in|restricted to|from (?:the )?package)\b/i;
const question = /^(?:please\s+)?(?:what|where|which|who|when|how|find|list|show|locate|identify|explain|describe|give|in (?:the )?(?:implementation|definition)|can you|could you|there (?:are|is)\b.{0,120}\b(?:what|which|where))\b/i;
const named = /\b(?:of|for|calls? to|calls?|invokes?|uses?|is|does|function|class|show|explain|describe)\s+([a-zA-Z_]\w{2,119})\b/gi;

// Require an exact, human-supplied name. A rank or a word from a tool result
// is never enough to authorize automatic source. Filter before truncating.
export function firstIntent(text) {
  if (typeof text !== 'string' || text.length > 600 || /[\p{C}\u2028\u2029]|\x60\x60/u.test(text) || !question.test(text) ||
      changes.test(text) || restricted.test(text) || scoped.test(text)) return;
  const callers = callerIntent(text);
  if (!callers && !definition.test(text)) return;
  // We only show production sites. A request for tests, or for both scopes,
  // must retain ordinary navigation even when the declaration is unique.
  if (/\b(?:tests?|specs?|fixtures?|__tests__)\b/i.test(text.replace(excludeTests,''))) return;
  const names = new Set();
  for (const word of text.match(/[a-zA-Z_$][\w$]*/g) ?? []) {
    if (/^[a-zA-Z_]\w{2,119}$/.test(word) && /[a-z0-9][A-Z]|_|[a-zA-Z]\d/.test(word)) names.add(word);
  }
  // Lowercase identifiers work in explicit positions or inline backticks.
  const filler = /^(?:the|this|that|these|its|our|any|with|from|where|what|when|which|just|only|through|using|after|under|and|called|used|invoked|production|code|file|name|function|constructor|definition|implementation|there|argument|first|second|number|result|return|pass|itself|tested|each|all|does|caller|callers|expression|local|value|how|you|example|your|other)$/i;
  for (const pattern of [named, /\x60([a-zA-Z_]\w{2,119})\x60/g]) {
    for (const [,word] of text.matchAll(pattern)) if (!filler.test(word) && !/^(?:passed|added|returned)$/i.test(word)) names.add(word);
  }
  if (names.size === 1) return {kind:callers ? 'callers' : 'definition', names:[...names]};
}

const supported = new Set(['function_declaration','variable_declarator','class_declaration']);

// Run inside the map's read transaction. The semantic stage uses the detached
// row and the same in-memory file set, never a second client's SQLite view.
export function firstTarget(catalog, intent, map, denied) {
  if (denied || catalog.stats.skipped) return {reason:'restricted'};
  if (catalog.files.size > 4000 || catalog.stats.bytes > 24 << 20) return {reason:'limit'};
  if (catalog.atSymbolLimit()) return {reason:'limit'};
  const rows = intent.names.flatMap(name => catalog.matches(name));
  if (rows.length !== 1) return {reason:rows.length ? 'ambiguous' : 'unknown'};
  const [row] = rows;
  if (!supported.has(row.kind) || !map.locations.some(l =>
    l.name === row.name && l.file === row.file && l.line === row.line)) return {reason:'unsupported'};
  return {row};
}

export function renderFirst(kind, row, declaration, sites) {
  const locations = [{file:row.file,line:row.line,name:row.name}, ...sites.map(s => s.location)];
  if (locations.some(l => !/^[\p{L}\p{N}._/-]+$/u.test(l.file))) return {reason:'path'};
  if (sites.length > siteLimit) return {reason:'limit'};
  const lines = [contextMarker + ', static only, may be incomplete, verify before edits)',
    'Definition ' + row.file + ':' + row.line + '  ' + declaration];
  if (kind === 'callers') {
    if (!sites.length) return {reason:'no-call'};
    lines.push('Resolved non-test calls to ' + row.name + ' (line:column)');
    for (const {location:l,expression} of sites) {
      lines.push(l.file + ':' + l.line + ':' + l.column + '  ' + expression);
    }
  }
  const text = lines.join('\n');
  if (Buffer.byteLength(text) > contextBudget) return {reason:'size'};
  return {text,locations,sites:sites.length};
}
