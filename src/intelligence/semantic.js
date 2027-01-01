import ts from 'typescript';
import { renderFirst, siteLimit } from './first.js';

const prefix = '/workspace/';
const testPath = /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|[./])(?:spec|test)[.]/i;
const fits = catalog => catalog.files.size <= 4000 && catalog.stats.bytes <= 24 << 20;

// Work in the virtual namespace only. Even a path that would leave the
// workspace and re-enter it through a similarly named directory is rejected.
function localPath(root, path) {
  if (typeof path !== 'string' || !path || path.length > 512 || path.startsWith('/') ||
      /[\\:\p{C}]/u.test(path)) return;
  const parts = root.split('/').filter(Boolean);
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length === 1) return;
      parts.pop();
    } else parts.push(part);
  }
  return '/' + parts.join('/');
}

function aliasConfig(file, raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536) return;
  const config = JSON.parse(raw);
  // JSON.parse silently keeps the last duplicate. Inspect keys before using
  // a mapping, without invoking TypeScript's disk-based config loader.
  function unique(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const keys = node.properties.map(p => p.name.text);
      if (new Set(keys).size !== keys.length) throw Error('duplicate config key');
    }
    ts.forEachChild(node, unique);
  }
  const source = ts.parseJsonText(file, raw);
  if (source.parseDiagnostics.length) return;
  unique(source);
  const options = config?.compilerOptions;
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      'extends' in config || 'plugins' in options) return;
  const scope = file.slice(0, file.lastIndexOf('/'));
  const base = 'baseUrl' in options ? localPath(scope, options.baseUrl) : scope;
  if (!base || base.includes('*')) return;
  const paths = 'paths' in options ? options.paths : {};
  if (!paths || typeof paths !== 'object' || Array.isArray(paths) || Object.keys(paths).length > 128) return;
  const exact = new Map(), patterns = [];
  for (const [pattern, targets] of Object.entries(paths)) {
    if (!pattern || pattern.length > 512 || /^(?:\.|\/)|[\\:\p{C}]/u.test(pattern) ||
        !Array.isArray(targets) || targets.length !== 1) return;
    const [start, end, extra] = pattern.split('*');
    const target = targets[0];
    if (extra !== undefined || !localPath(base, target) || target.split('*').length > 2) return;
    if (end !== undefined) patterns.push({start, end, target});
    else if (target.includes('*')) return;
    else exact.set(pattern, target);
  }
  return name => {
    if (!name || name.length > 512 || /[\\:*\p{C}]/u.test(name) ||
        name.split('/').some(p => !p || p === '.' || p === '..')) return;
    if (exact.has(name)) return localPath(base, exact.get(name));
    let best, tied = false;
    for (const rule of patterns) {
      if (!name.startsWith(rule.start) || !name.endsWith(rule.end) ||
          name.length < rule.start.length + rule.end.length) continue;
      if (!best || rule.start.length > best.start.length) {
        best = rule;
        tied = false;
      } else if (rule.start.length === best.start.length) tied = true;
    }
    if (tied) return;
    if (!best) return 'baseUrl' in options ? localPath(base, name) : undefined;
    const match = name.slice(best.start.length, name.length - best.end.length);
    return localPath(base, best.target.replace('*', () => match));
  };
}

function aliasResolver(configs, host) {
  const scopes = new Map();
  for (const [file, raw] of configs) {
    if (!/(?:^|\/)tsconfig\.json$/.test(file)) continue;
    const path = prefix + file;
    let resolve;
    try { resolve = aliasConfig(path, raw); } catch { /* Invalid scopes shadow parent aliases. */ }
    scopes.set(path.slice(0, path.lastIndexOf('/')), resolve);
  }
  return (imports, file, _, options) => {
    const parent = file.slice(0, file.lastIndexOf('/'));
    let dir = parent;
    while (dir && !scopes.has(dir)) dir = dir.slice(0, dir.lastIndexOf('/'));
    const resolve = scopes.get(dir);
    return imports.map(({text}) => {
      const path = /^\.{1,2}(?:\/|$)/.test(text) ? localPath(parent, text) : resolve?.(text);
      if (!path) return {resolvedModule: undefined};
      return ts.resolveModuleName(path, file, options, host);
    });
  };
}

