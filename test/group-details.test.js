import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { project } from '../scripts/harness.js';
import * as details from '../src/ui/thread-details.js';

const row = (id, state = 'idle', extra = {}) => ({id, title:id, state, canOpen:true, pending:false, ...extra});
const items = [
  row('a', 'running', {handle:'Atlas', minions:[row('m1', 'idle'), row('m2', 'running')]}),
  row('b', 'idle', {handle:'Nova'}),
];
const people = details.groupPeople(items);
const page = saved => ({localStorage:{values:new Map(saved), getItem(key) { return this.values.get(key) ?? null; },
  setItem(key, value) { this.values.set(key, value); }}});

test('the group pin docks only with room, floats on request and survives a reload', () => {
  const view = page(), panel = details.createGroupPanel(view);
  assert.deepEqual(panel.getSnapshot(), {pinned:true, closed:true});
  assert.equal(details.groupMode(panel.getSnapshot(), true, false), 'hidden');
  panel.set({closed:false});
  assert.equal(details.groupMode(panel.getSnapshot(), true, true), 'docked');
  assert.equal(details.groupMode(panel.getSnapshot(), false, false), 'hidden', 'never covers a narrow chat by itself');
  assert.equal(details.groupMode(panel.getSnapshot(), false, true), 'overlay');
  assert.equal(details.groupMode({pinned:false, closed:false}, true, true), 'overlay');
  assert.deepEqual(details.createGroupPanel(page([...view.localStorage.values])).getSnapshot(), {pinned:true, closed:false});
  assert.deepEqual(details.createGroupPanel(page([[details.groupPanelKey, '{bad']])).getSnapshot(), {pinned:true, closed:true});
  const blocked = details.createGroupPanel({localStorage:{getItem() { throw Error(); }, setItem() { throw Error(); }}});
  blocked.set({pinned:false});
  assert.equal(blocked.getSnapshot().pinned, false);
});

test('people, minions and models come from the room and count each chat once', () => {
  assert.deepEqual(people.map(person => [person.name, person.parent]),
    [['@Atlas', undefined], ['@Nova', undefined], ['m1', '@Atlas'], ['m2', '@Atlas']]);
  assert.deepEqual(details.groupMinions(people).map(person => person.name), ['m2','m1']);
  const facts = id => ({modelSelection:{next:{model:id.startsWith('m') ? 'helper' : 'deepseek-v4-pro', reasoningEffort:'high'}}});
  assert.deepEqual(details.groupModels(people, facts).map(item => [item.model, item.effort, item.names]), [['V4 Pro','High',['@Atlas','@Nova']]]);
  assert.deepEqual(details.groupModels(people, () => ({})), []);
});

test('usage adds recorded totals only and says how many chats reported', () => {
  const values = {a:{tokenUsage:{uncachedInputTokens:100, outputTokens:20, cacheReadTokens:300, cacheWriteTokens:0}, contextPressure:{pressureTokens:14, contextWindow:100}},
    m1:{tokenUsage:{uncachedInputTokens:100, outputTokens:5, cacheReadTokens:0}}};
  const usage = details.groupUsage(people, id => values[id] ?? {});
  assert.deepEqual(usage.total, {input:200, output:25, cached:300, written:0, hit:'60%'});
  assert.deepEqual([usage.known, usage.chats, usage.fullest.name, usage.fullest.percent], [2, 4, '@Atlas', 14]);
  assert.equal(details.groupUsage(people, () => ({})), null);
  const list = {byId:{a:{projectionValues:{tokenUsage:1, goal:2}}}, projectionsBySession:{a:{values:{goal:3}}}};
  assert.deepEqual(details.sessionFacts(list, 'a'), {tokenUsage:1, goal:3});
  assert.deepEqual(details.sessionFacts({}, 'a'), {});
});

test('tasks keep open work and drop finished goals and lists', () => {
  const values = {a:{goal:{goal:{objective:'Ship', phase:'active'}}, todos:[{content:'x', status:'completed'}, {content:'y', status:'in_progress'}]},
    b:{goal:{goal:{objective:'Old', phase:'complete'}}, todos:[{content:'z', status:'completed'}]}};
  const tasks = details.groupTasks(people, id => values[id] ?? {});
  assert.deepEqual(tasks.map(({name, title, step, done, total}) => [name, title, step, done, total]), [['@Atlas','Ship','y',1,2]]);
});

test('jobs belong to this project, appear once and put running work first', () => {
  const job = (id, owner, status, extra) => ({id, owner, status, label:'run '+id, startedAt:1, ...extra});
  const shared = job('other', undefined, 'running');
  const rows = {a:[job('1', 'a', 'completed', {exitCode:2, finishedAt:9}), job('2', 'a', 'running', {description:'Vite'}), shared],
    b:[shared, job('2', 'a', 'running'), job('3', 'zzz', 'running')]};
  const jobs = details.groupJobs(rows, people);
  assert.deepEqual(jobs.map(item => [item.id, item.title, item.live, item.failed, item.result]),
    [['2','Vite',true,false,null], ['1','run 1',false,true,'Failed']]);
  assert.deepEqual(details.groupJobs(undefined, people), []);
  assert.deepEqual([5e3, 86e3, 3.7e6, 9e7].map(details.duration), ['5s','1m 26s','1h 1m','1d 1h']);
});

test('lineage lists each branch once under its source', () => {
  const root = {id:'a', title:'A', children:[{id:'b', title:'B', children:[{id:'c', title:'Try C', children:[]}]}]};
  const found = details.groupLineage(people, () => ({root}));
  assert.deepEqual(found.map(item => [item.title, item.from, !!item.row]), [['@Nova','@Atlas',true], ['Try C','@Nova',false]]);
});

test('the private panel docks by window and conversation width, not the chat column', () => {
  const css = readFileSync(join(project, 'src/ui/thread-details.css'), 'utf8');
  assert.match(css, /@media \(min-width:1080px\)[\s\S]{0,260}var\(--td-center,0px\) - 800px/);
  assert.equal(details.dockWidth, 1080);
});
