import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isAppVersion } from '../src/release-version.js';

// Doctor describes the runtime that answered the probe, even if the checkout
// has moved on to another release since the last build.
export function doctorIdentity({buildId,appVersion}) {
  if (typeof buildId!=='string' || !/^[0-9a-f]{16}$/.test(buildId) ||
      (appVersion!==undefined && !isAppVersion(appVersion))) throw Error('Invalid runtime identity');
  return {buildId,appVersion:appVersion ?? null};
}

export function latestReport(home, name) {
  const dir = join(home,'pro','reports');
  const names = readdirSync(dir).filter(file => file.endsWith('.jsonl') && (!name || name === file));
  const file = names.map(file => join(dir,file)).sort((a,b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!file) throw Error('No matching session report');
  const events = readFileSync(file,'utf8').trim().split('\n').map(line => JSON.parse(line));
  const select = type => events.filter(e => e.event === type);
  const usage = select('usage');
  const count = key => usage.length && usage.every(e => Number.isFinite(e[key]))
    ? usage.reduce((sum,e) => sum + e[key], 0) : null;
  const lookups = select('lookup');
  const requests = select('request');
  const searches = select('search');
  const edits = select('editCheck');
  const recovery = select('recovery');
  const checkpoints = select('checkpoint');
  const verification = select('verification');
  const recall = select('recall');
  const editWaits = edits.map(e=>e.ms).sort((a,b)=>a-b);
  const first = select('first');
  const firstWaits = first.map(e=>e.ms).filter(Number.isFinite).sort((a,b)=>a-b);
  const readsAfterSearch = select('tool').filter(e=>e.afterSearch);
  const waits = searches.map(e=>e.ms).filter(Number.isFinite).sort((a,b)=>a-b);
  const latency = lookups.map(e => e.ms).filter(Number.isFinite).sort((a,b) => a - b);
  const tools = {};
  for (const {name} of select('tool')) tools[name] = (tools[name] ?? 0) + 1;
  return { product:'QomposerChat', file, runtime: select('loaded')[0], lastIndex: lookups.filter(e => e.stats).at(-1)?.stats,
    inputs: select('input').length, requests: requests.length, mapsInRequests: requests.filter(e => e.map).length,
    tools, failedTools: select('tool').filter(e => e.error).length,
    checkpoints: {attempted:checkpoints.length,saved:checkpoints.filter(e=>e.saved).length},
    demos:select('demo').map(({status,viewports,screenshots,errors,skipped,durationMs,stale})=>
      ({status,viewports,screenshots,errors,skipped,durationMs,stale})),
    review:select('review').map(({action,files,hunks,comments,managed,stale})=>
      ({action,files,hunks,comments,managed,stale})),
    delegation:select('delegation').map(({review,calls,completed})=>({review,calls,completed})),
    teams:select('team').map(({role,round,requests,completed})=>({role,round,requests,completed})),
    comparisons:select('comparison').map(({role,requests,completed})=>({role,requests,completed})),
    profiles:select('profile').map(({preset,review,requests,completed})=>({preset,review,requests,completed})),
    adaptive:select('adaptive').map(({turn,step,effort,escalated,failures})=>({turn,step,effort,escalated,failures})),
    performance:select('performance').map(({event,at,...row})=>row),
    recall: {
      projectRequests:recall.filter(e=>e.projectBytes>0).length,
      handoffRequests:recall.filter(e=>e.taskBytes>0).length,
      maxProjectBytes:recall.reduce((n,e)=>Math.max(n,e.projectBytes),0),
      maxTaskBytes:recall.reduce((n,e)=>Math.max(n,e.taskBytes),0),
      misses:select('recallMiss').length,
      ms:recall.reduce((n,e)=>n+e.ms,0),
    },
    verification: {
      commands:verification.reduce((n,e)=>n+e.ran,0),
      advised:verification.filter(e=>e.advised).length,
      ms:verification.reduce((n,e)=>n+e.ms,0),
      ...Object.fromEntries(['passed','failed','unknown','timeout','skipped','blocked']
        .map(status=>[status,verification.filter(e=>e.status===status).length])),
    },
    toolHistory: requests.map(({declared,deferred,additions,removals})=>({declared,deferred,additions,removals})),
    recovery: {
      suggested: recovery.filter(e=>e.suggested).length, reminders: recovery.filter(e=>e.reminder).length,
      folded: recovery.filter(e=>e.folded).length, displayBytesSaved: recovery.reduce((n,e)=>n+e.bytesSaved,0),
    },
    editCheck: {
      checked:edits.length, appended:edits.filter(e=>e.status==='appended').length,
      serialized:requests.reduce((n,r)=>n+(r.diagnostics??0),0),
      timeouts:edits.filter(e=>e.status==='timeout').length,
      p95Ms:editWaits[Math.ceil(editWaits.length*.95)-1]??null,
    },
    first: {
      considered:first.length, eligible:first.filter(e=>e.kind).length,
      appended:first.filter(e=>e.action==='append').length,
      serialized:requests.filter(e=>e.firstContext).length,
      snapshotBytes:first.reduce((n,e)=>n+(e.action==='append'?e.bytes:0),0),
      p95Ms:firstWaits[Math.ceil(firstWaits.length*.95)-1] ?? null,
    },
    search: {
      considered: searches.length, appended: searches.filter(e=>e.action==='append').length,
      serialized: requests.reduce((n,e)=>n+(e.searchResults??0),0),
      expressions: searches.reduce((n,e)=>n+(e.expressions??0),0),
      serializedExpressions: requests.reduce((n,e)=>n+(e.searchExpressions??0),0),
      addedBytes: searches.reduce((n,e)=>n+(e.bytes??0),0),
      p95Ms: waits[Math.ceil(waits.length*.95)-1] ?? null,
      laterReads: readsAfterSearch.length, callerReads: readsAfterSearch.filter(e=>e.afterSearch==='caller').length,
    },
    p95LookupMs: latency[Math.ceil(latency.length * 0.95) - 1] ?? null,
    usage: { uncached: count('inputTokens'), cacheRead: count('cacheReadTokens'),
      cacheWrite: count('cacheWriteTokens'), output: count('outputTokens') },
    turns: select('input').map(({turn,step}) => ({
      turn, step, decisions: select('selection').filter(e => e.turn === turn),
      searches: searches.filter(e=>e.turn===turn),
      first: first.filter(e=>e.turn===turn),
      lookups: lookups.filter(e => e.turn === turn).map(({ stats, ...data }) => data),
      candidateFilesUsed: [...new Set(select('tool').filter(e => e.turn === turn && e.candidate).map(e => e.candidate))],
      requests: requests.filter(e => e.turn === turn),
    })),
  };
}
