const counts = ['requests','inputTokens','outputTokens','cachedTokens','tools','repeatedTools','failedEdits','escalations'];
const categories = {
  model:['flash','pro','mixed','other'],
  effort:['off','low','high','max','mixed',null],
  firstCheck:['passed','failed',null],
  outcome:['completed','failed','cancelled','other'],
};

// Keep only measured fields. Never carry arbitrary host strings into the view.
function readTurn(row) {
  if (!row || typeof row !== 'object') return null;
  const turn = {};
  for (const [key,allowed] of Object.entries(categories)) {
    if (!allowed.includes(row[key])) return null;
    turn[key] = row[key];
  }
  for (const key of [...counts,'endedAt','elapsedMs','verifiedMs']) {
    const value = row[key];
    if (value !== null && (!Number.isFinite(value) || value < 0 ||
        (!key.endsWith('Ms') && !Number.isSafeInteger(value)))) return null;
    turn[key] = value;
  }
  if (turn.endedAt > 8.64e15) return null;
  if (turn.inputTokens !== null && turn.cachedTokens > turn.inputTokens) return null;
  return turn;
}

function total(rows,key) {
  const values = rows.map(row=>row[key]).filter(value=>value !== null);
  return {value:values.length ? values.reduce((sum,n)=>sum+n,0) : null, samples:values.length};
}

function median(rows,key) {
  const values = rows.map(row=>row[key]).filter(value=>value !== null).sort((a,b)=>a-b);
  const samples = values.length;
  const middle = Math.floor(samples/2);
  return {samples,value:!samples ? null : samples%2 ? values[middle] : (values[middle-1]+values[middle])/2};
}

function breakdown(rows,key) {
  return categories[key].map(value=>({value,samples:rows.filter(row=>row[key]===value).length}))
    .filter(group=>group.samples);
}

export function performanceView(data) {
  if (typeof data?.adaptive !== 'boolean' || typeof data.escalate !== 'boolean' ||
      !Array.isArray(data.turns) || data.turns.length > 100) return null;
  const turns = data.turns.map(readTurn);
  if (turns.includes(null)) return null;

  // Cache hits are a subset of input. Only paired measurements with a
  // positive denominator contribute, weighted by the input token count.
  const paired = turns.filter(row=>row.inputTokens > 0 && row.cachedTokens !== null);
  const cached = total(paired,'cachedTokens').value;
  const input = total(paired,'inputTokens').value;
  const checked = turns.filter(row=>row.firstCheck !== null);
  const passed = checked.filter(row=>row.firstCheck==='passed').length;
  return {
    adaptive:data.adaptive, escalate:data.escalate, turns,
    verified:median(turns,'verifiedMs'), elapsed:median(turns,'elapsedMs'),
    firstCheck:{value:checked.length ? passed/checked.length : null, passed, samples:checked.length},
    cache:{value:input ? cached/input : null, cached, input, samples:paired.length},
    totals:Object.fromEntries(counts.map(key=>[key,total(turns,key)])),
    models:breakdown(turns,'model'), efforts:breakdown(turns,'effort'),
  };
}

export function duration(ms) {
  if (ms === null) return '—';
  if (ms > 0 && ms < 1) return '<1 ms';
  if (ms < 1000) return Math.round(ms)+' ms';
  if (ms < 59950) return (ms/1000).toFixed(1)+' s';
  const seconds = Math.round(ms/1000);
  return Math.floor(seconds/60)+'m '+seconds%60+'s';
}

export function percent(ratio) {
  if (ratio === null) return '—';
  if (ratio > 0 && ratio < .001) return '<0.1%';
  if (ratio < 1 && ratio > .999) return '>99.9%';
  return Math.round(ratio*1000)/10+'%';
}
