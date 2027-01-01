import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { listCheckpoints } from '../src/checkpoints.js';
import { different, file, gap, steps, values, withReviewWeb } from '../bench/review-web.js';

test('authenticated review undoes one hunk of a native turn and persists project checks without model calls',
  { timeout: 120000 }, () => withReviewWeb({}, async ({ post, rejected, sessionId, requests, env, cwd, read, stop, boot }) => {
    assert.equal(requests.length, steps.length);
    assert(requests.every(body => body?.model === 'deepseek-flash'));
    const blocks = requests.at(-1).messages.flatMap(message => message.content);
    const results = blocks.filter(block => block.type === 'tool_result');
    assert.equal(results.length, 3);
    assert(results.every(result => !result.is_error));
    assert(results[0].content.some(block => block.text?.includes('const right = 3;')));
    assert.equal(listCheckpoints({ home: env.DSH_HOME, root: cwd }).length, 2);
    assert.equal(read(), values(2, 4));

    const list = { action: 'list' };
    await rejected(list, { cookie: '' });
    await rejected(list, { origin: 'http://example.invalid' });
    await rejected(list, { 'x-orbit-review': '' });
    const { sessions } = await post(list);
    assert.deepEqual(sessions.map(item => item.sessionId), [sessionId]);
    const { turns } = sessions[0];
    assert.equal(turns.length, 1);
    const [{ turn, at, files }] = turns;
    assert.equal(turn, 1);
    assert.equal(files, 1);
    assert(Number.isFinite(Date.parse(at)));
    const show = { action: 'show', sessionId, turn };
    const diff = await post(show);
    assert.equal(diff.demo,undefined);
    await rejected({...show,action:'demoInspect',revision:diff.revision,load:true});
    assert(!readdirSync(join(env.DSH_HOME,'pro')).includes('demos'));
    assert.deepEqual([diff.stale, diff.canUndo, diff.added, diff.removed], [false, true, 2, 2]);
    assert.equal(diff.canFix, false);
    assert(typeof diff.revision === 'string' && diff.revision.length > 0);
    assert.deepEqual(diff.files.map(row => [row.file, row.kind]), [[file, 'modified']]);
    const { hunks } = diff.files[0];
    assert.equal(hunks.length, 2);
    const [left, right] = hunks;
    assert.notEqual(left.id, right.id);
    for (const [i, hunk] of hunks.entries()) {
      assert.match(hunk.id, /^[a-f0-9]{32}$/);
      assert.match(hunk.header, /^@@ -\d+,\d+ \+\d+,\d+ @@$/);
      const line = i ? gap.length + 2 : 1;
      const { old_string, new_string } = steps[i + 1][0][1];
      assert.deepEqual(hunk.lines.filter(row => row.type !== 'context'), [
        { type: 'remove', old: line, new: null, text: old_string },
        { type: 'add', old: null, new: line, text: new_string },
      ]);
    }

    const selection = { sessionId, turn, revision: diff.revision, hunks: [left.id] };
    const preview = { action: 'preview', ...selection };
    const undo = { action: 'undo', ...selection };
    await rejected({ ...preview, revision: different(diff.revision) });
    await rejected(undo);
    const { ticket } = await post(preview);
    assert(typeof ticket === 'string' && ticket.length > 0);
    await rejected({ ...undo, ticket: different(ticket) });
    await rejected({ ...undo, ticket, hunks: [right.id] });
    assert.equal(read(), values(2, 4));
    assert.equal(requests.length, steps.length, 'inspection made a model request');

    // A separate user edit must survive preview, selective undo and replay.
    const unrelated = join(cwd, 'notes.txt');
    writeFileSync(unrelated, 'work in progress\n');
    const sibling = { ...preview, hunks: [right.id] };
    const prior = await post(sibling);
    const confirmed = { ...undo, ticket: (await post(preview)).ticket };
    assert.equal(read(), values(2, 4));
    assert.equal((await post(confirmed)).restored, 1);
    assert.equal(read(), values(1, 4));
    await rejected(confirmed);
    await rejected({ ...sibling, action: 'undo', ticket: prior.ticket });
    await rejected(preview);
    const remaining = await post(show);
    assert.deepEqual([remaining.stale,remaining.canUndo,remaining.added,remaining.removed],[false,true,1,1]);
    assert.notEqual(remaining.revision,diff.revision);
    assert.equal(remaining.files[0].hunks.length,1);
    assert.equal(read(), values(1, 4));
    const next = { ...preview, revision:remaining.revision, hunks:[remaining.files[0].hunks[0].id] };
    const second = await post(next);
    assert.equal((await post({...next,action:'undo',ticket:second.ticket})).restored,1);
    assert.equal(read(),values(1,3));
    const done = await post(show);
    assert.deepEqual([done.stale,done.canUndo,done.files],[false,false,[]]);
    writeFileSync(join(cwd,file),values(1,6));
    const stale = await post(show);
    assert.deepEqual([stale.stale, stale.canUndo], [true, false]);
    await rejected(next);
    assert.equal(read(),values(1,6));
    assert.equal(readFileSync(unrelated, 'utf8'), 'work in progress\n');
    assert.equal(requests.length, steps.length, 'undo made a model request');

    // Save only after the edit turn. Reopen the same project with a fresh
    // session and no follow-up to distinguish persistence from an in-memory echo.
    const settings = { action: 'settings', sessionId };
    const initial = await post(settings);
    assert.equal(initial.locked, false);
    assert.equal(initial.preset, 'off');
    for (const id of ['node-test', 'npm-test', 'pytest', 'package-json'])
      assert(initial.presets.some(preset => preset.id === id && preset.label && preset.command));
    const options = { preset: 'node-test', include: ['test/**/*.js'], timeoutMs: 12000 };
    const save = { action: 'save', sessionId, revision: initial.revision, ...options };
    await rejected(save, { cookie: '' });
    const saved = await post(save);
    assert.notEqual(saved.revision, initial.revision);
    const checks = join(env.DSH_HOME, 'pro', 'project-checks');
    const records = readdirSync(checks).filter(name => name.endsWith('.json'));
    assert.equal(records.length, 1);
    assert.equal(JSON.parse(readFileSync(join(checks, records[0]), 'utf8')).revision, saved.revision);
    await rejected({ ...save, preset: 'pytest' });
    assert.deepEqual(await post(settings), saved);
    await stop();
    const reopened = await boot(false);
    assert.notEqual(reopened.sessionId, sessionId);
    const persisted = await reopened.post({ action: 'settings', sessionId: reopened.sessionId });
    for (const [key, value] of Object.entries(options)) assert.deepEqual(persisted[key], value);
    assert.equal(persisted.revision, saved.revision);
    await stop();
    assert.equal(requests.length, steps.length, 'unexpected model request after the edit turn');
  }));

test('reopening the same native session retains only outstanding hunks and expires old confirmations',
  {timeout:90000},()=>withReviewWeb({},async ({post,sessionId,stop,boot,read,requests})=>{
    const show={action:'show',sessionId,turn:1};
    const selection=diff=>({...show,action:'preview',revision:diff.revision,hunks:[diff.files[0].hunks[0].id]});
    const first=selection(await post(show));
    await post({...first,action:'undo',ticket:(await post(first)).ticket});
    const next=selection(await post(show));
    const oldTicket=(await post(next)).ticket;
    await stop();
    const opened=await boot(false,sessionId);
    const current=await opened.post(show);
    assert.equal(current.revision,next.revision);
    assert.equal(current.canUndo,true);
    assert.equal(current.files[0].hunks.length,1);
    await opened.rejected({...next,action:'undo',ticket:oldTicket});
    assert.equal(read(),values(1,4));
    await opened.post({...next,action:'undo',ticket:(await opened.post(next)).ticket});
    assert.equal(read(),values(1,3));
    assert.equal(requests.length,steps.length);
  }));
