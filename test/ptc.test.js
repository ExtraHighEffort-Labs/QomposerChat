import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPtcReadOnly, ptcEnabled, ptcProbe } from '../bench/ptc.js';

test('PTC requires both explicit flags before running a fixture', async () => {
  for (const env of [{}, { DSH_PRO_OFFLINE: '1' }, { DSH_PRO_PTC: '1' },
    { DSH_PRO_OFFLINE: '1', DSH_PRO_PTC: 'on' }]) assert.equal(ptcEnabled(env), false);
  if (!ptcEnabled()) {
    assert.deepEqual(await ptcProbe(), { client: 'SDK', status: 'disabled' });
    await assert.rejects(checkPtcReadOnly(), /PTC requires/);
  }
});

for (const client of ['SDK', 'ACP v2']) {
  const acp = client === 'ACP v2' ? process.env.DSH_BENCH_ACP : undefined;
  const skip = !ptcEnabled() ? 'requires DSH_PRO_OFFLINE=1 and DSH_PRO_PTC=1'
    : client === 'ACP v2' && !acp ? 'requires DSH_BENCH_ACP' : false;
  test(client + ' PTC combines dependent search and read in one round', { skip }, async () => {
    const report = await ptcProbe(acp);
    assert.equal(report.status, 'verified', JSON.stringify(report));
    assert.equal(report.nestedCalls, 2);
    assert.equal(report.native.requests, 3);
    assert.equal(report.ptc.requests, 2);
    assert.equal(report.savedRequests, 1);
    assert.equal(report.ptc.toolRounds, 1);
  });
  test(client + ' PTC nested writes obey read-only policy', { skip }, async () => {
    await checkPtcReadOnly(acp);
  });
}
