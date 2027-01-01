import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { chatStyle } from '../scripts/chat-style.js';
import { harness, project } from '../scripts/harness.js';
import { mountStudioPicker } from '../scripts/studio-picker.js';
import { arrange, describeModel, order, providerCount } from '../src/ui/studio-picker.js';

const file = 'node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js';
const original = readFileSync(join(harness().root, file), 'utf8').replaceAll('\r\n', '\n');
const group = (id, name, ...models) => ({ id, name, models });
const catalog = () => [
  group('deepseek-account', 'DeepSeek Account',
    { id: 'flash', name: 'DeepSeek-V4.1-Flash', badge: { text: '1214', tone: 'info' },
      reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }] } },
    { id: 'pro', name: 'DeepSeek-V4-Pro' }),
  group('opencode-go', 'opencode-go', { id: 'ds-flash', name: 'DeepSeek V4.1 Flash 1214' }),
  group('isoquant', 'isoquant', { id: 'fast', name: 'deepseek-v4.1-flash-1017-fast' }, { id: 'glm', name: 'glm-5.3-flash' }),
  group('openrouter', 'openrouter', { id: 'latest', name: 'DeepSeek: DeepSeek Flash Latest' }),
];

test('equal variants from different providers become explicit routes without losing a model', () => {
  const families = arrange(catalog());
  assert.deepEqual(families.map(f => [f.name, f.tags, f.routes.map(r => r.label)]), [
    ['DeepSeek V4.1 Flash', ['1214'], ['DeepSeek Account', 'opencode-go']],
    ['DeepSeek V4 Pro', [], ['DeepSeek Account']],
    ['DeepSeek V4.1 Flash', ['1017-fast'], ['isoquant']],
    ['GLM 5.3 Flash', [], ['isoquant']],
    ['DeepSeek Flash', ['Latest'], ['openrouter']],
  ]);
  assert.equal(order(families).length, 6);
  assert.deepEqual(families.flatMap(f => f.routes.map(r => r.index)), [0, 1, 2, 3, 4, 5]);
  assert.equal(providerCount(catalog()), '4 providers');
  assert.equal(providerCount([group('a', 'a', {}), group('b', 'b')]), '1 provider');
});

test('distinct builds, badges and unfamiliar names stay distinct and readable', () => {
  const key = (...args) => describeModel(...args).key;
  assert.notEqual(key('DeepSeek V4.1 Flash'), key('DeepSeek V4.1 Flash', '1214'));
  assert.notEqual(key('DeepSeek V4 Flash (free)'), key('DeepSeek V4 Flash'));
  assert.notEqual(key('Fast: Tiny 1'), key('Slow: Tiny 1'));
  assert.equal(key('deepseek/deepseek-v4-pro'), key('DeepSeek-V4-Pro'));
  assert.equal(describeModel('claude-opus-5-6').name, 'claude-opus-5-6');
  assert.equal(describeModel('GPT-5.5 Codex').name, 'GPT-5.5 Codex');
  assert.equal(describeModel('Fast: Tiny 1').name, 'Fast: Tiny 1');
  assert.deepEqual(describeModel('DeepSeek V4 Flash 1214', '1214').tags, ['1214']);
});

test('duplicate names and provider labels keep an identifying ID', () => {
  const same = arrange([group('a', 'A', { id: 'x', name: 'GLM 5' }, { id: 'y', name: 'glm-5' })]);
  assert.deepEqual(same.map(f => f.routes[0].label), ['A · x', 'A · y']);
  const twins = arrange([group('a', 'Local', { id: 'x', name: 'GLM 5' }), group('b', 'Local', { id: 'x', name: 'GLM 5' })]);
  assert.deepEqual(twins[0].routes.map(r => r.label), ['Local (a)', 'Local (b)']);
  assert.equal(arrange([group('a', 'A', { id: 'x' })]), null);
});