// Never read an ambient tsconfig, compiler plugin, dependency tree or lib file.
// Every snapshot comes from the same permission-filtered catalog revision.
export function serviceFor(catalog) {
  const snapshots = new Map();
  const files = [...catalog.files.keys()].map(file => prefix + file);
  const host = {
    getCompilationSettings: () => ({
      allowJs: true, checkJs: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    }),
    getScriptFileNames: () => files,
    getScriptVersion: file => {
      const version = catalog.files.get(file.slice(prefix.length));
      return version ? version.stamp + ':' + version.hash : '';
    },
    getCurrentDirectory: () => prefix,
    getDefaultLibFileName: () => '/no-lib.d.ts',
    fileExists: path => path.startsWith(prefix) && catalog.files.has(path.slice(prefix.length)),
    readFile: path => host.fileExists(path) ? catalog.text(path.slice(prefix.length)) : undefined,
    getScriptSnapshot: path => {
      if (!host.fileExists(path)) return;
      // TypeScript may ask for every snapshot after an edit. Replace the
      // changed entries only, using the same version the program observes.
      const version = host.getScriptVersion(path);
      const cached = snapshots.get(path);
      if (cached?.version === version) return cached.snapshot;
      const snapshot = ts.ScriptSnapshot.fromString(host.readFile(path));
      snapshots.set(path, {version,snapshot});
      return snapshot;
    },
  };
  if (catalog.configs?.size) {
    host.useCaseSensitiveFileNames = () => true;
    host.resolveModuleNameLiterals = aliasResolver(catalog.configs, host);
  }
  return ts.createLanguageService(host);
}

export function prepare(catalog) {
  if (!fits(catalog) || !catalog.files.size) return;
  catalog.semantic ??= serviceFor(catalog);
  // Bind the approved snapshot now. Otherwise the first search pays the
  // whole project's binding cost inside its 150 ms deadline.
  catalog.semantic.getProgram()?.getTypeChecker();
}

function definition(service, row) {
  const file = prefix + row.file;
  const program = service.getProgram();
  const source = program.getSourceFile(file);
  const position = source.getPositionOfLineAndCharacter(row.line - 1, row.column);
  return {file,program,source,position};
}

function* referencesOf(service, {file,program,position}) {
  for (const group of service.findReferences(file, position) ?? []) {
    for (const ref of group.references) {
      if (ref.isDefinition || !ref.fileName.startsWith(prefix)) continue;
      const at = ref.textSpan.start;
      const dest = program.getSourceFile(ref.fileName);
      const token = ts.getTokenAtPosition(dest, at);
      if (!token) continue;
      let expr = token;
      while (ts.isPropertyAccessExpression(expr.parent) && expr.parent.name === expr) expr = expr.parent;
      const parent = expr.parent;
      const call = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === expr
        ? parent : undefined;
      yield {file:ref.fileName.slice(prefix.length),line:dest.getLineAndCharacterOfPosition(at).line+1,
        test:testPath.test(ref.fileName),call,token};
    }
  }
}

