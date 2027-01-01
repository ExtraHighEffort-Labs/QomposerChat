import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTask, availableChecks, draftTasks, newTeamDraft, previewProblem, previewTeam,
  removeTask, sharedFiles, sourceChoices,
} from '../src/ui/team-draft.js';

const id = 'a'.repeat(32);
const choices = [{ id:'source', workspace:'workspace', label:'Project · Main' }];
const checks = [{ id:'node-test', label:'Node', command:'node --test' }];
const snapshot = { concurrency:2, busy:false, teams:[] };
const preview = draft => previewTeam(draft, choices, checks, snapshot.concurrency);
const order = review => review.waves.map(wave => wave.map(task => task.id));

function draft() {
  const input = newTeamDraft(id, choices, 2);
  input.title = '  Billing  ';
  Object.assign(input.tasks[0], { title:'Interface', brief:'Add the form.', files:'src/ui.js' });
  return input;
}

function add(input, role, fields) {
  const tasks = addTask(input.tasks, role);
  const added = tasks.find(task => !input.tasks.includes(task));
  Object.assign(added, fields);
  input.tasks = tasks;
  return added;
}

test('the editor only offers eligible parent sessions and disambiguates duplicate titles', () => {
  const row = { id:'one', project:{ title:'Project', workspaceId:'p' }, title:'Chat', canOpen:true };
  const rows = [row, { ...row, id:'two' }, { ...row, id:'child', parent:'Chat' },
    { ...row, id:'old', canOpen:false }, { ...row, id:'ineligible' }];
  const sources = sourceChoices(rows, ['one','two','child','old']);
  assert.deepEqual(sources.map(item => item.id), ['one','two']);
  assert.notEqual(sources[0].label, sources[1].label);
  assert.equal(newTeamDraft(id, sources, 4).sourceId, '');
  assert.equal(newTeamDraft(id, [], 1).concurrency, 1);
  assert.equal(newTeamDraft(id, choices, 1).sourceId, 'source');
  assert.throws(() => previewTeam(draft(), [], checks, 2), /available source/);
});

test('preview runs independent work before pausing for an earlier owner gate',()=>{
  const input=draft();
  input.concurrency=1;
  input.tasks[0].gate='approval';
  add(input,'implementer',{title:'Second',brief:'Join.',files:'two',dependsOn:['t1']});
  add(input,'researcher',{title:'Third',brief:'Read.'});
  assert.deepEqual(order(preview(input)),[['t1'],['t3'],['t2'],['t4']]);
});

test('preview is a detached canonical plan with a mandatory final approval and no implicit tests', () => {
  const input = draft();
  input.tasks[0].files = 'src/ui.js\r\n\r\nsrc/space here.js\n';
  Object.assign(input, { requestLimit:'4', minutes:'10', concurrency:'1' });
  const { plan, commands } = preview(input);
  assert.equal(plan.title, 'Billing');
  assert.deepEqual([plan.requestLimit, plan.minutes, plan.concurrency], [4,10,1]);
  assert.deepEqual(plan.tasks[0].files, ['src/ui.js','src/space here.js']);
  const [worker, reviewer] = plan.tasks;
  assert.equal(reviewer.role, 'reviewer');
  assert.equal(reviewer.gate, 'approval');
  assert.deepEqual(reviewer.dependsOn, [worker.id]);
  assert.deepEqual(reviewer.files, []);
  assert.equal(commands.size, 0);
  input.tasks[0].files = 'next.js';
  assert.equal(worker.files[0], 'src/ui.js');
  assert.equal(input.title, '  Billing  ');
});

test('new writers precede existing checks, which follow writers even after a role change', () => {
  const input = draft();
  const tester = add(input, 'tester', { check:'node-test' });
  const second = add(input, 'implementer', { title:'API', brief:'Wire up the API.', files:'src/api.js' });
  const review = preview(input);
  assert.deepEqual(order(review), [['t1','t2'],['t3'],['t4']]);
  assert.equal(review.plan.tasks[1].title, second.title);
  assert.equal(review.commands.get(tester.check), checks[0].command);
  assert.deepEqual(review.plan.tasks.at(-1).dependsOn, ['t1','t2','t3']);
  assert.deepEqual(review.plan.tasks[2].dependsOn, ['t1','t2']);
  assert.equal(review.plan.tasks[2].gate, 'tests');
  assert.equal('command' in review.plan.tasks[2], false);
  second.role = 'researcher';
  const changed = preview(input);
  assert.deepEqual(changed.plan.tasks[1].files, []);
  assert.deepEqual(changed.plan.tasks[2].dependsOn, ['t1']);
  assert.equal(second.files, 'src/api.js');
  tester.dependsOn = [second.id];
  assert.deepEqual(preview(input).plan.tasks[2].dependsOn, ['t1','t2']);
  input.concurrency = 1;
  assert.deepEqual(order(preview(input)), [['t1'],['t2'],['t3'],['t4']]);
});

