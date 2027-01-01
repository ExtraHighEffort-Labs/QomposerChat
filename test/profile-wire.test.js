import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { sse } from '../bench/harness.js';
import { delegate, withProfileWeb } from '../bench/profile-web.js';
import { withTeamWeb } from '../bench/team-web.js';

const fee = 'src/fee.js', rate = 'src/rate.js', extra = 'src/extra.js';
const version = n => 'module.exports = ' + n + ';';
const files = { [fee]: version(2) + '\n', [rate]: version(5) + '\n' };
const read = file_path => ['read', { file_path }];
const edit = (file_path, from, to) => ['edit', { file_path, old_string: version(from), new_string: version(to) }];
const write = file_path => ['write', { file_path, content: version(7) + '\n' }];
const blocks = body => body.messages.flatMap(m => m.content);
const results = body => blocks(body).filter(b => b.type === 'tool_result');
const research = ['read', 'grep', 'glob'];
const writer = [...research, 'edit', 'write'];

function script(steps) {
  const calls = [];
  return { calls, respond(body, res, index) {
    assert(steps[index], 'unexpected request ' + index);
    calls.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sse(steps[index], index));
  } };
}

function checkWire(calls, tools, ...parts) {
  assert(calls.length);
  assert.equal(results(calls[0]).length, 0, 'worker inherited another turn');
  for (const body of calls) {
    const additions = blocks(body).filter(b => b.type === 'tool_addition').map(b => b.tool);
    const names = [...body.tools, ...additions].map(tool => tool.name);
    assert.deepEqual(names.sort(), [...tools].sort(), 'wrong tools on the native request');
    const text = body.messages.filter(m => m.role === 'user').flatMap(m => m.content)
      .filter(b => b.type === 'text').map(b => b.text);
    assert(text.some(t => parts.every(part => t.includes(part))), 'missing role or assignment in the prompt');
  }
}

function inspected(body, n) {
  const [result] = results(body);
  assert(result && !result.is_error && result.content.some(b => b.text?.includes(version(n))),
    'expected a native read of the requested revision');
}

function planFor(sourceId) {
  return { id: 'c'.repeat(32), sourceId, title: 'Fee update', requestLimit: 8, minutes: 5, concurrency: 1,
    tasks: [
      { id: 't1', title: 'Base fee', role: 'implementer', brief: 'Raise the fee to three.',
        files: [fee], dependsOn: [], gate: 'completion', check: null },
      { id: 't2', title: 'Final check', role: 'reviewer', brief: 'Review the updated fee.',
        files: [], dependsOn: ['t1'], gate: 'approval', check: null },
    ] };
}

test('Agents and Teams alone expose no profile endpoint, launcher or implicit team binding',
  { timeout: 60000 }, () => withProfileWeb(files, { profiles: false, teams: true }, async web => {
    assert.equal(await web.profilesAdvertised(), false);
    await web.postProfiles({ action: 'list' }, [405]);
    const profiles = { revision: 0, sourceRevision: '0'.repeat(32), bindings: [{ taskId: 't2', roleId: 'builtin-reader' }] };
    assert.deepEqual(await web.post({ action: 'start', plan: planFor(web.sourceId), profiles }, 409),
      { error: 'profile_unavailable' });
    assert.deepEqual((await web.post()).teams, []);
    assert.deepEqual(readdirSync(web.pool), []);
    assert.equal(web.attempts(), 0);
  }));

