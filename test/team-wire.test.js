import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { withTeamWeb } from '../bench/team-web.js';
import { manifestCheck } from '../src/project-checks.js';

const fee = 'src/fee.js', rate = 'src/rate.js';
const version = n => 'module.exports = ' + n + ';';
const files = { 'package.json': '{"name":"team-fixture"}\n',
  [fee]: version(2) + '\n', [rate]: version(5) + '\n' };
const note = 'Check the combined result (owner-note-4726).';
const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
const read = file_path => ['read', { file_path }];
const edit = (file_path, from, to) => ['edit', { file_path, old_string: version(from), new_string: version(to) }];
const blocks = body => body.messages.flatMap(message => message.content);
const results = body => blocks(body).filter(block => block.type === 'tool_result');
const task = (team, id) => team.tasks.find(row => row.id === id);
const statuses = team => Object.fromEntries(team.tasks.map(row => [row.id, row.status]));

function planFor(sourceId, digit) {
  return { id: digit.repeat(32), sourceId, title: 'Invoice changes 7206', requestLimit: 16,
    minutes: 5, concurrency: 2, tasks: [
      { id: 't1', title: 'Base fee', role: 'implementer', brief: 'Raise the base fee to three.',
        files: [fee], dependsOn: [], gate: 'completion', check: null },
      { id: 't2', title: 'Hourly rate', role: 'implementer', brief: 'Raise the hourly rate to seven.',
        files: [rate], dependsOn: [], gate: 'completion', check: null },
      { id: 't3', title: 'Combined values', role: 'integrator', brief: 'Inspect the pair of updated values.',
        files: [fee, rate], dependsOn: ['t1', 't2'], gate: 'completion', check: null },
      { id: 't4', title: 'Manifest', role: 'tester', brief: 'Check the package manifest.',
        files: [], dependsOn: ['t3'], gate: 'tests', check: 'package-json' },
      { id: 't5', title: 'Final inspection', role: 'reviewer', brief: 'Independently inspect the changed fee.',
        files: [], dependsOn: ['t4'], gate: 'approval', check: null },
    ] };
}

function replies(snapshot) {
  const check = snapshot.checks.find(item => item.id === 'package-json');
  assert.equal(check?.command, manifestCheck);
  return {
    t1: [[read(fee)], [edit(fee, 2, 3)], []],
    t2: [[read(rate)], [edit(rate, 5, 7)], []],
    t3: [[read(fee), read(rate)], []],
    t4: [[[shell, { command: check.command }]], []],
    t5: [[read(fee)], []],
  };
}

test('a failed combined check blocks review until an approved repair and fresh test both finish',
  {timeout:90000},()=>withTeamWeb(files,async web=>{
    const plan=planFor(web.sourceId,'e');
    const {id}=plan;
    plan.concurrency=1;
    plan.requestLimit=20;
    const file='package.json';
    plan.tasks=[
      {...plan.tasks[0],brief:'Prepare the manifest.',files:[file]},
      {...plan.tasks[3],dependsOn:['t1']},
      {...plan.tasks[4],brief:'Read the final manifest.'},
    ];
    const feedback='Repair the incomplete name field.';
    const change=(from,to)=>[['edit',{file_path:file,old_string:from,new_string:to}]];
    const original=files[file].trim(), bad='{"name":', fixed='{"name":"repaired"}';
    const check=replies(web.initial).t4;
    const wave=await web.start(plan,{
      t1:[[read(file)],change(original,bad),[]],
      t4:[...check,...check],
      repair:[[read(file)],change(bad,fixed),[]],
      t5:[[read(file)],[]],
    },feedback);
    wave.release();
    const stopped=await web.until(id,t=>t.status==='waiting');
    assert.equal(stopped.canRepair,true);
    assert.equal(task(stopped,'t4').evidence.status,'failed');
    assert.equal(task(stopped,'t5').status,'blocked');
    assert.equal(web.attempts(),5);
    const repair={action:'repair',id,feedback,revision:stopped.revision};
    await web.post(repair);
    await web.post(repair,409);
    const waiting=await web.until(id,t=>t.status==='waiting' && t.round===1);
    assert.equal(waiting.canRepair,false);
    assert.equal(task(waiting,'t4').evidence.status,'passed');
    assert.notEqual(task(waiting,'t4').sessionId,task(stopped,'t4').sessionId);
    assert.equal(task(waiting,'t5').status,'approval');
    assert.equal(task(waiting,'repair').status,'passed');
    assert(!JSON.stringify(waiting).includes(feedback));
    assert.equal(readFileSync(join(waiting.tree,file),'utf8'),fixed+'\n');
    assert(successfulResults(wave.calls.t5[1],1).includes('repaired'));
    await web.post({...repair,revision:waiting.revision},409);
    await web.post({action:'approve',id,taskId:'t5',revision:waiting.revision});
    const done=await web.until(id,t=>t.status==='completed');
    assert.equal(done.requests,12);
    assert.equal(web.attempts(),12);
    assert.deepEqual(wave.order.slice(5),['repair','repair','repair','t4','t4','t5','t5']);
    web.unchanged();
  }));

