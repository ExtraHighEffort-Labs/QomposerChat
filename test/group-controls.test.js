import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, transformSync } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/ui/group-controls.jsx', import.meta.url))],
  bundle: true, write: false, format: 'iife', globalName: 'Out', logLevel: 'silent',
  jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
});
const load = (React) => new Function('React', outputFiles[0].text + '\nreturn Out;')(React);

const models = [{ provider: 'p', model: 'm1', label: 'V4 Pro', efforts: ['low', 'high'] },
  { provider: 'p', model: 'm2', label: 'V4 Flash', efforts: ['low'] }];
const atlas = { sessionId: 'a', handle: 'Atlas', name: 'Atlas', role: 'Reviewer', provider: 'p', model: 'm1', effort: 'high', status: 'idle' };
const nova = { ...atlas, sessionId: 'b', handle: 'Nova', name: 'Nova', role: null };
const live = (model, reasoningEffort) => ({ modelSelection: { next: { provider: 'p', model, reasoningEffort } } });

function setup({ members = [atlas, nova], recipients = members, values = {}, ctx } = {}) {
  const calls = [], log = [], stores = new Map();
  let hooks, at, effects, nodes;
  const element = { addEventListener() {}, removeEventListener() {}, showPopover() {}, querySelector: () => null, focus() {},
    hidePopover() {} };
  const effect = (fn, deps) => {
    const i = at++, old = hooks[i];
    if (!old || !deps || deps.some((dep, n) => !Object.is(dep, old[n]))) effects.push(fn);
    hooks[i] = deps ?? null;
  };
  const React = {
    Fragment: 'fragment',
    createElement: (type, p, ...children) => ({ type, props: { ...p, ...(children.length && { children: children.length===1?children[0]:children }) } }),
    useState(initial) {
      const i = at++, own = hooks;
      if (!(i in own)) own[i] = initial;
      return [own[i], (value) => { own[i] = value; }];
    },
    useRef(current) { return hooks[at++] ??= { current }; },
    useId() { return hooks[at++] ??= 'id' + stores.size; },
    useCallback: (fn) => fn, useMemo: (fn) => fn(),
    useSyncExternalStore: (_, get) => get(),
    useEffect: effect,
    useLayoutEffect: effect,
  };
  const state = { phase: 'ready', byId: { a: {}, b: {} },
    projectionsBySession: { a: { state: 'ready', values: values.a ?? {} }, b: { state: 'ready', values: values.b ?? {} } } };
  const group = { snapshot: { members, models }, refresh: async () => { log.push('refresh'); return group.snapshot; },
    act: async (input) => { calls.push(input); if (group.fail) throw Object.assign(Error('raw'), { code: group.fail }); } };
  const props = { group, recipients, onDetails: (member) => log.push('details ' + member.sessionId),
    ctx: ctx ?? { sessions: { list: { getSnapshot: () => state, subscribe: () => () => {} },
      refreshProjections: async (id) => { log.push('read ' + id); } },
    get: (name) => name === 'uiWorkspace' ? { openSession: (id) => log.push('open ' + id) } : undefined } };
  const Out = load(React);
  function walk(node, path) {
    if (Array.isArray(node)) return node.map((item, i) => walk(item, path + '/' + (item?.props?.key ?? i))).join('');
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    if (typeof node.type === 'function') {
      const key = path + ':' + node.type.name + (node.props.key ?? '');
      if (!stores.has(key)) stores.set(key, []);
      hooks = stores.get(key);
      at = 0;
      return walk(node.type(node.props), key);
    }
    if (node.props.ref) node.props.ref.current = element;
    nodes.push(node);
    return node.text = walk(node.props.children, path + '/' + node.type);
  }
  function render() {
    nodes = [];
    effects = [];
    const text = walk({ type: Out.GroupControls, props }, '');
    for (const fn of effects) fn();
    const css = (name) => nodes.filter((node) => (node.props.className ?? '').split(' ').includes(name));
    return { text, css, button: (name) => css(name).find((node) => node.type === 'button').props,
      option: (name) => nodes.find((node) => node.props.role === 'option' && node.text.startsWith(name))?.props };
  }
  const open = (name) => { render().button('gc-' + name).onClick({ detail: 0 }); return render(); };
  return { ...Out, calls, log, group, props, render, open };
}
const settle = () => new Promise(setImmediate);