test('shared assignments need an explicit order, even with one worker at a time', () => {
  const input = draft();
  const second = add(input, 'implementer', { title:'API', brief:'Wire up the API.', files:'src/ui.js' });
  input.concurrency = 1;
  assert.deepEqual(sharedFiles(draftTasks(input.tasks)), [['src/ui.js',['t1',second.id]]]);
  assert.throws(() => preview(input), { code:'file_conflict' });
  input.tasks[0].dependsOn = [second.id];
  input.tasks[0].role = 'integrator';
  second.gate = 'approval';
  const review = preview(input);
  assert.deepEqual(review.shared, [['src/ui.js',[second.id,'t1']]]);
  assert.deepEqual(order(review), [[second.id],['t1'],['t3']]);
  assert.equal(review.waves[0][0].gate, 'approval');
  second.dependsOn = ['t1'];
  assert.throws(() => preview(input), { code:'dependency_cycle' });
});

test('removing a task clears all old edges before its ID can be reused', () => {
  const input = draft();
  const second = add(input, 'implementer', { title:'API', brief:'Add routes.', files:'api.js' });
  input.tasks[0].dependsOn = [second.id];
  input.tasks = removeTask(input.tasks, second.id);
  assert.deepEqual(input.tasks[0].dependsOn, []);
  assert.equal(removeTask(input.tasks, 't1'), input.tasks);
  const replacement = add(input, 'tester', { check:'node-test' });
  assert.equal(second.id, replacement.id);
  assert.deepEqual(order(preview(input)), [['t1'],[replacement.id],['t3']]);
  assert.equal(removeTask(input.tasks, 't8'), input.tasks);
  for (let i = 0; i < 9; i++) input.tasks = addTask(input.tasks, 'implementer');
  assert.equal(input.tasks.length, 8);
  assert.equal(new Set(input.tasks.map(task => task.id)).size, 8);
  assert.equal(input.tasks.at(-1).role, 'reviewer');
});

test('preview rejects invalid budgets, hidden file changes and unavailable commands', () => {
  for (const patch of [{ requestLimit:'3' }, { minutes:'0' }, { minutes:'1.5' }, { concurrency:'3' }])
    assert.throws(() => preview({ ...draft(), ...patch }));
  const input = draft();
  const tester = add(input, 'tester', {});
  assert.throws(() => preview(input), { code:'invalid_check' });
  tester.check = 'node-test';
  assert.throws(() => previewTeam(input, choices, [], 2), /available check/);
  assert.deepEqual(availableChecks([...checks, ...checks, { id:'other', command:'test' }]), []);
  assert.deepEqual(availableChecks([{ ...checks[0], command:' ' }]), []);
  assert.throws(() => preview({ ...input, requestLimit:5 }), { code:'invalid_request_limit' });
  for (const files of ['src/ui.js ', '../app', '*.js', 'src/ui.js\nsrc/ui.js']) {
    input.tasks[0].files = files;
    assert.throws(() => preview(input));
  }
});

test('an owner cannot launch a stale preview after the host changes the command, source or limits', () => {
  const input = draft();
  add(input, 'tester', { check:'node-test' });
  const review = preview(input);
  const issue = (patch = {}, sources = choices, presets = checks) =>
    previewProblem(review, sources, presets, { ...snapshot, ...patch });
  assert.equal(issue(), '');
  assert.ok(issue({}, []));
  assert.ok(issue({}, [{ ...choices[0], workspace:'different' }]));
  assert.ok(issue({}, choices, []));
  assert.ok(issue({}, choices, [{ ...checks[0], command:'different' }]));
  for (const patch of [{ busy:true }, { concurrency:1 }, { historyUnavailable:true },
    { teams:[{ id }] }, { error:'unconfirmed' }]) assert.ok(issue(patch));
});