test('project preview pins the bytes, import copies one disabled role and read stays in the parent workspace',
  { timeout: 90000 }, async () => {
    const file = '.orbit/roles.json';
    const role = { name: 'Fee inspector', instructions: 'Identify rounding rules in the fee file.', preset: 'read' };
    const templates = [{ name: 'Other role', instructions: 'Summarize discounts.', preset: 'write' }, role];
    const pack = JSON.stringify({ version: 1, roles: templates }) + '\n';
    const wire = script([[read(fee)], [edit(fee, 2, 9)], [], []]);
    await withProfileWeb({ ...files, [file]: pack }, wire, async web => {
      const { postProfiles: post, sourceId } = web;
      assert.equal(await web.profilesAdvertised(), true);
      const initial = await post();
      assert.equal(initial.extension, 'off');
      assert.equal(initial.roles.length, 3);
      assert(initial.roles.every(r => r.origin === 'builtin' && r.enabled));
      assert.equal(initial.preview, undefined);
      const preview = { action: 'preview', kind: 'project', sourceId };
      await post({ ...preview, path: file }, 400);
      const shown = await post(preview);
      const digest = createHash('sha256').update(pack).digest('hex');
      assert.deepEqual(shown.preview, { kind: 'project', sourceId, digest, roles: templates });
      assert.equal(shown.revision, initial.revision);
      assert.deepEqual(shown.roles, initial.roles);
      const request = { action: 'import', revision: initial.revision, kind: 'project', sourceId, digest, index: 1 };
      const path = join(web.cwd, file);
      try {
        writeFileSync(path, pack + '\n');
        assert.deepEqual(await post(request, 409), { error: 'stale_preview' });
        assert.deepEqual((await post()).roles, initial.roles);
      } finally { writeFileSync(path, pack); }
      const imported = await post(request);
      const [copy] = imported.roles.filter(r => r.origin === 'project');
      assert.equal(imported.roles.length, initial.roles.length + 1);
      assert.match(copy.id, /^[a-f0-9]{32}$/);
      assert.deepEqual(copy, { ...role, id: copy.id, origin: 'project', enabled: false });
      const id = 'a'.repeat(32);
      await post(delegate(imported, copy.id, id), 409);
      const enabled = await post({ action: 'toggle', revision: imported.revision, id: copy.id, enabled: true });
      const job = delegate(enabled, copy.id, id, { task: 'Inspect the original fee for case 4289.' });
      await post({ ...job, files: [fee] }, 409);
      await post({ ...job, review: true }, 400);
      assert.equal(web.attempts(), 0);
      assert.deepEqual((await web.agents()).runs, []);

      // Changing the repository after import cannot change a saved copy.
      try {
        writeFileSync(path, pack.replace(role.instructions, 'Replacement instructions.'));
        assert.equal((await post(job)).started, id);
        const run = await web.terminal(id);
        assert.equal(run.status, 'completed', run.code);
        assert.equal(run.preset, 'read');
        assert.equal(run.sourceId, sourceId);
        assert.equal(run.workerId, 'session-orbit-' + id + '-worker');
        assert.equal(run.reviewerId, undefined);
        assert.equal(run.requests, 3);
        assert.equal(web.attempts(), run.requests);
        checkWire(wire.calls, ['read'], 'QomposerChat role: read\n', role.instructions, job.task);
        inspected(wire.calls[1], 2);
        assert.equal(results(wire.calls[2]).at(-1).is_error, true);
        assert(!JSON.stringify(wire.calls).includes('Replacement instructions.'));
        const turns = web.events().filter(e => e.reason);
        assert.deepEqual(turns, [{ id: run.workerId, cwd: web.cwd, workspace: web.workspaceId,
          mode: 'read-only', approval: 'never', reason: 'completed' }]);
        assert.deepEqual(readdirSync(web.pool), []);
        assert.equal(readFileSync(join(web.cwd, fee), 'utf8'), files[fee]);
      } finally { writeFileSync(path, pack); }
      web.unchanged();
      const again = await web.restart();
      const library = await again.postProfiles();
      assert.deepEqual(library.roles, enabled.roles);
      const [prior] = (await again.agents()).runs;
      assert.equal(prior.id, id);
      assert.equal(prior.historical, true);
      assert.equal(prior.preset, 'read');
      assert.equal(prior.branch, undefined);
      for (const text of [role.instructions, job.task, file]) assert(!JSON.stringify(prior).includes(text));
      assert.deepEqual(await again.postProfiles(delegate(library, copy.id, id), 409), { error: 'stale_id' });
      assert.equal(web.attempts(), 3);
      // A plausible final answer by itself is not evidence of inspection.
      const empty = delegate(library, copy.id, '9'.repeat(32));
      await again.postProfiles(empty);
      const missed = await again.terminal(empty.id);
      assert.equal(missed.status, 'failed');
      assert.equal(missed.requests, 1);
      assert.equal(web.attempts(), 4);
      assert.deepEqual(readdirSync(web.pool), []);
    });
  });

