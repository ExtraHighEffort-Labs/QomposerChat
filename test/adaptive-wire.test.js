import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptiveBenchmark, adaptiveReplay } from '../bench/adaptive-runtime.js';

const flash = 'deepseek-flash', pro = 'deepseek-v4-pro';
const enabled = { DSH_PRO_ADAPTIVE: 'on', DSH_PRO_ESCALATE: 'on', DSH_PRO_PERFORMANCE: 'on' };
const adapter = process.env.DSH_BENCH_ACP;

for (const client of ['SDK', 'ACP v2']) {
  const acp = client === 'SDK' ? undefined : adapter;
  test(client + ' repairs the file with one transient Pro request, then restores Flash through resume', {
    skip: client === 'ACP v2' && !acp,
  }, async () => {
    const { baseline, optIn } = await adaptiveBenchmark({ acp });
    for (const row of [baseline, optIn]) {
      assert.equal(row.client, client);
      assert.equal(row.repaired, true);
      assert.equal(row.resumed, true);
      assert.equal(row.requests, 9);
      assert.equal(row.toolRounds, 5);
      assert(row.wireBytes > 0 && Number.isFinite(row.turnMs) && row.turnMs >= 0);
    }
    assert.deepEqual(baseline.models, Array(9).fill(flash));
    assert.deepEqual(baseline.efforts, Array(9).fill('high'));
    assert.deepEqual(optIn.models, [flash, flash, flash, pro, flash, flash, flash, flash, flash]);
    assert.deepEqual(optIn.efforts, [...Array(7).fill('high'), 'low', 'high']);
  });
}

test('SDK shows a real effort increase with a low provider default and restores it on the next turn', async () => {
  // The standard serializer already defaults to high. Set the loopback provider
  // default separately so the first mismatch has a visible wire effect.
  const row = await adaptiveReplay({ features: enabled, providerEffort: 'low', expectPro: true, resume: true });
  assert.deepEqual(row.efforts.slice(0, 5), ['low', 'low', 'high', 'high', 'high']);
  assert.deepEqual(row.efforts.slice(6), ['low', 'low', 'low']);
});

test('ACP v2 keeps its high setting without an explicit per-turn opt-in', { skip: !adapter }, async () => {
  const row = await adaptiveReplay({ acp: adapter, prefix: false, features: enabled });
  assert.deepEqual(row.efforts, Array(8).fill('high'));
  assert.deepEqual(row.models, Array(8).fill(flash));
});

for (const effort of ['high', 'max', 'low', 'off']) {
  test('SDK preserves manual ' + effort + ' across repeated edit failures and a greeting', async () => {
    const row = await adaptiveReplay({ features: enabled, effort, prefix: effort !== 'high' });
    assert.deepEqual(row.efforts, Array(8).fill(effort));
    assert.deepEqual(row.models, Array(8).fill(flash));
  });
}

for (const value of ['off', 'invalid']) {
  test('SDK declines adaptation with ' + value + ' switches even when escalation is enabled', async () => {
    const features = { DSH_PRO_ADAPTIVE: value, DSH_PRO_ESCALATE: 'on', DSH_PRO_PERFORMANCE: value };
    const row = await adaptiveReplay({ features });
    assert.deepEqual(row.efforts, Array(8).fill('high'));
    assert.deepEqual(row.models, Array(8).fill(flash));
  });
  test('SDK adapts effort without switching models when escalation is ' + value, async () => {
    const features = { DSH_PRO_ADAPTIVE: 'on', DSH_PRO_ESCALATE: value };
    const row = await adaptiveReplay({ features });
    assert.deepEqual(row.efforts, [...Array(7).fill('high'), 'low']);
    assert.deepEqual(row.models, Array(8).fill(flash));
  });
}
