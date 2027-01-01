// Run with node bench/agent-time-labels.js. Measures labels only, without React or a browser.
import assert from 'node:assert/strict';
import { timeLabel } from '../src/ui/sessions.js';

// Reference from 9c74488, kept independent of the implementation under test.
export function previousTimeLabel(value, now) {
  if (!Number.isFinite(value) || value <= 0) return '';
  const minutes = Math.max(0, Math.floor((now-value)/60000));
  if (minutes < 1) return 'Now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes/60) + 'h';
  return new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric'});
}

export const now = Date.UTC(2026,11,29,16);
export function timestamps(rows, mixed) {
  return Array.from({ length:rows }, (_,i) => {
    const days = mixed && i%10 !== 0 ? 1 + i%180 : 0;
    return now - days*86400000 - (i%1440)*60000;
  });
}

function measure(values, repeats, shared) {
  let chars = 0;
  const start = performance.now();
  for (let i=0; i<repeats; i++) {
    if (shared) {
      const formats = {};
      for (const value of values) chars += timeLabel(value,now,formats).length;
    } else {
      for (const value of values) chars += previousTimeLabel(value,now).length;
    }
  }
  return { chars, ms:(performance.now()-start)/repeats };
}

function compare(rows, mixed) {
  const values = timestamps(rows,mixed);
  const formats = {};
  assert.deepEqual(values.map(v => timeLabel(v,now,formats)), values.map(v => previousTimeLabel(v,now)));
  // Batch very short runs for timer resolution. Every list gets a fresh formatter.
  const repeats = Math.ceil((mixed ? 100 : 100000)/rows);
  measure(values,repeats,false);
  measure(values,repeats,true);
  const before = [], after = [];
  for (let i=0; i<9; i++) {
    const first = measure(values,repeats,i%2 === 1);
    const second = measure(values,repeats,i%2 === 0);
    assert.equal(first.chars,second.chars);
    before.push(i%2 ? second.ms : first.ms);
    after.push(i%2 ? first.ms : second.ms);
  }
  const median = values => values.toSorted((a,b) => a-b)[4];
  return { rows, historical:values.filter(v => now-v >= 86400000).length, repeats,
    medianMs:{ before:median(before), after:median(after) }, samplesMs:{ before, after } };
}

if (import.meta.main) {
  const { locale, timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  const results = [10,1000,20000].flatMap(rows => [compare(rows,false), compare(rows,true)]);
  console.log(JSON.stringify({ node:process.version, icu:process.versions.icu, locale, timeZone, results },null,2));
}