test('a model edit is offered only when the host would apply exactly that choice', () => {
  const { reaches, liveModel } = setup();
  const at = (model, effort) => ({ provider: 'p', model, effort });
  const same = at('m1', 'high');
  assert.equal(reaches(atlas, same, at('m1', 'low'), ['low', 'high']), true);
  assert.equal(reaches(atlas, same, at('m2', null), ['low']), true);
  // The chat moved privately. Repeating the saved record would do nothing.
  assert.equal(reaches(atlas, at('m2', 'low'), same, ['low', 'high']), false);
  assert.equal(reaches(atlas, at('m2', 'low'), at('m1', 'low'), ['low', 'high']), false);
  assert.deepEqual(liveModel(atlas, live('m2', 'low')), at('m2', 'low'));
  assert.deepEqual(liveModel(atlas, {}), same);
  assert.equal(liveModel({ ...atlas, model: null }, {}), null);
});

test('rendering and opening every panel writes nothing and shows one recipient', () => {
  const view = setup({ values: { a: { permissions: { currentValue: 'danger-full-access' } }, b: live('m2', 'low') } });
  let now = view.render();
  assert.equal(now.css('gc-control').length, 4);
  assert.match(now.button('gc-model')['aria-label'], /@Atlas: V4 Pro/);
  assert.match(now.button('gc-access')['aria-label'], /@Atlas: Full access/);
  for (const name of ['access', 'model', 'usage']) view.open(name);
  assert.deepEqual(view.calls, []);
  now.css('gc-recipient')[0].props.children.at(-1).props.onChange({ currentTarget: { value: 'b' } });
  now = view.render();
  assert.match(now.button('gc-model')['aria-label'], /@Nova: V4 Flash/);
  assert.match(now.button('gc-access')['aria-label'], /not reported/);
  assert.deepEqual(view.calls, []);
});

test('choosing a model sends one full update for the shown recipient', async () => {
  const view = setup({ values: { a: live('m1', 'high') } });
  const choice = view.open('model').option('V4 Flash');
  choice.onClick();
  choice.onClick();
  await settle();
  assert.deepEqual(view.calls, [{ action: 'update', sessionId: 'a', handle: 'Atlas', name: 'Atlas', role: 'Reviewer',
    provider: 'p', model: 'm2', effort: null }]);
  assert.match(view.render().text, /Saved for @Atlas/);
});

test('a changed roster, a busy agent and an unknown model never reach the host', async () => {
  const next = { provider: 'p', model: 'm2', effort: null };
  for (const [change, pick, code] of [[{ name: 'Lead' }, next, 'stale'], [{ status: 'running' }, next, 'agent_busy'],
    [{}, { ...next, model: 'gone' }, 'invalid_model'], [{}, { ...next, effort: 'high' }, 'invalid_model']]) {
    const view = setup();
    view.group.snapshot = { members: [{ ...atlas, ...change }, nova], models };
    await assert.rejects(view.changeModel({ ctx: view.props.ctx, group: view.group, member: atlas, next: pick }), { code });
    assert.deepEqual(view.calls, [], code);
  }
  const offline = setup();
  offline.group.refresh = async () => undefined;
  await assert.rejects(offline.changeModel({ ctx: offline.props.ctx, group: offline.group, member: atlas, next }), { code: 'unavailable' });
  const late = setup();
  late.group.fail = 'stale';
  await assert.rejects(late.changeModel({ ctx: late.props.ctx, group: late.group, member: atlas, next }), { code: 'stale' });
  assert.equal(late.calls.length, 1, 'a refused edit is not repeated');
  assert.deepEqual(late.log, ['refresh', 'refresh']);
});

test('access opens the exact chat and usage reads context only on request', () => {
  const view = setup({ recipients: [nova] });
  assert.equal(view.render().css('gc-recipient').length, 0);
  assert.deepEqual(view.log, []);
  view.open('access').button('gc-link').onClick();
  assert.deepEqual(view.log, ['open b']);
  view.open('usage');
  assert.deepEqual(view.log, ['open b', 'read b']);
  const full = setup({ recipients: [atlas], values: { a: { contextPressure: { projectedTokens: 80, contextWindow: 100 } } } });
  assert.match(full.open('usage').text, /80% used/);
  assert.deepEqual(full.log, []);
});

test('missing sessions and missing recipients stay quiet', () => {
  assert.equal(setup({ ctx: {} }).render().text, '');
  assert.equal(setup({ recipients: [] }).render().text, 'No matching agent');
  assert.equal(setup({ members: [] }).render().text, '');
});

test('control styles compile cleanly and stay scoped to their own classes', () => {
  const css = readFileSync(new URL('../src/ui/group-controls.css', import.meta.url), 'utf8');
  assert.deepEqual(transformSync(css, { loader: 'css', logLevel: 'silent' }).warnings, []);
  assert.doesNotMatch(css, /__/);
  for (const [, rule] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g))
    if (rule.includes('#root')) assert.match(rule, /\.gc-/, rule.trim());
});
