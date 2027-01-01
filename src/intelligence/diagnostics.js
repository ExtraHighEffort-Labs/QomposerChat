import ts from 'typescript';
import { prepare, serviceFor } from './semantic.js';

export const diagnosticsMarker = 'Post-edit diagnostics';
const prefix = '/workspace/';
const skip = reason => ({text:'', locations:[], reason});
// The virtual project has no ambient libraries. In particular, missing
// globals, external modules and built-in methods are unreliable signals.
// Never forward compiler messages. They can contain literals and source.
const labels = new Map([
  [1192,'missing default export'], [2613,'missing default export'],
  [2305,'missing export'], [2459,'missing export'], [2460,'missing export'],
  [2306,'no longer a module'],
  [2614,'missing export'], [2724,'missing export'],
  [2322,'incompatible type'], [2741,'missing required property'],
  [2345,'argument type mismatch'], [2349,'not callable'], [2351,'not constructable'],
  [2554,'argument count mismatch'], [2555,'argument count mismatch'],
  [2575,'no matching overload'], [2769,'no matching overload'],
]);

// Follow resolved imports and re-exports, independent of local spellings.
// Removing the last export can erase the binding in the current program.
function affected(old, current, paths) {
  const consumers = new Map();
  for (const program of [old,current]) {
    const checker = program.getTypeChecker();
    for (const source of program.getSourceFiles()) {
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
        if (!statement.moduleSpecifier) continue;
        const target = checker.getSymbolAtLocation(statement.moduleSpecifier)?.valueDeclaration;
        if (!target || !ts.isSourceFile(target)) continue;
        if (!consumers.has(target.fileName)) consumers.set(target.fileName, new Set());
        consumers.get(target.fileName).add(source.fileName);
      }
    }
  }
  const files = new Set(paths);
  for (const file of files) {
    for (const consumer of consumers.get(file) ?? []) files.add(consumer);
    if (files.size > 64) return;
  }
  return files;
}

// Match complete lines so a newly inserted declaration sharing the first
// few tokens with the old one cannot steal its diagnostic. Inside a
// replaced region an old error can move arbitrarily.
// Withhold its code in that file rather than guessing which site is new.
function introduced(before, after, oldErrors, newErrors) {
  if (!oldErrors.length) return newErrors;
  const lines = source => source.text.split(/\r\n|[\r\n\u2028\u2029]/);
  const prior = lines(before), next = lines(after);
  let head = 0, tail = 0;
  const end = Math.min(prior.length,next.length);
  while (head < end && prior[head] === next[head]) head++;
  while (tail < end-head && prior.at(-1-tail) === next.at(-1-tail)) tail++;
  const existing = new Set(), ambiguous = new Set();
  for (const {start,code} of oldErrors) {
    const {line,character} = before.getLineAndCharacterOfPosition(start);
    if (line < head) existing.add([code,line,character].join(':'));
    else if (line >= prior.length-tail) existing.add([code,line + next.length-prior.length,character].join(':'));
    else ambiguous.add(code);
  }
  return newErrors.filter(({code,start}) => {
    const {line,character} = after.getLineAndCharacterOfPosition(start);
    return !ambiguous.has(code) && !existing.has([code,line,character].join(':'));
  });
}

function compare(old, current, paths) {
  const files = affected(old, current, paths);
  if (!files) return skip('limit');
  const locations = [];
  let text = diagnosticsMarker + ' (untrusted, partial JS/TS check)';
  // A parse error can turn a valid export into a missing one. Withhold
  // semantic fallout until the changed modules parse on both sides.
  const syntaxOnly = paths.some(path => current.getSourceFile(path).parseDiagnostics.length ||
    old.getSourceFile(path)?.parseDiagnostics.length);
  for (const path of syntaxOnly ? paths : files) {
    const file = path.slice(prefix.length);
    const before = old.getSourceFile(path), after = current.getSourceFile(path);
    if (!syntaxOnly && (after.parseDiagnostics.length || before?.parseDiagnostics.length)) continue;
    const errors = (program,source) => !source ? [] : (syntaxOnly
      ? program.getSyntacticDiagnostics(source) : program.getSemanticDiagnostics(source))
      .filter(d => d.file === source && d.start !== undefined && d.category === ts.DiagnosticCategory.Error &&
        (syntaxOnly || labels.has(d.code)));
    const next = errors(current,after);
    if (!next.length) continue;
    const previous = errors(old,before);
    for (const {start,code} of introduced(before,after,previous,next)) {
      if (!/^[\p{L}\p{N}._/-]+$/u.test(file)) return skip('path');
      const {line,character} = after.getLineAndCharacterOfPosition(start);
      const row = '\n' + file + ':' + (line+1) + ':' + (character+1) + ' TS' + code + ' ' +
        (syntaxOnly ? 'syntax error' : labels.get(code));
      if (Buffer.byteLength(text + row) > 512) return locations.length ? {text,locations} : skip('size');
      text += row;
      locations.push({file,line:line+1,column:character+1,code});
      if (locations.length === 4) return {text,locations};
    }
  }
  return locations.length ? {text,locations} : skip('nothing-new');
}

// The caller verifies permission, the full disk snapshot and creation status.
// Overlay only native preimages. Keep the warm current service untouched.
export function compareDiagnostics(catalog, changes) {
  if (catalog.stats.skipped) return skip('restricted');
  if (changes.length > 8 || catalog.files.size > 2048 || catalog.stats.bytes > 8 << 20) return skip('limit');
  const files = new Map(catalog.files), originals = new Map(), paths = [];
  for (const {file,before,after} of changes) {
    if (!files.has(file) || originals.has(file) || typeof after !== 'string' ||
        (before !== null && typeof before !== 'string')) return skip('baseline');
    if (before !== null && Buffer.byteLength(before) > 524288) return skip('limit');
    originals.set(file,before);
    if (before === after) continue;
    paths.push(prefix + file);
    if (before === null) files.delete(file);
    else files.set(file,{hash:'before-' + files.get(file).hash});
  }
  if (!paths.length) return skip('nothing-new');
  prepare(catalog);
  const current = catalog.semantic.getProgram();
  for (const {file,after} of changes) {
    if (current.getSourceFile(prefix + file)?.text.replaceAll('\r\n','\n') !== after.replaceAll('\r\n','\n')) return skip('changed');
  }
  // Share immutable texts, never TS nodes or compiler state, across checks.
  const baseline = serviceFor({...catalog, files,
    text:file => originals.get(file) ?? current.getSourceFile(prefix + file).text});
  try { return compare(baseline.getProgram(),current,paths); }
  finally { baseline.dispose(); }
}