test('only a current, enabled personal writer can edit and create assigned files under independent review',
  { timeout: 120000 }, async () => {
    // Read the unassigned target first. A missing baseline cannot explain its
    // refusal. The same worker must still be able to change the assigned files.
    const wire = script([[read(rate)], [edit(rate, 5, 9)], [write('src/other.js')], [read(fee)],
      [edit(fee, 2, 3)], [write(extra)], [], [read(fee)], []]);
    await withProfileWeb(files, wire, async web => {
      const { postProfiles: post, sourceId } = web;
      const initial = await post();
      assert.deepEqual(initial.sources.map(s => s.id), [sourceId]);
      const [source] = initial.sources;
      assert.equal(source.route, 'api-key');
      assert.equal(source.writable, true);
      assert.deepEqual([...source.tools].sort(), [...writer].sort());
      const role = { id: 'f'.repeat(32), name: 'Fee maintainer', preset: 'write',
        instructions: 'Keep edits small and report the resulting values.' };
      const save = { action: 'save', revision: initial.revision, role };
      await post(save, [401, 403], { cookie: '' });
      await post(save, [403], { origin: 'http://example.invalid' });
      await post(save, 403, { 'x-orbit-profiles': '' });
      await post({ ...save, role: { ...role, model: 'deepseek-v4-pro' } }, 400);
      const saved = await post(save);
      assert.deepEqual(saved.roles.find(r => r.id === role.id), { ...role, origin: 'personal', enabled: false });
      assert.deepEqual(await post(save, 409), { error: 'stale_revision' });
      const id = 'b'.repeat(32);
      const jobFor = snapshot => delegate(snapshot, role.id, id, { review: true, files: [fee, extra],
        task: 'Adjust the base fee and add a value for case 5764.', requestLimit: 9 });
      await post(jobFor(saved), 409);
      const enabled = await post({ action: 'toggle', revision: saved.revision, id: role.id, enabled: true });
      const preset = { action: 'preset', preset: role.preset };
      const disabled = await post({ ...preset, revision: enabled.revision, enabled: false });
      assert.deepEqual(disabled.disabledPresets, ['write']);
      await post(jobFor(disabled), 409);
      const restored = await post({ ...preset, revision: disabled.revision, enabled: true });
      assert.deepEqual(restored.disabledPresets, []);
      assert.deepEqual(await post(jobFor(enabled), 409), { error: 'stale_revision' });
      const job = jobFor(restored);
      await post({ ...job, confirmed: false }, 400);
      await post({ ...job, files: ['../other.js'] }, 400);
      await post({ ...job, files: ['.orbit/roles.json'] }, 400);
      await post({ ...job, sourceRevision: '0'.repeat(32) }, 409);
      assert.deepEqual((await web.agents()).runs, []);
      assert.deepEqual(readdirSync(web.pool), []);
      assert.equal(web.attempts(), 0);

      assert.equal((await post(job)).started, id);
      const run = await web.terminal(id);
      assert.equal(run.status, 'completed', run.code);
      assert.equal(run.preset, 'write');
      assert.equal(run.workerId, 'session-orbit-' + id + '-worker');
      assert.equal(run.reviewerId, 'session-orbit-' + id + '-review');
      assert.equal(run.sourceId, sourceId);
      assert.equal(run.requests, job.requestLimit);
      assert.equal(web.attempts(), run.requests);
      for (const text of [role.instructions, job.task]) assert(!JSON.stringify(run).includes(text));
      checkWire(wire.calls.slice(0, 7), writer, 'QomposerChat role: write\n', role.instructions, job.task, fee, extra);
      inspected(wire.calls[1], 5);
      const outcomes = results(wire.calls[6]).map(r => !!r.is_error);
      assert.deepEqual(outcomes, [false, true, true, false, false, false]);
      checkWire(wire.calls.slice(7), research, fee);
      inspected(wire.calls[8], 3);
      assert.equal(run.tree, join(web.pool, 'orbit-' + id));
      assert.equal(run.branch, 'orbit/' + id);
      assert.equal(web.git(run.tree, 'branch', '--show-current'), run.branch);
      assert.equal(web.git(run.tree, 'rev-parse', 'HEAD'), web.base);
      assert.equal(web.git(run.tree, 'status', '--porcelain', '--untracked-files=all'), ' M ' + fee + '\n?? ' + extra);
      assert.equal(readFileSync(join(run.tree, rate), 'utf8'), files[rate]);
      assert.equal(readFileSync(join(run.tree, fee), 'utf8'), version(3) + '\n');
      assert.equal(readFileSync(join(run.tree, extra), 'utf8').trim(), version(7));
      const turns = web.events().filter(e => e.reason);
      assert.deepEqual(turns.map(e => e.id), [run.workerId, run.reviewerId]);
      assert.deepEqual(turns.map(e => [e.mode, e.approval]), [['workspace-write', 'ask'], ['read-only', 'never']]);
      assert(turns.every(e => e.cwd === run.tree && e.reason === 'completed' && e.workspace &&
        e.workspace === turns[0].workspace && e.workspace !== web.workspaceId));
      web.unchanged();
      const edited = await post({ ...save, revision: restored.revision, role: { ...role, preset: 'edit' } });
      assert.equal(edited.roles.find(r => r.id === role.id).enabled, false);
      const removed = await post({ action: 'remove', id: role.id, revision: edited.revision });
      assert(!removed.roles.some(r => r.id === role.id));
      assert.equal(web.attempts(), run.requests);
    });
  });