// Use the syntax node's source span, never the surrounding statement. Keep
// quoted data, comments, patterns and function bodies out of this preview.
// For unsupported code we can still show the verified location and alias.
function previewCall(node) {
  const source = node.getSourceFile();
  const start = node.getStart(source);
  if (node.end-start > 512) return;
  const raw = source.text.slice(start,node.end);
  if (/["'/\\\x60{};\u2028\u2029]|=>/.test(raw)) return;
  const text = raw.replace(/[ \t]*\r?\n[ \t\r\n]*/g,' ');
  if (/\p{C}/u.test(text) || Buffer.byteLength(text)>160) return;
  return text;
}

// Show the declared signature only, except for questions specifically about
// an implementation. Never slice through a statement or a string literal.
function previewDeclaration(token, implementation) {
  const node = token.parent, source = token.getSourceFile();
  if (node.name !== token || !ts.isSourceFile(node.parent) &&
      !(ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) &&
        ts.isVariableStatement(node.parent.parent) && ts.isSourceFile(node.parent.parent.parent))) return;
  if (ts.isClassDeclaration(node)) return 'class ' + token.text;
  const fn = ts.isVariableDeclaration(node) ? node.initializer : node;
  if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body) return;
  const start = node.getStart(source);
  const end = implementation ? fn.body.end : fn.body.getStart(source);
  if (end - start > 512) return;
  if (implementation && ts.isBlock(fn.body)) {
    const list = fn.body.statements;
    if (list.length !== 1 || !ts.isReturnStatement(list[0]) || !list[0].expression) return;
  }
  const raw = source.text.slice(start,end);
  if (/["'/\\\x60\u2028\u2029]/.test(raw)) return;
  if (implementation) {
    const body = ts.isBlock(fn.body) ? fn.body.statements[0].expression : fn.body;
    if (/[{};]|=>/.test(body.getText(source))) return;
  }
  const text = raw.replace(/[ \t]*\r?\n[ \t\r\n]*/g,' ').trim();
  if (/\p{C}/u.test(text) || Buffer.byteLength(text)>200) return;
  return text;
}

function resolvesTo(checker, token, declaration) {
  let binding = checker.getSymbolAtLocation(token);
  if (binding?.flags & ts.SymbolFlags.Alias) {
    if (checker.getTypeOnlyAliasDeclaration(binding)) return false;
    binding = checker.getAliasedSymbol(binding);
  }
  return binding?.declarations?.length === 1 && binding.declarations[0] === declaration;
}

export function firstEvidence(catalog, kind, row) {
  if (testPath.test(row.file)) return {reason:'test'};
  const service = catalog.semantic ??= serviceFor(catalog);
  const def = definition(service,row);
  if (def.program.getSourceFiles().some(f => f.parseDiagnostics.length)) return {reason:'invalid'};
  const checker = def.program.getTypeChecker();
  const token = ts.getTokenAtPosition(def.source,def.position);
  if (!ts.isIdentifier(token) || token.text !== row.name || token.getStart() !== def.position ||
      !resolvesTo(checker,token,token.parent)) return {reason:'invalid'};
  const declaration = previewDeclaration(token, kind === 'definition');
  if (!declaration) return {reason:'unsupported'};
  const sites = new Map();
  if (kind === 'callers') for (const ref of referencesOf(service,def)) {
    if (!ref.call || ref.test || !ts.isIdentifier(ref.token) || !resolvesTo(checker,ref.token,token.parent)) continue;
    if (ts.isClassDeclaration(token.parent) && !ts.isNewExpression(ref.call)) continue;
    // A property access may resolve to the exported function even when its
    // namespace import was type-only and cannot produce a runtime caller.
    let base = ref.call.expression;
    while (ts.isPropertyAccessExpression(base)) base = base.expression;
    if (!ts.isIdentifier(base)) continue;
    const binding = checker.getSymbolAtLocation(base);
    if (binding?.flags & ts.SymbolFlags.Alias && checker.getTypeOnlyAliasDeclaration(binding)) continue;
    const source = ref.call.getSourceFile();
    const start = ref.call.getStart(source);
    const {line,character} = source.getLineAndCharacterOfPosition(start);
    const expression = previewCall(ref.call);
    if (!expression) return {reason:'unsafe'};
    const location = {file:ref.file,line:line+1,column:character+1,name:ref.token.text};
    sites.set(ref.file+':'+start,{location,expression});
    if (sites.size > siteLimit) return {reason:'limit'};
  }
  const ordered = [...sites.values()].sort(({location:a},{location:b}) =>
    a.file.localeCompare(b.file) || a.line-b.line || a.column-b.column);
  return renderFirst(kind,row,declaration,ordered);
}

// Search consumes structured call sites, never a parsed or truncated tool
// rendering. Recheck the exact TypeScript binding, even for renamed imports.
export function searchCallers(catalog, {symbol,hits,visible,scoped,withExpressions}) {
  const skip = reason => ({text:'',locations:[],reason});
  if (!fits(catalog)) return skip('limit');
  const rows = catalog.matches(symbol);
  if (rows.length !== 1) return skip(rows.length ? 'ambiguous' : 'unknown');
  const row = rows[0];
  if (!hits.some(h=>h.file===row.file && h.line===row.line)) return skip('definition-outside');
  const sources = new Map();
  for (const hit of hits) {
    if (!catalog.files.has(hit.file)) return skip('unindexed');
    if (!sources.has(hit.file)) sources.set(hit.file,catalog.text(hit.file).split(/\r?\n/));
    if (sources.get(hit.file)[hit.line-1] !== hit.source) return skip('changed');
  }
  const service = catalog.semantic ??= serviceFor(catalog);
  const def = definition(service,row);
  const checker = def.program.getTypeChecker();
  const declaration = ts.getTokenAtPosition(def.source,def.position);
  if (declaration.text !== symbol || def.source.parseDiagnostics.length) return skip('invalid');
  const seen = new Set(visible), locations = [];
  // Only locations are eligible for diagnostics. Keep code out of them.
  const expressions = withExpressions ? new Map() : undefined;
  for (const ref of referencesOf(service,def)) {
    const {file,line,token} = ref;
    if (!ref.call || ref.test || seen.has(file+':'+line) || (scoped && !sources.has(file))) continue;
    if (!ts.isIdentifier(token) || !/^[\w$]{1,120}$/.test(token.text) ||
        token.getSourceFile().parseDiagnostics.length || /[\p{C}\u2028\u2029]/u.test(file)) continue;
    let binding = checker.getSymbolAtLocation(token);
    if (binding?.flags & ts.SymbolFlags.Alias) binding = checker.getAliasedSymbol(binding);
    if (binding?.declarations?.length !== 1 || binding.declarations[0] !== declaration.parent) continue;
    seen.add(file+':'+line);
    locations.push({file,line,name:token.text});
    if (expressions && locations.length <= 4) {
      const text = previewCall(ref.call);
      if (text) expressions.set(file+':'+line,text);
    }
    if (locations.length === 5) break; // four visible sites plus an omission sentinel
  }
  if (!locations.length) return skip('nothing-new');
  catalog.verify(hits);
  return {text:'',locations,expressions};
}

function evidence(service, row, sources) {
  const def = definition(service,row);
  const {file,program,source,position} = def;
  const location = (path, start) => path.slice(prefix.length) + ':' +
    (program.getSourceFile(path).getLineAndCharacterOfPosition(start).line + 1);
  const callers = new Set(), tests = new Set(), dependencies = new Set(), references = new Set();
  const unresolved = new Set();
  for (const ref of referencesOf(service,def)) {
    sources.add(ref.file);
    const group = ref.call ? (ref.test ? tests : callers) : references;
    group.add(ref.file+':'+ref.line);
  }
  const declaration = ts.getTokenAtPosition(source, position)?.parent;
  function visit(node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : '(dynamic)';
      const defs = ts.isIdentifier(callee) ? service.getDefinitionAtPosition(file, callee.getStart(source)) : [];
      const known = defs?.filter(d => d.fileName.startsWith(prefix)) ?? [];
      if (known.length === 1) {
        sources.add(known[0].fileName.slice(prefix.length));
        dependencies.add(name + ' ' + location(known[0].fileName, known[0].textSpan.start));
      }
      else unresolved.add(name);
    }
    ts.forEachChild(node, visit);
  }
  if (declaration) visit(declaration);
  const type = service.getQuickInfoAtPosition(file, position);
  return { callers, tests, dependencies, references, unresolved, types: new Set([ts.displayPartsToString(type?.displayParts)]) };
}

export function describe(catalog, { symbol, file, include, budget }, sources = new Set()) {
  const matches = catalog.matches(symbol, file?.replaceAll('\\', '/').replace(/^\.\//,''));
  const locations = matches.map(({ file, name, line }) => ({ file, name, line, reason: 'identifier' }));
  if (matches.length !== 1) {
    const text = matches.length ? 'Ambiguous symbol. Choose a file or use read at a location.\n' +
      matches.map(row => row.file + ':' + row.line + ' ' + row.kind).join('\n') :
      'No indexed definition. Try explore_codebase or grep.';
    return { text, locations };
  }
  const row = matches[0];
  const requested = new Set(include ?? ['types', 'callers', 'dependencies', 'tests', 'references', 'implementation']);
  let text = row.file + ':' + row.line + ' ' + row.kind + ' ' + symbol +
    '\nStatic evidence only. Dynamic references may be missing.';
  if ([...requested].some(k => k !== 'implementation')) {
    if (fits(catalog)) {
      catalog.semantic ??= serviceFor(catalog);
      const facts = evidence(catalog.semantic, row, sources);
      if (requested.has('types')) for (const path of catalog.files.keys()) sources.add(path);
      for (const key of ['types', 'callers', 'dependencies', 'tests', 'references', 'unresolved']) {
        if (!requested.has(key) && !(key === 'unresolved' && requested.has('dependencies') && facts[key].size)) continue;
        const lines = [...facts[key]].sort();
        text += '\n' + key + ' — ' + (lines.slice(0, 12).join(', ') || 'none resolved') +
          (lines.length > 12 ? ' (+' + (lines.length - 12) + ' omitted)' : '');
      }
    } else text += '\nReference analysis skipped at the project size limit. Use grep to check callers.';
  }
  if (requested.has('implementation') && Buffer.byteLength(text) < budget) {
    text += '\nSource (untrusted)\n' + catalog.text(row.file).slice(row.start, row.end);
  }
  return { text, locations };
}