test('the mount is limited to one package, rejects drift and leaves the trigger alone', () => {
  assert.equal(mountStudioPicker('chat', 'x', assert.fail), 'x');
  assert.throws(() => mountStudioPicker('model-selection', 'changed', () => {}), /unique model picker anchor/);
  const included = [];
  const revised = mountStudioPicker('model-selection', original, name => included.push(name));
  assert.deepEqual(included, ['ui/studio-picker.jsx']);
  const trigger = text => text.slice(text.indexOf('`button`,{ref:triggerRef'), text.indexOf('open&&(0,react_jsx_runtime.jsx)(Portal'));
  assert(trigger(original).length > 500);
  assert.equal(trigger(revised), trigger(original));
  assert.throws(() => mountStudioPicker('model-selection', revised, () => {}), /unique model picker anchor/);
});

// Run the patched host component with a small hook runtime. Effects are not
// run: they only place focus and scroll. Catalog and services are simulated.
function open({ groups = catalog(), current = { provider: 'opencode-go', model: 'ds-flash' }, pending = null, breakPicker = false } = {}) {
  const source = mountStudioPicker('model-selection', original, () => {});
  const head = 'function ModelSelect({locked,';
  let factory;
  const text = source.replace(head, () => 'exports.ModelSelect=ModelSelect;' + head)
    .replace('OrbitPicker.arrange(filteredGroups,resolveText)', call => breakPicker ? 'null' : call);
  const slots = [];
  let at = 0;
  const hook = init => { const i = at++; if (!(i in slots)) slots[i] = init(i); return slots[i]; };
  const Fragment = Symbol('fragment');
  const el = (type, props, ...children) => ({ type, props: { ...props, ...children.length && { children } } });
  const react = {
    Fragment, createElement: el,
    useState: v => hook(i => [typeof v === 'function' ? v() : v, next => {
      slots[i][0] = typeof next === 'function' ? next(slots[i][0]) : next;
    }]).slice(),
    useRef: v => hook(() => ({ current: v })), useId: () => 'm', useMemo: fn => { at++; return fn(); },
    useCallback: fn => { at++; return fn; }, useEffect: () => { at++; }, useLayoutEffect: () => { at++; },
    useSyncExternalStore: (_, get) => { at++; return get(); }, forwardRef: v => v,
  };
  const names = new Proxy({}, { get: (_, name) => String(name) });
  const modules = { react, 'react/jsx-runtime': { Fragment, jsx: (type, props) => el(type, props), jsxs: (type, props) => el(type, props) } };
  new Function('window', text)({ __ModuleLoader__: { load: m => { factory = m.factory; } } });
  const { ModelSelect } = factory(id => modules[id] ?? (id.includes('primitives') ? names : new Proxy(class {}, {
    get: (target, name) => target[name] ?? class {},
  })));
  const state = { current, groups, failures: [], status: 'ready', pending, error: null };
  const chosen = [];
  const seen = [];
  const props = {
    locked: false, available: true, load() {}, select: async s => { chosen.push(s); }, resolveText: String,
    directory: { subscribe() {}, getSnapshot: () => state }, t: key => key,
    renderSlot: (name, owner, options) => { seen.push([name, owner]); return options?.fallback ?? null; },
    useProjection: () => false, useMobile: () => false, useDocumentPortal: () => 'portal',
  };
  const all = (node, test, out = []) => {
    if (Array.isArray(node)) node.forEach(child => all(child, test, out));
    else if (node?.props) {
      if (typeof node.type === 'function') return all(node.type(node.props), test, out);
      if (test(node)) out.push(node);
      all(node.props.children, test, out);
    }
    return out;
  };
  const words = node => Array.isArray(node) ? node.map(words).join('') : typeof node === 'string' ? node
    : node?.props ? words(typeof node.type === 'function' ? node.type(node.props) : node.props.children) : '';
  let tree;
  const render = () => { at = 0; tree = ModelSelect(props); };
  const find = test => all(tree, test);
  const options = () => find(n => n.props.role === 'menuitemradio');
  const key = name => {
    const search = find(n => n.type === 'Input')[0];
    search.props.ref.current = { focus() {} };
    find(n => n.props.onKeyDown)[0].props.onKeyDown({ key: name, target: search.props.ref.current, nativeEvent: {}, preventDefault() {} });
    render();
  };
  render();
  find(n => n.props['aria-haspopup'] === 'menu')[0].props.onClick();
  render();
  const cells = find(n => n.props.role === 'menuitem');
  if (cells.length) { cells[0].props.onClick(); render(); }
  return { find, options, key, words, chosen, seen, render,
    type(value) { find(n => n.type === 'Input')[0].props.onChange({ target: { value } }); render(); },
    active: () => find(n => n.props['data-highlighted'] === '')[0]?.props };
}