test('reading only an earlier change cannot approve a repair that restored a different file to HEAD',
  {timeout:90000},()=>withTeamWeb(files,async web=>{
    const plan=planFor(web.sourceId,'7');
    plan.tasks=[plan.tasks[0],plan.tasks[1],{...plan.tasks[4],dependsOn:['t1','t2']}];
    const feedback='Restore the hourly rate to its initial value.';
    const steps=replies(web.initial);
    steps.t5=[...steps.t5,...steps.t5];
    steps.repair=[[read(rate)],[edit(rate,7,5)],[]];
    const wave=await web.start(plan,steps,feedback);
    wave.release();
    const waiting=await web.until(plan.id,t=>t.status==='waiting');
    assert.equal(waiting.canRepair,true);
    await web.post({action:'repair',id:plan.id,revision:waiting.revision,feedback});
    const failed=await web.until(plan.id,(t,s)=>t.status==='failed' && !s.busy);
    assert.equal(failed.code,'review_failed');
    assert.equal(task(failed,'t5').status,'failed');
    assert.equal(readFileSync(join(failed.tree,rate),'utf8'),files[rate]);
    assert.equal(readFileSync(join(failed.tree,fee),'utf8'),version(3)+'\n');
    assert.equal(failed.requests,13);
    assert.equal(web.attempts(),13);
    web.unchanged();
  }));

test('a fresh write of identical bytes is not an implementation', {timeout:60000},()=>withTeamWeb(files,async web=>{
  const plan=planFor(web.sourceId,'8');
  plan.concurrency=1;
  plan.tasks=[plan.tasks[0],{...plan.tasks[4],dependsOn:['t1']}];
  const wave=await web.start(plan,{t1:[[read(fee)],[['write',{file_path:fee,content:files[fee]}]],[]]});
  wave.release();
  const failed=await web.until(plan.id,(t,s)=>t.status==='failed' && !s.busy);
  assert.equal(failed.code,'task_failed');
  assert.equal(failed.requests,3);
  assert.equal(web.attempts(),3);
  assert.equal(readFileSync(join(failed.tree,fee),'utf8'),files[fee]);
}));

test('an added file survives review but external edits invalidate the owner decision',
  {timeout:90000},()=>withTeamWeb(files,async web=>{
    const plan=planFor(web.sourceId,'f'), file='src/extra.js';
    plan.concurrency=1;
    plan.tasks=[{...plan.tasks[0],files:[file]}, {...plan.tasks[4],dependsOn:['t1']}];
    const wave=await web.start(plan,{t1:[[['write',{file_path:file,content:version(8)}]],[]],t5:[[read(file)],[]]});
    wave.release();
    const waiting=await web.until(plan.id,t=>t.status==='waiting');
    const path=join(waiting.tree,file);
    assert.equal(readFileSync(path,'utf8').trim(),version(8));
    writeFileSync(path,'owner edit');
    const approval={action:'approve',id:plan.id,taskId:'t5',revision:waiting.revision};
    assert.deepEqual(await web.post(approval,409),{error:'stale'});
    await web.post({action:'cancel',id:plan.id});
    assert.equal(readFileSync(path,'utf8'),'owner edit');
    assert.equal(web.attempts(),4);
  }));

function successfulResults(body, count) {
  const found = results(body);
  assert.equal(found.length, count);
  assert(found.every(result => !result.is_error), 'native tool failed');
  return found.flatMap(result => result.content).map(block => block.text).join('\n');
}

function assertConcurrent({ held, team, order }) {
  assert.deepEqual([...held.keys()].sort(), ['t1', 't2']);
  assert.equal(order.length, 2);
  assert.equal(team.status, 'running');
  assert.equal(team.requests, 2);
  assert.deepEqual(statuses(team), { t1: 'running', t2: 'running', t3: 'waiting', t4: 'waiting', t5: 'waiting' });
  assert.equal(task(team, 't1').requests, 1);
  assert.equal(task(team, 't2').requests, 1);
}

