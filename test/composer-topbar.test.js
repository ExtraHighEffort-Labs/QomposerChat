import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { project } from '../scripts/harness.js';

// Mount the real registrations against an inert host. No session, browser or
// network is involved; components are inspected rather than rendered.
test('chat tools and its utilities use separate native list slots without losing a control', () => {
  const { outputFiles: [{ text }] } = buildSync({
    absWorkingDir: project, entryPoints: ['src/ui/studio.jsx'], write: false, bundle: true, format: 'iife',
    globalName: 'Studio', platform: 'browser', target: 'es2022',
    jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
  });
  const element = (type, props, ...children) => ({ type, props: { ...props, children } });
  const React = {
    createContext: () => ({Provider:'provider'}), createElement: element, Fragment: 'fragment', useState: (value) => [value, () => {}],
    useRef: () => ({}), useEffect() {}, useLayoutEffect() {}, useMemo: (fn) => fn(),
    useCallback: (fn) => fn, useSyncExternalStore: (_, get) => get(),
  };
  const { registerStudio: register } = new Function('React', text + '\nreturn Studio;')(React);
  const slots = [];
  const window = { document: { querySelector: () => null }, matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null } };
  globalThis.window = window;
  try {
    const ctx = {
      effect() {}, get: () => undefined, on: () => () => {}, layout: { toggleSidebar() {}, panelInfo: {getSnapshot:()=>({activePanelId:'conversation'})} },
      remoteAccess: { whenAccess() {} },
      slots: { inject: (_, fn) => fn(), register: (options, view) => slots.push({ ...options, view }) },
    };
    register(ctx, {}, {});
    assert(slots.some(s=>s.id==='qc.panel-return'));
    assert(!slots.some(s=>s.name==='qc.thread'));
    slots.length=0;
    window.document.querySelector = (key) => key.startsWith('meta[name="orbit-group"]') ? {} : null;
    window.location = {hash:'#session/1',search:''};
    ctx.layout.selectPanel = () => {};
    register(ctx, {}, {});
    assert(!slots.some(s=>s.id==='qc.panel-return'));
    for (const name of ['qc.thread','qc.secondary']) assert.equal(slots.filter(s=>s.name===name).length,1);
    const main = slots.find(s=>s.name==='main');
    assert.deepEqual(main.children['qc.group.permission'],{kind:'single',scope:'session'});
    const renderSlot = () => {};
    const SessionProvider = () => {};
    assert.deepEqual(main.view({renderSlot,SessionProvider}).props.permission, {renderSlot,SessionProvider});
  } finally {
    delete globalThis.window;
  }
  const render = (node) => {
    if (Array.isArray(node)) return node.flatMap(render);
    if (!node || typeof node !== 'object') return [];
    if (typeof node.type === 'function') return render(node.type(node.props));
    return [node, ...render(node.props.children)];
  };
  const labels = (id) => render(slots.find((slot) => slot.id === id).view({}))
    .filter((node) => node.type === 'button').map((node) => node.props['aria-label']);
  assert.equal(slots.find((slot) => slot.id === 'qc.more').name, 'conversation.session.header.actions');
  assert.equal(slots.find((slot) => slot.id === 'qc.tools').name, 'conversation.session.header.utilities');
  assert.deepEqual(labels('qc.more'), ['Chat tools']);
  assert.deepEqual(labels('qc.tools'), ['Pause motion', 'Toggle sidebar']);
});