test('a previous read cannot authorize an edit after the assigned file changes on disk',
  { timeout: 90000 }, async () => {
    const id = 'd'.repeat(32), ownerText = files[fee] + '// Owner revision 3852\n';
    const wire = script([[read(fee)], [edit(fee, 2, 9)], []]);
    let target;
    await withProfileWeb(files, {
      respond(body, res, index) {
        if (index === 1) {
          inspected(body, 2);
          // Keep the old_string unique and intact. Only the native version
          // guard can distinguish this file from the one the worker read.
          writeFileSync(target, ownerText);
        }
        wire.respond(body, res, index);
      },
    }, async web => {
      const snapshot = await web.postProfiles();
      target = join(web.pool, 'orbit-' + id, fee);
      const job = delegate(snapshot, 'builtin-implementer', id, { files: [fee], task: 'Adjust the fee.' });
      assert.equal((await web.postProfiles(job)).started, id);
      const run = await web.terminal(id);
      assert.equal(run.status, 'failed', run.code);
      assert.equal(run.requests, 3);
      assert.equal(web.attempts(), run.requests);
      checkWire(wire.calls, [...research, 'edit'], 'QomposerChat role: edit\n', job.task, fee);
      assert.equal(results(wire.calls[2]).at(-1).is_error, true);
      assert.equal(readFileSync(target, 'utf8'), ownerText);
      web.unchanged();
    });
  });

test('revoking a bound reviewer cancels a waiting team without sending more requests',
  {timeout:90000},()=>withTeamWeb(files,async web=>{
    const plan=planFor(web.sourceId);
    const state=await web.postProfiles();
    const profiles={revision:state.revision,sourceRevision:state.sources[0].revision,
      bindings:[{taskId:'t2',roleId:'builtin-reader'}]};
    const wave=await web.start(plan,{
      t1:[[read(fee)],[edit(fee,2,3)],[]],t2:[[read(fee)],[]],
    },undefined,profiles);
    wave.release();
    const waiting=await web.until(plan.id,t=>t.status==='waiting');
    const unrelated=await web.postProfiles({action:'toggle',revision:state.revision,id:'builtin-implementer',enabled:false});
    assert.equal((await web.post()).teams[0].status,'waiting');
    await web.postProfiles({action:'toggle',revision:unrelated.revision,id:'builtin-reader',enabled:false});
    const done=await web.until(plan.id,(t,board)=>t.status==='cancelled' && !board.busy);
    await web.post({action:'approve',id:plan.id,taskId:'t2',revision:waiting.revision},409);
    assert.equal(web.attempts(),5);
    assert.equal(readFileSync(join(done.tree,fee),'utf8'),version(3)+'\n');
    web.unchanged();
  },{profiles:true}));

