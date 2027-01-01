import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { withComparisonWeb } from '../bench/compare-web.js';

test('Teams alone leaves the comparison endpoint disabled', { timeout: 60000 }, () =>
  withComparisonWeb(async web => {
    // With no exact route, the native static resource handler rejects POST.
    await web.post({ action: 'list' }, [405]);
    await web.post({ action: 'start', plan: web.plan, confirmed: true }, [405]);
    assert.deepEqual((await web.teamPost()).teams, []);
    assert.equal(web.attempts(), 0);
    assert.deepEqual(readdirSync(web.pool), []);
  }, { enabled: false }));

test('Flash and Pro-assisted Flash use separate worktrees, identical checks and an advisory Pro judge',
  { timeout: 150000 }, () => withComparisonWeb(async web => {
    const { post, plan } = web;
    const sourceRevision=(await post()).sources[0].revision;
    const start = { action: 'start', plan, sourceRevision, confirmed: true };
    await post(start, [401, 403], { cookie: '' });
    await post(start, 403, { 'x-orbit-compare': '' });
    await post(start, [403], { origin: 'http://example.invalid' });
    await post({ action: 'start', plan }, 400);
    await post({ ...start, confirmed: false }, 400);
    await post({ action:'start',plan,confirmed:true },400);
    assert.deepEqual(await post({ ...start,sourceRevision:'0'.repeat(32) },409),{error:'source_unavailable'});
    assert.equal(web.attempts(), 0);
    assert.deepEqual(readdirSync(web.pool), []);

    const { comparison, summary, verifyTrees } = await web.play();
    assert.equal(comparison.check, plan.check);
    assert.equal(comparison.status, 'completed');
    assert.equal(comparison.requestLimit, 17);
    assert.equal(summary.requests, 17);
    assert.deepEqual(summary.variants.map(v => [v.mode, v.requests, v.toolRounds]),
      [['flash', 7, 4], ['architect', 9, 5]]);
    for (const variant of summary.variants) {
      assert.equal(variant.status, 'passed');
      assert(variant.stages.every(stage => stage.status === 'passed' && stage.requestBytes > 0));
      assert.deepEqual(variant.evidence, { status: 'passed', passed: 1, failed: 0, checks: 1, stale: false });
    }
    assert.match(summary.variants[0].issueSummary, /no unresolved issues/i);
    assert.match(summary.variants[1].issueSummary, /test coverage/i);
    assert.equal(summary.judge.role, 'judge');
    assert.equal(summary.judge.status, 'passed');
    assert.equal(summary.judge.requests, 1);
    assert.equal(summary.judge.toolRounds, 0);
    assert.equal(comparison.recommended, 'a');
    assert.match(comparison.reason, /simpler/i);
    assert.equal(comparison.winner, undefined);

    // A valid owner decision may disagree with the recommendation. Neither
    // path stages, commits, integrates or discards either candidate.
    const choose = { action: 'choose', id: plan.id, variantId: 'b', revision: comparison.revision };
    assert.deepEqual(await post({ ...choose, revision: choose.revision - 1 }, 409), { error: 'stale_revision' });
    assert.equal((await post()).comparisons[0].winner, undefined);
    const [chosen] = (await post(choose)).comparisons;
    assert.equal(chosen.winner, 'b');
    assert(chosen.revision > choose.revision);
    assert.deepEqual(await post({ ...choose, variantId: 'a', revision: chosen.revision }, 409), { error: 'inactive' });
    assert.equal((await post()).comparisons[0].winner, 'b');
    verifyTrees();

    const restored = await web.restart();
    const [prior] = (await restored.postCompare()).comparisons;
    assert.equal(prior.id, plan.id);
    assert.equal(prior.historical, true);
    assert.equal(prior.winner, 'b');
    assert.equal(prior.requests, 17);
    assert.equal(prior.reason, undefined);
    assert.equal(prior.title, undefined);
    for (const v of prior.variants) {
      for (const key of ['name', 'tree', 'branch', 'files', 'issueSummary']) assert(!Object.hasOwn(v, key));
    }
    assert.deepEqual(await restored.postCompare({ ...start, plan: { ...plan, sourceId: restored.sourceId } }, 409),
      { error: 'stale_id' });
    assert.equal(web.attempts(), 17);
    verifyTrees();
  }));

test('a failed check and later edits each prevent a choice with review disabled',
  { timeout: 120000 }, () => withComparisonWeb(async web => {
    const { comparison } = await web.play();
    const [a, b] = comparison.variants;
    assert.equal(a.status, 'passed');
    assert.equal(b.status, 'failed');
    assert.deepEqual(b.evidence, { status: 'failed', passed: 0, failed: 1, checks: 1, stale: false });
    assert.equal(comparison.judge, undefined);
    assert.equal(comparison.recommended, undefined);
    assert.equal(comparison.requests, 12);
    const choose = { action: 'choose', id: comparison.id, revision: comparison.revision, variantId: 'b' };
    assert.deepEqual(await web.post(choose, 409), { error: 'inactive' });
    const path = join(a.tree, 'package.json');
    const ownerEdit = '{"name":"owner-edit"}\n';
    writeFileSync(path, ownerEdit);
    assert.deepEqual(await web.post({ ...choose, variantId: 'a' }, 409), { error: 'stale' });
    const [changed]=(await web.post()).comparisons;
    assert.equal(changed.winner, undefined);
    assert.equal(changed.variants[0].evidence.stale,true);
    assert.equal(changed.variants[0].status,'failed');
    assert.equal(changed.status,'failed');
    assert(changed.revision>comparison.revision);
    assert.equal(readFileSync(path, 'utf8'), ownerEdit);
    assert.equal(web.attempts(), 12);
    web.unchanged();
  }, { review: false, invalidB: true }));