test('the rendered menu exposes every route and submits the exact provider and model', () => {
  const ui = open();
  assert.equal(ui.options().length, 6);
  assert.deepEqual(ui.options().filter(n => n.props['aria-checked']).map(n => n.props['data-provider-id']), ['opencode-go']);
  for (const [i, node] of ui.options().entries()) assert.equal(node.props.id, 'm-model-' + i);
  for (const { name } of catalog().flatMap(g => g.models))
    assert(ui.options().some(n => n.props.title.startsWith(name + ' · ')), name);
  const ids = new Set(ui.find(n => n.props.id).map(n => n.props.id));
  for (const n of ui.find(n => n.props['aria-labelledby']))
    for (const id of n.props['aria-labelledby'].split(' ')) assert(ids.has(id), id);
  assert.match(ui.words(ui.find(n => n.props.className === 'qc-picker-head')[0]), /Choose model4 providers/);
  assert(ui.seen.some(([name, owner]) => name === 'conversation.input.model.label' && owner.placement === 'option'));
  ui.options()[0].props.onClick();
  assert.deepEqual(ui.chosen, [{ provider: 'deepseek-account', model: 'flash' }]);
});

test('search covers providers and builds, and the keyboard follows the grouped order', () => {
  const ui = open();
  assert.equal(ui.active()['data-provider-id'], 'opencode-go');
  ui.key('ArrowDown');
  assert.equal(ui.active()['data-model-id'], 'pro');
  assert.equal(ui.find(n => n.type === 'Input')[0].props['aria-activedescendant'], ui.active().id);
  ui.key('ArrowUp'); ui.key('ArrowUp');
  assert.equal(ui.active()['data-provider-id'], 'deepseek-account');
  ui.type('1214');
  assert.equal(ui.options().length, 2);
  ui.type('openrouter');
  assert.deepEqual(ui.options().map(n => n.props['data-model-id']), ['latest']);
  ui.key('Enter');
  assert.deepEqual(ui.chosen, [{ provider: 'openrouter', model: 'latest' }]);
  ui.type('nothing-here');
  assert.equal(ui.options().length, 0);
  assert(ui.find(n => n.props.role === 'status').length);
});

test('a pending choice disables every route, and unreadable data uses the native rows', () => {
  const busy = open({ pending: { provider: 'isoquant', model: 'glm' } });
  assert(busy.options().every(n => n.props.disabled));
  assert.equal(busy.find(n => n.type === 'StateDot').length, 2); // Trigger and row.
  const native = open({ breakPicker: true });
  assert.equal(native.options().length, 6);
  assert.equal(native.find(n => String(n.props.className).startsWith('qc-picker-r')).length, 0);
  native.options()[3].props.onClick();
  assert.deepEqual(native.chosen, [{ provider: 'isoquant', model: 'fast' }]);
});

test('the styles resolve against the pinned module classes', () => {
  const css = chatStyle(readFileSync(join(project, 'src/ui/studio-picker.css'), 'utf8'), [original]);
  assert.doesNotMatch(css, /ModelSelect__/);
  assert.deepEqual(transformSync(css, { loader: 'css', logLevel: 'silent' }).warnings, []);
});