test('Teams require both approved revisions and narrow each native task independently',
  { timeout: 90000 }, () => withTeamWeb(files, async web => {
    const plan = planFor(web.sourceId);
    const post = web.postProfiles;
    const initial = await post();
    const role = { id: 'e'.repeat(32), name: 'Fee editor', preset: 'edit',
      instructions: 'Preserve the CommonJS export in this assignment.' };
    const saved = await post({ action: 'save', role, revision: initial.revision });
    const reviewer = initial.roles.find(r => r.id === 'builtin-reader');
    const bindings = [{ taskId: 't1', roleId: role.id }, { taskId: 't2', roleId: reviewer.id }];
    const start = profiles => ({ action: 'start', plan, profiles });
    const sourceRevisionFor = library => library.sources.find(s => s.id === plan.sourceId).revision;
    await web.post(start({ revision: saved.revision, sourceRevision: sourceRevisionFor(saved), bindings }), 409);
    const enabled = await post({ action: 'toggle', revision: saved.revision, id: role.id, enabled: true });
    const sourceRevision = sourceRevisionFor(enabled);
    const profiles = { revision: enabled.revision, sourceRevision, bindings };
    assert.deepEqual(await web.post(start({ ...profiles, revision: saved.revision }), 409), { error: 'stale_revision' });
    assert.deepEqual(await web.post(start({ revision: enabled.revision, bindings }), 400), { error: 'invalid' });
    const stale = (sourceRevision[0] === '0' ? '1' : '0') + sourceRevision.slice(1);
    assert.deepEqual(await web.post(start({ ...profiles, sourceRevision: stale }), 409), { error: 'source_unavailable' });
    await web.post(start({ ...profiles, bindings: [{ taskId: 't2', roleId: role.id }] }), 409);
    assert.equal(web.attempts(), 0);
    assert.deepEqual((await web.post()).teams, []);
    assert.deepEqual(readdirSync(web.pool), []);
    const wave = await web.start(plan, {
      t1: [[read(fee)], [edit(fee, 2, 3)], []], t2: [[read(fee)], []],
    }, undefined, profiles);
    wave.release();
    const waiting = await web.until(plan.id, t => t.status === 'waiting');
    assert.deepEqual(waiting.tasks.map(t => t.status), ['passed', 'approval']);
    checkWire(wave.calls.t1, [...research, 'edit'], 'Your role is implementer.', role.instructions, plan.tasks[0].brief, fee);
    checkWire(wave.calls.t2, ['read'], 'Your role is reviewer.', reviewer.instructions, plan.tasks[1].brief, fee);
    assert(!JSON.stringify(wave.calls.t2).includes(role.instructions));
    assert(!JSON.stringify(wave.calls.t1).includes(reviewer.instructions));
    inspected(wave.calls.t1[1], 2);
    inspected(wave.calls.t2[1], 3);
    await web.post({ action: 'approve', id: plan.id, taskId: 't2', revision: waiting.revision });
    const done = await web.until(plan.id, (t, board) => t.status === 'completed' && !board.busy);
    assert.equal(done.requests, 5);
    assert.equal(web.attempts(), done.requests);
    assert.equal(done.sourceId, web.sourceId);
    assert.equal(done.tree, join(web.pool, 'orbit-' + plan.id));
    const turns = web.events().filter(e => e.reason);
    assert.deepEqual(turns.map(e => e.id), done.tasks.map(t => t.sessionId));
    assert.deepEqual(turns.map(e => e.mode), ['workspace-write', 'read-only']);
    assert(turns.every(e => e.cwd === done.tree && e.workspace && e.workspace !== web.workspaceId &&
      e.workspace === turns[0].workspace));
    assert.equal(web.git(done.tree, 'rev-parse', 'HEAD'), web.base);
    assert.equal(readFileSync(join(done.tree, fee), 'utf8'), version(3) + '\n');
    assert(!JSON.stringify(done).includes(role.instructions));
    web.unchanged();
  }, { profiles: true }));
