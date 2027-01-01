// Fold only recognizable output records. The caller keeps the canonical
// stdout/stderr, native exit markers and the original file behind each spill.
const ansi = /\x1b(?:\[[0-?]{0,64}[ -/]{0,8}[@-~]|[\]PX^_][^\x07\x1b\r\n]{0,256}(?:\x07|\x1b\\)|[(-+][0-~]|[=>78cDEHM])/g;
const warning = /\b(?:error|fail(?:ed|ure)?|panic|fatal|exception|traceback|warning|warn|denied|timeout|aborted|killed|not ok|invalidoperation|stderr|stack|assertionerror)\b|[✖✗×]/i;
const marker = /^\[(?:output truncated|exit code:|killed by signal:|stopped:|timed out|sandbox:|stderr\]|folded )/;
function progress(text) {
  if (text.length>240 || warning.test(text)) return false;
  return /^\s*\d{1,3}(?:\.\d+)?%\s*$/.test(text) ||
    (/^\s*(?:Downloading|Uploading|Fetching|Extracting|Unpacking|Resolving|Installing|Building|Compiling|Bundling|Copying|Progress)\b/i.test(text) &&
      /(?:\d{1,3}%|\b\d{1,7}\/\d{1,7}\b|[█▓░#=]{4})/.test(text));
}

function clean(raw) {
  if (marker.test(raw)) return raw;
  const plain=raw.replace(ansi,s=>/^\x1b\[(?:2K|[01]?G)$/.test(s)?'\r':'');
  if (!plain.includes('\r')) return plain;
  // A carriage return must not erase a previous failure or an unknown line.
  const frames=plain.split('\r').filter(s=>s.trim());
  return frames.filter((frame,i)=>i===frames.length-1 || !progress(frame)).join('\n');
}

function classify(lines,i) {
  const line=lines[i].text;
  if (line.length>512 || marker.test(line) || /#\s*(?:SKIP|TODO)\b/i.test(line)) return;
  const tap=/^(\s*)ok (\d{1,10})(?:\s+-.*)?$/.exec(line);
  if (tap) {
    let end=i+1;
    // Only consume small, complete, timing-only TAP metadata blocks.
    if (lines[end]?.text.trim()==='---') {
      end++;
      while (end<i+8 && /^\s+(?:duration_ms:\s*\d+(?:\.\d+)?|type:\s*['"]?(?:test|suite)['"]?)\s*$/.test(lines[end]?.text)) end++;
      if (lines[end]?.text.trim()!=='...') return;
      end++;
    }
    return {kind:'tap',indent:tap[1],id:Number(tap[2]),end};
  }
  const check=/^(\s*)[✓✔]\s+\S/.exec(line);
  if (check) return {kind:'tests',indent:check[1],end:i+1};
  if (/^PASS\s+\S*[./\\]\S+(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?$/.test(line))
    return {kind:'Jest suites',end:i+1};
  if (progress(line)) return {kind:'progress',end:i+1};
}

export function foldShell(text) {
  if (typeof text!=='string' || !text || text.length>2_000_000) return typeof text==='string'?text:'';
  const lines=[];
  for (const match of text.matchAll(/([^\n]*)(\n|$)/g)) {
    if (!match[0]) continue;
    const crlf=match[2] && match[1].endsWith('\r');
    const raw=crlf?match[1].slice(0,-1):match[1];
    const value=clean(raw);
    if (raw && !value) continue;
    lines.push({text:value,eol:crlf?'\r\n':match[2]});
    if (lines.length>50000) return text;
  }
  const out=[];
  let stderr=false;
  for (let i=0;i<lines.length;) {
    const line=lines[i];
    if (line.text==='[stderr]') stderr=true;
    const first=!stderr && classify(lines,i);
    if (!first) {
      out.push(line.text,line.eol);
      i++;
      continue;
    }
    let count=1, last=first;
    while (last.end<lines.length) {
      const next=classify(lines,last.end);
      if (!next || first.kind!==next.kind || first.indent!==next.indent ||
          (first.kind==='tap' && next.id!==last.id+1)) break;
      last=next;
      count++;
    }
    const group=lines.slice(i,last.end);
    const original=group.map(l=>l.text+l.eol).join('');
    const tail=group.at(-1);
    const replacement=first.kind==='progress' ?
      '[folded '+(count-1)+' progress lines]'+line.eol+tail.text+tail.eol :
      '[folded '+count+' passing '+(first.kind==='tap' ?
        'TAP tests: ok '+first.id+'..ok '+last.id : first.kind)+']'+tail.eol;
    out.push(count>=3 && replacement.length<original.length ? replacement : original);
    i=last.end;
  }
  return out.join('');
}
