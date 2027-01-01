import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import test from 'node:test';
import { usageObserver } from '../src/adaptive-transport.js';
import { compareDiff, compareUsage, parseRecommendation, reviewSummary } from '../src/compare-metrics.js';

const unknownTokens = { inputTokens: null, outputTokens: null };
const unknownDiff = { added: null, removed: null };
const usage = { inputTokens: 10, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 4 };
const zero = { inputTokens: 0, outputTokens: 0 };

test('concurrent comparisons see their own wire fields, include cache buckets and dispose on finish', t => {
  const fields = channel('orbit-code.usage-fields');
  const subscribed = fields.hasSubscribers;
  const a = compareUsage('a'), b = compareUsage('b');
  t.after(() => { a.finish(0); b.finish(0); });
  usageObserver({ sessionId: 'a' })(zero);
  usageObserver({ sessionId: 'b' })({ inputTokens: 10 });
  usageObserver({ sessionId: 'unrelated' })({});
  b.message({ usage: { inputTokens: 10, outputTokens: 0 } });
  a.message({ usage: zero });
  const partial = b.finish(1);
  assert.deepEqual(partial, { inputTokens: 10, outputTokens: null });
  partial.inputTokens = 42;
  b.message({ usage });
  assert.deepEqual(b.finish(2), { inputTokens: 10, outputTokens: null });
  usageObserver({ sessionId: 'a' })(usage);
  a.message({ usage, message: { content: 'private' } });
  a.message({ usage });
  assert.deepEqual(a.finish(3), { inputTokens: 32, outputTokens: 6 });
  assert.equal(fields.hasSubscribers, subscribed);
});

test('missing wire counters stay unknown independently, and presence is consumed only once', () => {
  const a = compareUsage('a');
  usageObserver({ sessionId: 'a' })({ outputTokens: 3 });
  a.message({ usage: { ...usage, inputTokens: 0 } });
  a.message({ usage });
  assert.deepEqual(a.finish(2), { inputTokens: null, outputTokens: 6 });
  const b = compareUsage('b');
  usageObserver({ sessionId: 'b' })(zero);
  b.message({ usage: zero });
  b.message({ usage: zero });
  assert.deepEqual(b.finish(2), unknownTokens);
  const c = compareUsage('c');
  usageObserver({ sessionId: 'c' })(zero);
  c.message({ usage: zero });
  assert.deepEqual(c.finish(1), zero);
});

test('missing messages, retries, malformed counters and overflowing sums never report partial totals', () => {
  function measure(messages, attempts = messages.length) {
    const stage = compareUsage('stage');
    for (const usage of messages) stage.message({ usage });
    return stage.finish(attempts);
  }
  for (const [rows, attempts] of [[[], 0], [[usage], 2], [[usage, usage], 1], [[usage], '1'],
    [[usage, undefined], 2], [[usage, {}], 2], [[usage, zero], 2]])
    assert.deepEqual(measure(rows, attempts), unknownTokens);
  for (const value of [-1, Infinity, NaN, 1.5, '1', Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(measure([usage, { ...usage, cacheReadTokens: value }]), { inputTokens: null, outputTokens: 6 });
    assert.deepEqual(measure([usage, { ...usage, outputTokens: value }]), { inputTokens: 32, outputTokens: null });
  }
  assert.deepEqual(measure([{ inputTokens: 7 }]), { inputTokens: 7, outputTokens: null });
  assert.deepEqual(measure([{ outputTokens: 4 }]), { inputTokens: null, outputTokens: 4 });
});

const snapshot = files => new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)]));

test('line totals use only the requested captures, including additions, deletions and final newlines', () => {
  const before = snapshot({ edit: 'same\nold\nend', gone: 'x\ny\n', same: 'z', unrelated: '\0' });
  const after = snapshot({ edit: 'same\nnew\nextra\nend', added: 'one\ntwo', empty: '', same: 'z' });
  assert.deepEqual(compareDiff(before, after, ['edit', 'gone', 'same', 'added', 'empty']), { added: 4, removed: 3 });
  assert.deepEqual(compareDiff(before, after, []), { added: 0, removed: 0 });
  for (const [x, y] of [['a', 'a\n'], ['a\r\n', 'a\n'], ['\uFEFFa', 'a'], ['\n', '\r\n']])
    assert.deepEqual(compareDiff(snapshot({ x }), snapshot({ x: y }), ['x']), { added: 1, removed: 1 });
});

test('a missing, binary, invalid or over-budget file makes the entire line count unavailable', () => {
  const before = snapshot({ edit: 'before' });
  const after = snapshot({ edit: 'after' });
  assert.deepEqual(compareDiff(before, after, ['edit', 'missing']), unknownDiff);
  assert.deepEqual(compareDiff(before, after, ['edit', 'edit']), unknownDiff);
  assert.deepEqual(compareDiff(before, after, Array(17).fill('edit')), unknownDiff);
  for (const bytes of [undefined, 'text', Buffer.from([0xff]), Buffer.from('x\0y'), Buffer.alloc(2 << 20, 65),
    Buffer.alloc(65_537, 65), Buffer.from('\n'.repeat(40_001))]) {
    after.set('other', bytes);
    assert.deepEqual(compareDiff(before, after, ['edit', 'other']), unknownDiff);
  }
  assert.deepEqual(compareDiff(snapshot({ edit: 'a\n'.repeat(600) }),
    snapshot({ edit: 'b\n'.repeat(600) }), ['edit']), unknownDiff);
});

test('only known issue categories reach the comparison, never review prose or arbitrary field names', () => {
  const details = 'private-marker: [link](https://example.invalid) "source" <tag> \n const secret = 123';
  assert.equal(reviewSummary(JSON.stringify({ issues: ['coverage', 'correctness'], details })),
    'Reviewer flagged correctness, test coverage.');
  assert.equal(reviewSummary('{"issues":[]}'), 'No unresolved issues reported.');
  for (const text of [details, null, '[]', '{}', '{"issues":[],"issues":[]}', '{"issues":["constructor"]}',
    '{"issues":["coverage","coverage"]}', '{"issues":[{}]}', '{"issues":[],"details":42}',
    '{"issues":[],"extra":"private-marker"}', JSON.stringify({ issues: [], details: 'x'.repeat(8192) })])
    assert.equal(reviewSummary(text), 'Open the reviewer session to inspect the findings.');
});

test('the judge can only recommend a passed ID with an exact, unambiguous JSON reply', () => {
  const parse = text => parseRecommendation(text, ['a', 'c']);
  const choice = reason => JSON.stringify({ recommended: 'a', reason });
  assert.deepEqual(parse(' { "reason": "fewer_issues", "recommended": "c" }\n'),
    { recommended: 'c', reason: 'Fewer unresolved review issues.' });
  for (const reason of ['untrusted: "private-marker" [link](https://example.invalid)', 'constructor', '__proto__'])
    assert.deepEqual(parse(choice(reason)), { recommended: 'a', reason: 'Open the judge session for the rationale.' });
  for (const text of [undefined, 'null', '[]', '{}', '{"recommended":"a"}', 'prose ' + choice('simpler'),
    '{"recommended":"b","reason":"simpler"}', '{"recommended":["a"],"reason":"simpler"}',
    '{"recommended":"a","reason":"simpler","other":null}', '{"recommended":"c","recommended":"a","reason":"simpler"}',
    '{"recommended":"a","reason":"simpler","r\\u0065ason":"smaller_diff"}',
    ...[null, {}, [], 1, '', ' ', 'a\nb', '\u202E', '\uD800', 'x'.repeat(501)].map(choice)])
    assert.deepEqual(parse(text), {});
});
