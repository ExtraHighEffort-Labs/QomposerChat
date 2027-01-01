import { createHash } from 'node:crypto';

// Keep every model-facing string independent of untrusted tool output.
const guidance = {
  blocked: 'Access is blocked again. Stop here and report the restriction and what remains unverified.',
  timeout: 'The check timed out again. Identify the last completed stage and isolate the slow or waiting step.',
  prerequisite: 'A prerequisite is still missing. Check the project setup and available tools or dependencies. Report any missing requirement.',
  path: 'The path still fails. Check the working directory and locate the target in the approved workspace before editing.',
  assertion: 'The same assertion still fails. Compare expected and actual values and trace the first divergence back to its caller.',
  syntax: 'The syntax error persists. Inspect the first parser diagnostic and the preceding delimiters before changing behavior.',
  type: 'The type error persists. Compare the failing use with the declaration and check argument and return types.',
  other: 'The same error persists. Isolate the first failing step and check a different assumption before making another edit.',
};

// Match the diagnostic, not its invocation, stack coordinates or elapsed time.
function normalize(line) {
  return line.replace(/:\d+(?::\d+)?\b|\(\d+,\s*\d+\)|\b(?:line|column)\s+\d+\b/gi,'')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|seconds?)\b/gi,'')
    .replace(/^not ok\s+\d+\b/i,'not ok').replace(/\s+/g,' ').trim();
}

function diagnostic(text,exitCode,blocked,timedOut) {
  if (blocked) return ['blocked',''];
  if (timedOut) return ['timeout',''];
  if (!Number.isInteger(exitCode) || exitCode===0) return;
  const sample=typeof text!=='string' ? '' : text.length<=16384 ? text :
    text.slice(0,8192)+'\n'+text.slice(-8192);
  const clean=sample.replace(/\x1b\[[0-9;]{0,64}m/g,'');
  let fallback, testName;
  for (const raw of clean.split(/[\r\n]+/)) {
    const line=raw.slice(0,512).trim();
    if (!line || /^(?:ok \d+\b|PASS\s|[✓✔]\s)/.test(line)) continue;
    if (/\b(?:EACCES|EPERM|permission denied|access (?:is )?denied|operation not permitted|blocked by (?:policy|sandbox)|sandbox denied)\b/i.test(line))
      return ['blocked',''];
    if (/^(?:not ok\b|[✖×]\s)/i.test(line)) {
      if (testName) break;
      testName=line;
      continue;
    }
    if (/\bcannot find module ['"](?:\.\.?[/\\]|\/|[a-z]:[/\\])/i.test(line))
      return ['path',line];
    if (/\b(?:command not found|is not recognized|no module named|cannot find (?:module|package)|module_not_found|modulenotfounderror|missing script|spawn \S+ ENOENT|TS2307)\b/i.test(line))
      return ['prerequisite',line];
    if (/\b(?:ENOENT|no such file or directory|cannot find (?:the )?path|file not found|directorynotfoundexception|filenotfounderror|pathnotfound)\b/i.test(line))
      return ['path',line];
    if (/\b(?:syntax ?error|parse error|parsererror|unexpected token|TS1\d{3})\b/i.test(line))
      return ['syntax',line];
    if (/\b(?:type ?error|TS\d{4,5}|is not assignable to type)\b/i.test(line))
      return ['type',line];
    if (/\b(?:assertion(?:error| failed|:)|err_assertion|expected .+ (?:to|but|received|got|actual)\b)/i.test(line))
      return ['assertion',testName || line];
    if (/^(?:error:|fatal:|fail(?:ed)?\s)\s*\S/i.test(line)) fallback??=['other',line];
  }
  if (testName) return ['assertion',testName];
  if (exitCode===127) return ['prerequisite',''];
  return fallback;
}

// One mutable object per agent turn. Only completed checks belong here.
// Commands deliberately do not participate in diagnostic identity.
export function failureAdvice(state,{text,exitCode,blocked,timedOut}) {
  if (exitCode===0 && !blocked && !timedOut) {
    delete state.recent;
    return;
  }
  const match=diagnostic(text,exitCode,blocked,timedOut);
  if (!match) return;
  const [kind,line]=match;
  const key=createHash('sha256').update(kind+'\0'+normalize(line)).digest('hex');
  const recent=state.recent??=[];
  const previous=recent.findLast(item=>item.key===key);
  if (recent.length===8) recent.shift();
  recent.push({key,advised:!!previous});
  if (previous && !previous.advised) return '[Failure recovery] '+guidance[kind];
}