function assertExecution(web, plan, team, { calls, order }) {
  assert.equal(team.requestLimit, plan.requestLimit);
  assert.equal(team.requests, 12);
  assert.equal(web.attempts(), team.requests);
  assert.deepEqual(order.slice(0, 6).sort(), ['t1', 't1', 't1', 't2', 't2', 't2']);
  assert.deepEqual(order.slice(6), ['t3', 't3', 't4', 't4', 't5', 't5']);
  const ids = team.tasks.map(row => row.sessionId);
  assert(ids.every(id => id && id !== plan.sourceId));
  assert.equal(new Set(ids).size, 5);
  for (const row of team.tasks) {
    assert.equal(row.requests, calls[row.id].length);
    assert(!blocks(calls[row.id][0]).some(b => ['tool_result', 'tool_use'].includes(b.type)),
      'inherited tool history in ' + row.id);
    assert(!Object.hasOwn(row, 'brief'));
  }

  for (const [id, before] of [['t1', 2], ['t2', 5]]) {
    assert(successfulResults(calls[id][1], 1).includes(version(before)));
    successfulResults(calls[id][2], 2);
    assert(!blocks(calls[id][0]).some(block => block.text?.includes(note)));
  }
  assert(blocks(calls.t3[0]).some(block => block.text?.includes(note)), 'missing owner note in the next wave');
  const combined = successfulResults(calls.t3[1], 2);
  assert(combined.includes(version(3)) && combined.includes(version(7)), 'integrator missed an edit');
  assert.match(successfulResults(calls.t4[1], 1), /# pass 1\s+# fail 0/);
  const tester = task(team, 't4');
  assert.deepEqual(tester.evidence, { status: 'passed', passed: 1, failed: 0, checks: 1, stale: false });
  const events = web.events(), turns = events.filter(event => event.reason);
  assert.deepEqual(events.filter(event => event.shell), [
    { id: tester.sessionId, shell, command: manifestCheck, ok: true },
  ]);
  assert.deepEqual(turns.map(turn => turn.id).sort(), ids.sort());
  assert(turns.every(turn => turn.reason === 'completed' && turn.cwd === team.tree &&
    turn.workspace && turn.workspace === turns[0].workspace));
  for (const body of calls.t5) {
    const added = blocks(body).filter(block => block.type === 'tool_addition').map(block => block.tool);
    const tools = [...body.tools, ...added].map(tool => tool.name);
    assert(tools.includes('read') && tools.every(name => ['read', 'glob', 'grep'].includes(name)));
  }
  assert(successfulResults(calls.t5[1], 1).includes(version(3)), 'reviewer missed the edited fee');
}

test('a team shares one worktree and budget through parallel edits, integration, tests and owner review',
  { timeout: 120000 }, () => withTeamWeb(files, async web => {
    const { initial, post, sourceId, until, git, pool } = web;
    const plan = planFor(sourceId, 'a'), { id } = plan;
    const start = { action: 'start', plan };
    assert.deepEqual(initial.teams, []);
    await post(start, [401, 403], { cookie: '' });
    await post(start, 403, { 'x-orbit-teams': '' });
    // The native web host refuses foreign origins before the JSON handler.
    await post(start, [403], { origin: 'http://example.invalid' });
    assert.deepEqual((await post()).teams, []);
    assert.equal(web.attempts(), 0);

    const wave = await web.start(plan, replies(initial));
    assertConcurrent(wave);
    const annotated = await post({ action: 'note', id, revision: wave.team.revision, text: note });
    assert.equal(annotated.busy, true);
    assert.deepEqual(annotated.teams[0].notes.map(item => item.text), [note]);
    assert(annotated.teams[0].revision > wave.team.revision);
    wave.release();

    const waiting = await until(id, team => team.status === 'waiting');
    assert.deepEqual(statuses(waiting), { t1: 'passed', t2: 'passed', t3: 'passed', t4: 'passed', t5: 'approval' });
    assertExecution(web, plan, waiting, wave);
    const approval = { action: 'approve', id, taskId: 't5', revision: waiting.revision };
    assert.deepEqual(await post({ ...approval, revision: wave.team.revision }, 409), { error: 'stale_revision' });
    assert.equal((await post()).teams[0].status, 'waiting');
    await post(approval);
    const done = await until(id, (team, board) => team.status === 'completed' && !board.busy);
    assert(done.tasks.every(row => row.status === 'passed'));
    assert.equal(done.requests, waiting.requests);
    const events = web.events();
    for (const row of done.tasks)
      assert.equal(events.findLast(event => event.id === row.sessionId && event.status)?.status, 'idle', row.id);
    assert.deepEqual((await post()).sources, [sourceId]);
    assert(['stale_id', 'id_conflict'].includes((await post(start, 409)).error));

    const tree = join(pool, 'orbit-' + id);
    assert.equal(done.tree, tree);
    assert.equal(done.branch, 'orbit/' + id);
    assert.deepEqual(readdirSync(pool), ['orbit-' + id]);
    assert.equal(git(tree, 'branch', '--show-current'), done.branch);
    assert.equal(git(tree, 'rev-parse', 'HEAD'), web.base);
    assert.equal(git(tree, 'status', '--porcelain', '--untracked-files=all'), ' M ' + fee + '\n M ' + rate);
    assert.equal(readFileSync(join(tree, fee), 'utf8'), version(3) + '\n');
    assert.equal(readFileSync(join(tree, rate), 'utf8'), version(7) + '\n');
    web.unchanged();

    const restored = await web.restart();
    const [prior] = restored.initial.teams;
    assert.equal(prior.id, id);
    assert.equal(prior.historical, true);
    assert.equal(prior.status, 'completed');
    assert.equal(prior.requests, done.requests);
    assert.equal(prior.tree, undefined);
    const history = JSON.stringify(restored.initial.teams);
    for (const text of [note, plan.title, fee, rate, ...plan.tasks.flatMap(t => [t.title, t.brief])])
      assert(!history.includes(text), 'private team data in history');
    assert.deepEqual(await restored.post({ action: 'start', plan: planFor(restored.sourceId, 'a') }, 409),
      { error: 'stale_id' });
    assert.equal(web.attempts(), 12);
  }));

test('cancel aborts both outstanding requests and restart interrupts a later team without replay',
  { timeout: 120000 }, () => withTeamWeb(files, async web => {
    const steps = replies(web.initial);
    const first = planFor(web.sourceId, 'b'), next = planFor(web.sourceId, 'c');
    const wave = await web.start(first, steps);
    assertConcurrent(wave);
    assert.deepEqual(await web.post({ action: 'start', plan: next }, 409), { error: 'busy' });
    await web.post({ action: 'cancel', id: first.id });
    const cancelled = await web.until(first.id, (team, snapshot) =>
      team.status === 'cancelled' && !snapshot.busy && !wave.held.size);
    assert.equal(cancelled.requests, 2);
    assert(cancelled.tasks.every(row => row.status === 'cancelled'));
    assert.equal(web.attempts(), 2);
    web.unchanged();

    const active = await web.start(next, steps);
    assertConcurrent(active);
    assert.notEqual(active.team.tree, cancelled.tree);
    const restored = await web.restart();
    const history = restored.initial.teams;
    assert.equal(history.find(team => team.id === first.id)?.status, 'cancelled');
    const interrupted = history.find(team => team.id === next.id);
    assert.equal(interrupted?.historical, true);
    assert.equal(interrupted.status, 'interrupted');
    assert(interrupted.tasks.every(row => row.status === 'interrupted'));
    assert.deepEqual(await restored.post({ action: 'start', plan: planFor(restored.sourceId, 'c') }, 409),
      { error: 'stale_id' });
    assert.equal(web.attempts(), 4);
  }));

test('reading a peer file does not grant edit access or satisfy an implementation task',
  { timeout: 90000 }, () => withTeamWeb(files, async web => {
    const plan = planFor(web.sourceId, 'd'), steps = replies(web.initial);
    steps.t1 = [[read(rate)], [edit(rate, 5, 99)], []];
    const wave = await web.start(plan, steps);
    assertConcurrent(wave);
    // Keep the legitimate owner suspended so neither a concurrent edit nor
    // a stale read can explain refusal of the exact replacement.
    wave.release(['t1']);
    const failed = await web.until(plan.id, (team, board) => team.status === 'failed' && !board.busy);
    assert.equal(task(failed, 't1').status, 'failed');
    assert.equal(task(failed, 't3').status, 'blocked');
    assert.equal(web.attempts(), 4);
    assert.equal(failed.requests, 4);
    assert(successfulResults(wave.calls.t1[1], 1).includes(version(5)));
    const attempted = results(wave.calls.t1[2]);
    assert.equal(attempted.length, 2);
    assert.equal(attempted[1].is_error, true);
    assert.equal(readFileSync(join(failed.tree, rate), 'utf8'), files[rate]);
    assert.equal(web.git(failed.tree, 'status', '--porcelain', '--untracked-files=all'), '');
  }));
