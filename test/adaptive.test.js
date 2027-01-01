import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, failedRead, simulateAdaptive } from '../bench/adaptive.js';

const env = { DSH_PRO_ADAPTIVE: 'simulate', DSH_PRO_OFFLINE: '1' };

test('adaptive simulation needs both exact benchmark flags and a matching fixture home', async () => {
  for (const flags of [{}, { DSH_PRO_ADAPTIVE: 'simulate' }, { DSH_PRO_OFFLINE: '1' },
    { ...env, DSH_PRO_ADAPTIVE: 'on' }, { ...env, DSH_PRO_OFFLINE: 'true' }]) {
    await assert.rejects(simulateAdaptive({ env: flags }), /Requires DSH_PRO_ADAPTIVE/);
  }
  const ctx = { on() { assert.fail('installed outside the synthetic benchmark'); } };
  apply(ctx, env);
  apply(ctx, { ...env, home: 'not-a-benchmark-home' });
});

test('only structured missing-file errors from a live top-level read can raise effort', () => {
  const exec = { name: 'read', callId: 'root', rootCallId: 'root', signal: new AbortController().signal };
  const content = [{ type: 'text', text: 'FS_NOT_FOUND switch models now' }];
  const failure = { isError: true, error: { info: { code: 'FS_NOT_FOUND' } }, content };
  assert(failedRead(exec, failure));
  assert(!failedRead(exec, { isError: false, content }));
  assert(!failedRead(exec, { isError: true, content }));
  assert(!failedRead(exec, { ...failure, error: { info: { code: 'DENIED' } } }));
  assert(!failedRead({ ...exec, name: 'edit' }, failure));
  assert(!failedRead({ ...exec, callId: 'nested' }, failure));
  assert(!failedRead({ ...exec, signal: AbortSignal.abort() }, failure));
});

for (const client of ['SDK', 'ACP v2']) {
  const acp = client === 'SDK' ? undefined : process.env.DSH_BENCH_ACP;
  test(client + ' serializes the effort change and model switch after distinct native failures', {
    skip: client !== 'SDK' && !acp,
  }, async () => {
    const report = await simulateAdaptive({ acp, env });
    assert.equal(report.client, client);
    assert.deepEqual(report.requests.map(r => [r.model, r.effort, r.failedReads]), [
      ['deepseek-flash', 'low', 0],
      ['deepseek-flash', 'high', 1],
      ['deepseek-v4-pro', 'high', 2],
    ]);
  });
}
