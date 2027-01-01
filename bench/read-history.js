// Optional argument: a pre-change copy of src/repeated-reads.ts saved as .mts.
// Each sample gets fresh wire messages. Time only compaction, excluding JSON I/O.
// --expose-gc adds heap samples and CPU for growing 256-turn histories.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { compactRepeatedReads } from '../src/repeated-reads.ts';

const versions = { current: compactRepeatedReads };
if (process.argv[2]) versions.baseline = (await import(pathToFileURL(process.argv[2]))).compactRepeatedReads;
const item = n => 'item_' + String(n).padStart(4, '0');
const dense = Array.from({ length: 512 }, () => 'a,');
const code = Array.from({ length: 96 }, (_, i) => `export const ${item(i)} = ${10000 + i}; // constant`);
const long = Array.from({ length: 500 }, (_, i) => `export const value${i} = computeValue(${i});`);

function history(kind, count, lines) {
  const rows = lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
  const messages = [];
  for (let i = 0; i < count; i++) {
    const read = kind !== 'other' && (kind !== 'mixed' || i % 3 !== 1);
    let file = lines === long ? i + 4 : i;
    if (kind === 'repeated' || (kind === 'oneRepeat' && i === count - 1)) file = 0;
    if (kind === 'rotating' || (kind === 'mixed' && i % 3 === 0)) file = i % 4;
    const file_path = lines === long ? `src/file${file}.ts` : `C:\\fixture\\${item(file)}.ts`;
    const text = read ? `<path>${file_path}</path>\n<type>file</type>\n<content>\n${rows}\n\n(End of file - total ${lines.length} lines)\n</content>` : 'Found 1 match';
    const id = 'call-' + i;
    const name = read ? 'read' : 'grep';
    const input = read ? { file_path } : { pattern: 'value' };
    messages.push(
      { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: [{ type: 'text', text }] }] },
    );
  }
  return JSON.stringify(messages);
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

function heapDelta(input, compact) {
  const wire = JSON.parse(input);
  global.gc();
  const initial = process.memoryUsage().heapUsed;
  compact(wire, true);
  return process.memoryUsage().heapUsed - initial;
}

function growing(input, compact) {
  const wire = JSON.parse(input);
  // Only tool_result.content is replaced. Give every prefix fresh result
  // objects while sharing the same read strings as a growing conversation.
  const prefixes = Array.from({ length: wire.length / 2 }, (_, i) =>
    wire.slice(0, 2 * (i + 1)).map(m => m.role === 'user' ? { ...m, content: [{ ...m.content[0] }] } : m));
  global.gc();
  const cpu = process.threadCpuUsage();
  const start = performance.now();
  for (const prefix of prefixes) compact(prefix, true);
  const wallMs = performance.now() - start;
  const usage = process.threadCpuUsage(cpu);
  return { wallMs, cpuMs: (usage.user + usage.system) / 1000 };
}

const samples = 30;
const names = Object.keys(versions);
console.log(process.version, 'compaction ms per history,', samples, 'samples each');
for (const [kind, count, lines] of [
  ['repeated', 96, long], ['mixed', 96, long], ['unique', 96, long], ['other', 1200, long],
  ['dense', 256, dense], ['oneRepeat', 256, dense], ['code', 256, code], ['rotating', 256, code],
]) {
  const input = history(kind, count, lines);
  for (const across of [false, true]) {
    const outputs = names.map(name => {
      const wire = JSON.parse(input);
      versions[name](wire, across);
      return JSON.stringify(wire);
    });
    assert(outputs.every(output => output === outputs[0]), `${kind} across=${across} differs`);
    if (across) console.log(kind, 'bytes saved', Buffer.byteLength(input) - Buffer.byteLength(outputs[0]));
  }
  const times = Object.fromEntries(names.map(name => [name, []]));
  for (let i = -8; i < samples; i++) {
    for (const name of i % 2 ? names.toReversed() : names) {
      const wire = JSON.parse(input);
      const start = performance.now();
      versions[name](wire, true);
      const elapsed = performance.now() - start;
      if (i >= 0) times[name].push(elapsed);
    }
  }
  for (const name of names) {
    const sorted = times[name].sort((a, b) => a - b);
    console.log(kind, name, 'median', median(sorted).toFixed(3), 'p90', sorted[Math.ceil(samples * 0.9) - 1].toFixed(3));
  }
  if (!global.gc || count !== 256) continue;
  const stats = Object.fromEntries(names.map(name => [name, []]));
  for (let i = 0; i < 5; i++) {
    for (const name of i % 2 ? names.toReversed() : names) {
      const heapBytes = heapDelta(input, versions[name]);
      stats[name].push({ heapBytes, ...growing(input, versions[name]) });
    }
  }
  for (const [name, runs] of Object.entries(stats)) {
    // Thread CPU can round short batches to zero on Windows. Sum five runs.
    console.log(kind, name, 'median heap delta bytes', median(runs.map(r => r.heapBytes)),
      'median growing ms', median(runs.map(r => r.wallMs)).toFixed(3),
      '5 growing runs thread CPU ms', runs.reduce((n, r) => n + r.cpuMs, 0).toFixed(3));
  }
}
if (versions.baseline) console.log('Identical serialized output for both read modes on all histories.');
