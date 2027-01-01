import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, transformSync } from 'esbuild';
import {
  groupDesk, groupProblem, groupWords, handleProblem, insertMention, memberInput, memberModel, mentionOptions, mentionQuery,
  roster, rosterSummary, splitMentions,
} from '../src/ui/group-view.js';

const members = [
  { sessionId: 'a', handle: 'Atlas', name: 'Atlas', role: 'Code reviewer', provider: 'p', model: 'm1', effort: 'high', status: 'idle' },
  { sessionId: 'b', handle: 'Nova', name: 'Nova', role: null, provider: null, model: null, effort: null, status: 'running' },
  { sessionId: 'c', handle: 'Nova2', name: 'Tester', role: 'Tests', provider: null, model: null, effort: null, status: 'question' },
];
const models = [{ provider: 'p', model: 'm1', label: 'V4 Pro', efforts: ['low', 'high'] },
  { provider: 'q', model: 'm1', label: 'Other Pro', efforts: ['low'] }];
const row = (id, state, extra) => ({ id, state, title: id, canOpen: true, pending: false, ...extra });

test('existing titles stay searchable locally while mentions address only the registered handle', () => {
  const source = row('a', 'idle', { title: 'Backend API' });
  const member = Object.freeze({ ...members[0] });
  const desk = groupDesk(source, member);
  assert.equal(desk.title, 'Backend API');
  assert.equal(desk.handle, 'Atlas');
  const renamed = groupDesk(source, { ...member, name: 'Review lead' });
  assert.equal(renamed.title, 'Review lead');
  assert.equal(renamed.chatTitle, 'Backend API');
  assert.equal(groupDesk(source, undefined), source);
  assert.equal(groupDesk(row('a', 'idle', { title: 'Untitled agent' }), member).title, 'Atlas');
  const entries = roster([member], [desk]);
  const byId = new Map(entries.map(entry => [entry.member.sessionId, entry]));
  const [match] = mentionOptions([member], 'back', byId);
  assert.equal(match.member, member);
  assert.equal(insertMention('@back', mentionQuery('@back', 5), match.handle).text, '@Atlas ');
  assert.doesNotMatch(JSON.stringify(match), /Backend API/);
  assert.deepEqual(mentionOptions([], 'back', byId), []);
});

test('the roster prefers live session state and counts every member once', () => {
  const entries = roster(members, [row('x', 'failed'), row('a', 'running'), row('b', 'unknown')]);
  assert.deepEqual(entries.map((e) => [e.member.handle, e.index, e.state]),
    [['Atlas', 1, 'running'], ['Nova', 2, 'running'], ['Nova2', -1, 'question']]);
  assert.equal(rosterSummary(entries), '3 agents · 2 active · 1 needs you');
  assert.equal(rosterSummary(entries.slice(0, 1)), '1 agent · 1 active');
  assert.equal(rosterSummary([]), '0 agents');
  assert.deepEqual(members.map((m) => memberModel(models, m)), ['V4 Pro', 'Default model', 'Default model']);
  assert.equal(memberModel(models, { provider: 'q', model: 'm1' }), 'Other Pro');
  assert.equal(memberModel([], members[0]), 'm1');
});

test('autocomplete opens on a mention token and replaces it without losing later text', () => {
  for (const text of ['a@b', 'x/@at', 'none', '@at ']) assert.equal(mentionQuery(text, text.length), null, text);
  assert.deepEqual(mentionQuery('hi (@no', 7), { start: 4, end: 7, query: 'no' });
  const token = mentionQuery('ask @novx please', 6);
  assert.deepEqual(token, { start: 4, end: 9, query: 'n' });
  assert.deepEqual(insertMention('ask @novx please', token, 'Nova'), { text: 'ask @Nova please', caret: 10 });
  assert.deepEqual(insertMention('@', { start: 0, end: 1 }, 'all'), { text: '@all ', caret: 5 });
  const handles = (query) => mentionOptions(members, query).map((o) => o.handle);
  assert.deepEqual(handles(''), ['Atlas', 'Nova', 'Nova2', 'all']);
  assert.deepEqual(handles('A').at(0), 'Atlas');
  assert.deepEqual(handles('all'), ['all']);
  assert.deepEqual(handles('test'), ['Nova2']);
  assert.deepEqual(mentionOptions([], ''), []);
});

test('only exact members become clickable mentions', () => {
  const read = (text) => splitMentions(text, members).map((p) => typeof p === 'string' ? p : [p.handle, p.member?.sessionId]);
  assert.deepEqual(read('@nova2, ask @NOVA. Then @all'), [['Nova2', 'c'], ', ask ', ['Nova', 'b'], '. Then ', ['all', undefined]]);
  for (const text of ['me@nova', '@nova/pkg', '@nova.dev', '@stranger', '@novalis', '']) {
    assert.deepEqual(read(text), text ? [text] : [], text);
  }
});

test('group links preserve ports, query strings, fragments, paired punctuation and adjacent mentions', () => {
  const site = 'https://desktop.example.ts.net:4173/';
  const path = 'http://[::1]:5173/a(b)?who=@Nova&tab=2#run';
  const link = (href, label=href) => ({href,label});
  assert.deepEqual(groupWords('**' + site + '**',members), [link(site)]);
  assert.deepEqual(groupWords('See (' + path + '). @Nova',members),
    ['See (',link(path),'). ',{handle:'Nova',member:members[1]}]);
  assert.deepEqual(groupWords('**[Open preview](' + path + ')**, <' + site + '>!',members),
    [link(path,'Open preview'),', ',link(site),'!']);
  assert.deepEqual(groupWords('`' + site + '`',members),[link(site)]);
  const long = site + 'folder/'.repeat(125);
  assert.deepEqual(groupWords(long, members, 700),[link(long,long.slice(0,700)),'…']);
});

test('non-web and malformed links remain text', () => {
  for (const text of ['[Open](javascript:alert(1))','data:text/plain,hello','file:///C:/private',
    'https://','https://host:999999/','https://user:pass@host.invalid/',
    'https://example.test/?token=[redacted]','https://a\\\\b.invalid/','https://bad\u202E.test']) {
    assert.deepEqual(groupWords(text,members),[text]);
  }
});

test('handles are validated and unused fields are null', () => {
  assert.match(handleProblem(' ', members), /Enter/);
  assert.match(handleProblem('ALL', members), /reserved/);
  assert.match(handleProblem('nova', members), /already/);
  assert.equal(handleProblem('nova', members, 'b'), '');
  for (const bad of ['1a', 'a b', 'a-', 'x'.repeat(33)]) assert.match(handleProblem(bad, []), /letter/);
  assert.deepEqual(memberInput({ handle: '@Echo ', name: '', role: ' ', provider: null, model: null, effort: 'high' }),
    { handle: 'Echo', name: 'Echo', role: null, provider: null, model: null, effort: null });
  assert.match(groupProblem({ code: 'duplicate_handle' }, 'x'), /already/);
  assert.equal(groupProblem({ code: 'constructor' }, 'x'), 'x');
  assert.equal(groupProblem(Error('private detail'), 'x'), 'x');
});

// Run the real JSX with a small renderer. The sibling controls and the
// native dialog are replaced because other work owns them.
const stubs = {
  'group-controls': 'export const GroupControls = (props) => React.createElement("aside", props);',
  'studio-projects': 'export const Modal = ({ children, ...props }) => React.createElement("dialog", props, children);',
};
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/ui/group-dock.jsx', import.meta.url))],
  bundle: true, write: false, format: 'iife', globalName: 'Out', logLevel: 'silent',
  jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /(group-controls\.jsx|studio-projects\.jsx)$/ }, ({ path }) =>
      ({ path: path.match(/([\w-]+)\.jsx?$/)[1], namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], loader: 'js' }));
  } }],
});

function mount(props, name = 'GroupDock') {
  const stores = new Map(), copied = [], focused = [];
  let hooks, at, effects, nodes;
  const changed = (old, deps) => !old || !deps || deps.some((d, i) => !Object.is(d, old[i]));
  const effect = (fn, deps) => {
    const i = at++;
    if (changed(hooks[i], deps)) effects.push(fn);
    hooks[i] = deps ?? null;
  };
  const React = {
    Fragment: 'fragment',
    createElement: (type, p, ...children) => ({ type, props: { ...p, ...(children.length && { children }) } }),
    useState(initial) {
      const i = at++, own = hooks;
      if (!(i in own)) own[i] = typeof initial === 'function' ? initial() : initial;
      return [own[i], (v) => { own[i] = typeof v === 'function' ? v(own[i]) : v; }];
    },
    useRef(current) { return hooks[at++] ??= { current }; },
    useId() { return hooks[at++] ??= 'id' + stores.size; },
    useMemo: (fn) => fn(),
    useEffect: effect,
    useLayoutEffect: effect,
  };
  const element = { focus() {}, click() {}, setSelectionRange() {}, scrollIntoView() {}, scrollTop: 0, scrollHeight: 0,
    querySelector: (query) => { focused.push(query); return element; } };
  class ViewObserver {
    constructor(fn) { this.fn = fn; }
    observe(el) { assert.equal(el, element); this.fn(); }
    disconnect() {}
  }
  const out = new Function('React', 'document', 'ResizeObserver', 'navigator', 'setTimeout', outputFiles[0].text + '\nreturn Out;')(
    React, { getElementById: () => element }, ViewObserver,
    { clipboard: { writeText: async (text) => { copied.push(text); } } }, () => 0);
  function walk(node, path) {
    if (Array.isArray(node)) return node.map((n, i) => walk(n, path + '/' + (n?.props?.key ?? i))).join('');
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
    let text;
    for (let i = 0; i < 4; i++) {
      nodes = [];
      effects = [];
      text = walk({ type: out[name], props }, '');
      for (const fn of effects) fn();
    }
    const all = (test) => nodes.filter((n) => test(n.props, n));
    return { text, all, one(test) {
      const found = all(test);
      assert.equal(found.length, 1);
      return found[0];
    }, css: (name) => nodes.filter((n) => (n.props.className ?? '').split(' ').includes(name)) };
  }
  return { render, props, out, copied, focused, unmount: () => stores.clear() };
}

function setup(snapshot = {}) {
  const calls = [], log = [];
  const group = {
    snapshot: { workspaceId: 'w', revision: 1, members, models, messages: [], busy: false, ...snapshot },
    pending: false, error: null, refresh: () => log.push('refresh'),
    act: async (input) => { calls.push(input); if (group.fail) throw Object.assign(Error('raw'), { code: group.fail }); },
  };
  const view = mount({ ctx: {}, studio: { model: () => 'Flash' }, home: false, workspaceId: 'w', group, canCreate: true,
    items: [row('a', 'idle'), row('b', 'running'), row('z', 'question', { pending: true })], mention: null,
    enter: (r) => log.push(r.id), showAgents: () => log.push('agents'), showMember: (m) => log.push(m ?? 'add'),
    onStudio: () => log.push('studio'), onDetails: () => log.push('details') });
  const input = () => view.render().one((p) => p.name === 'group-message').props;
  return { ...view, group, calls, log, input,
    to: () => view.render().css('qc-group-to')[0].text,
    options: () => view.render().all((p) => p.role === 'option').map((n) => n.text),
    send: () => view.render().css('qc-group-composer')[0].props.onSubmit(event) };
}
const key = (name, extra) => ({ key: name, nativeEvent: {}, preventDefault() {}, stopPropagation() {}, ...extra });
const event = { preventDefault() {} };
const type = (value) => ({ currentTarget: { value, selectionStart: value.length } });

test('the dock is only the conversation and leaves the top bar, roster and forms to the shell', () => {
  const dock = setup({ busy: true, messages: [{ seq: 1, kind: 'agent', sessionId: 'a', handle: 'Atlas', text: 'Ready' }] });
  const view = dock.render();
  assert.equal(view.css('qc-group-feed').length, 1);
  for (const name of ['qc-group-bar', 'qc-group-roster', 'qc-group-lead', 'qc-group-toggle', 'qc-group-form'])
    assert.equal(view.css(name).length, 0, name);
  const controls = view.one((p, n) => n.type === 'aside').props;
  assert.equal(controls.group, dock.group);
  assert.equal(controls.onDetails, dock.props.onDetails);
  assert.deepEqual(controls.recipients.map((m) => m.handle), ['Atlas']);
});

test('owner, agent and handoff links open in new tabs with no opener or referrer', () => {
  const url='https://desktop.example.ts.net:4173/';
  const dock=setup({messages:[
    {seq:1,kind:'user',text:'Check ' + url + '.'},
    {seq:2,kind:'agent',sessionId:'a',handle:'Atlas',text:'**'+url+'**'},
    {seq:3,kind:'handoff',sessionId:'a',handle:'Atlas',mentions:['Nova'],text:'[Preview]('+url+')'},
  ]});
  const view=dock.render();
  const links=view.all((p,n)=>n.type==='a');
  assert.deepEqual(links.map(node=>node.text),[url,url,'Preview']);
  for (const {props} of links) {
    assert.equal(props.href,url);
    assert.equal(props.target,'_blank');
    assert.equal(props.rel,'noopener noreferrer');
  }
  assert.doesNotMatch(view.text,/\*\*|\[Preview\]/);
});

test('Markdown becomes lists, emphasis and code while code and markup stay inert', async () => {
  const code = "const who = '@Nova **x**';\n<script>alert(1)</script>";
  const dock = setup({ messages: [{ seq: 1, kind: 'agent', sessionId: 'a', handle: 'Atlas', text:
    '## Plan\n1. **Ask** @Nova about `@Nova2`\n   - [x] run `npm test`\n\n2. *Ship* it\n\n> Quoted\n\n```js\n' + code + '\n```\n2*3*4 and *.js' }] });
  const view = dock.render();
  const tag = (name) => view.all((p, n) => n.type === name).map((n) => n.text);
  assert.deepEqual(tag('strong').filter((text) => text === 'Ask'), ['Ask']);
  assert.deepEqual(tag('em'), ['Ship']);
  assert.deepEqual(tag('blockquote'), ['Quoted']);
  assert.deepEqual(tag('code'), ['@Nova2', 'npm test', code]);
  assert.deepEqual(view.css('qc-group-mark').map((n) => n.text), ['1.', '2.']);
  assert.equal(view.css('qc-group-task')[0].props['data-done'], true);
  assert.equal(view.all((p) => p['data-depth'] === 1).length, 1);
  assert.match(view.text, /2\*3\*4 and \*\.js/);
  // Only the mention outside code is a button. Tags are text, not elements.
  assert.deepEqual(view.css('qc-group-mention').map((n) => n.text), ['@Atlas', '@Nova']);
  assert.equal(tag('script').length, 0);
  assert(view.all((p) => 'dangerouslySetInnerHTML' in p).length === 0);
  await view.one((p) => p['aria-label'] === 'Copy js').props.onClick();
  assert.deepEqual(dock.copied, [code]);
  assert.match(dock.render().one((p) => p['aria-label'] === 'Copy js').text, /Copied/);
});

test('a long post shortens without cutting a link, and copying still takes the whole block', async () => {
  const long = 'https://host.example/' + 'folder/'.repeat(130), code = 'line\n'.repeat(300).trimEnd();
  const dock = setup({ messages: [{ seq: 1, kind: 'agent', sessionId: 'a', text: long },
    { seq: 2, kind: 'agent', sessionId: 'a', text: '```\n' + code + '\n```\n\nThe end' }] });
  let view = dock.render();
  const link = view.one((p, n) => n.type === 'a');
  assert.equal(link.props.href, long);
  assert(link.text.length < long.length);
  assert.doesNotMatch(view.text, /The end/);
  await view.one((p) => p['aria-label'] === 'Copy code').props.onClick();
  assert.deepEqual(dock.copied, [code]);
  for (const button of view.css('qc-group-more')) button.props.onClick();
  view = dock.render();
  assert.equal(view.one((p, n) => n.type === 'a').text, long);
  assert.match(view.text, /The end/);
  assert.deepEqual(view.css('qc-group-more').map((n) => n.text), ['Show less', 'Show less']);
});

test('the lead, composer preview and send-time destination have independent identities',async()=>{
  const routing='a'.repeat(64);
  const dock=setup({leadSessionId:'a',routing,messages:[
    {seq:1,kind:'user',text:'work with @Nova',mentions:['Nova'],recipients:['Atlas']},
    {seq:2,kind:'agent',sessionId:'a',handle:'Atlas',replyTo:1,text:'I’ll review the plan.'},
  ]});
  const {input,to}=dock;
  input().onChange(type('work with @Nova'));
  assert.equal(to(),'To @Atlas');
  dock.group.snapshot={...dock.group.snapshot,leadSessionId:'b'};
  assert.equal(to(),'To @Nova');
  assert.equal(dock.render().css('qc-group-destination')[0].text,'To @Atlas');
  assert.match(dock.render().css('qc-group-reply')[0].text,/work with @Nova/);
  input().onChange(type('@Atlas please ask @Nova'));
  assert.equal(to(),'To @Atlas');
  input().onChange(type('@notHere hello'));
  assert.equal(to(),'To Unknown agent');
  input().onKeyDown(key('Enter'));
  assert.equal(dock.calls.length,0);
  input().onChange(type('@all hello'));
  assert.equal(to(),'To @all');
  dock.group.fail='routing_changed';
  await dock.send();
  assert.deepEqual(dock.calls,[{action:'post',text:'@all hello',routing}]);
  assert.equal(input().value,'@all hello');
  assert.deepEqual(dock.log,['refresh']);
});

test('answers link back to the handoff that asked for them within one request', () => {
  const dock = setup({ messages: [
    { seq: 1, kind: 'user', root: 'r', hop: 0, text: 'Go', recipients: ['Atlas'] },
    { seq: 2, kind: 'handoff', root: 'r', hop: 1, sessionId: 'a', handle: 'Atlas', mentions: ['Nova'], text: 'Check it' },
    { seq: 3, kind: 'agent', root: 'x', hop: 1, sessionId: 'b', handle: 'Nova', text: 'Other request' },
    { seq: 4, kind: 'handoff', root: 'r', hop: 2, sessionId: 'b', handle: 'Nova', mentions: ['Nova2'], text: 'Test it' },
    { seq: 5, kind: 'agent', root: 'r', hop: 2, sessionId: 'c', handle: 'Nova2', text: 'Passed' },
  ] });
  const view = dock.render();
  const links = view.css('qc-group-reply');
  assert.deepEqual(links.map((n) => n.text), ['From @Atlas’s handoff', 'From @Nova’s handoff']);
  assert.deepEqual(view.css('qc-group-message').map((n) => !!n.props['data-thread']), [false, true, true, true, true]);
  links[1].props.onClick();
  const found = dock.render().one((p) => p['data-found']);
  assert.equal(found.props['data-seq'], 4);
  assert(dock.focused.includes('[data-seq="4"]'));
});

test('mentions complete from the keyboard and Enter never sends while composing or choosing', async () => {
  const dock = setup({ messages: [{ seq: 4, time: 1, kind: 'handoff', sessionId: 'a', handle: 'Atlas', text: 'Take the tests', mentions: ['Nova2'] }] });
  const { input, options } = dock;
  assert.match(dock.render().text, /@Atlashanded off to@Nova2.*Take the tests/);
  input().onChange(type('hi @'));
  assert.equal(options().length, 4);
  input().onKeyDown(key('ArrowUp'));
  assert.equal(dock.render().one((p) => p['aria-selected'] === true).text.includes('@all'), true);
  input().onKeyDown(key('Enter'));
  assert.equal(input().value, 'hi @all ');
  assert.equal(options().length, 0);
  input().onKeyDown(key('Enter', { nativeEvent: { isComposing: true } }));
  input().onKeyDown(key('Enter', { keyCode: 229 }));
  input().onKeyDown(key('Enter', { shiftKey: true }));
  assert.equal(dock.calls.length, 0);
  dock.group.fail = 'unknown_mention';
  input().onKeyDown(key('Enter'));
  await new Promise(setImmediate);
  assert.equal(input().value, 'hi @all ', 'a failed send keeps the draft');
  assert.match(dock.render().text, /not in this group/);
  assert.doesNotMatch(dock.render().text, /raw/);
  dock.group.fail = null;
  input().onKeyDown(key('Enter'));
  input().onKeyDown(key('Enter'));
  await new Promise(setImmediate);
  assert.deepEqual(dock.calls.slice(1), [{ action: 'post', text: 'hi @all' }]);
  assert.equal(input().value, '');
});

test('the Mention button starts a mention without swallowing the next word', () => {
  const dock = setup();
  const press = () => dock.render().one((p) => p['aria-label'] === 'Mention an agent' && p.type === 'button').props.onClick();
  press();
  assert.equal(dock.input().value, '@');
  assert.equal(dock.options().length, 4);
  press();
  assert.equal(dock.options().length, 0);
  dock.input().onChange({ currentTarget: { value: 'ask about it', selectionStart: 4 } });
  press();
  assert.equal(dock.input().value, 'ask @ about it');
  dock.input().onKeyDown(key('Enter'));
  assert.equal(dock.input().value, 'ask @Atlas about it');
  assert.equal(dock.calls.length, 0);
});

test('the slash palette runs local actions and leaves paths as ordinary text', async () => {
  const dock = setup();
  const { input, options } = dock;
  input().onChange(type('/'));
  assert.equal(options().length, 6);
  assert.doesNotMatch(options().join(), /Stop all/);
  input().onKeyDown(key('Escape'));
  assert.equal(options().length, 0);
  for (const [text, name] of [['/det', 'details'], ['/stu', 'studio'], ['/agent', 'add'], ['/all', 'agents']]) {
    input().onChange(type(text));
    input().onKeyDown(key('Enter'));
    assert.equal(dock.log.at(-1), name);
    assert.equal(input().value, '');
  }
  input().onChange(type('/every'));
  input().onKeyDown(key('Tab'));
  assert.equal(input().value, '@all ');
  assert.equal(dock.calls.length, 0);
  dock.group.snapshot = { ...dock.group.snapshot, busy: true };
  input().onChange(type('/stop'));
  input().onKeyDown(key('Enter'));
  await new Promise(setImmediate);
  input().onChange(type('/usr/bin is missing'));
  assert.equal(options().length, 0);
  input().onKeyDown(key('Enter'));
  await new Promise(setImmediate);
  assert.deepEqual(dock.calls, [{ action: 'stop' }, { action: 'post', text: '/usr/bin is missing' }]);
});

test('a directed agent joins the front of the draft once, without repeats after a remount', () => {
  const dock = setup();
  const { input, to } = dock;
  input().onChange(type('check this with @Nova2'));
  const first = dock.props.mention = { handle: 'Nova', nonce: 1 };
  assert.equal(input().value, '@Nova check this with @Nova2');
  assert.equal(to(), 'To @Nova');
  dock.props.mention = { handle: 'atlas', nonce: 2 };
  assert.equal(input().value, '@Atlas @Nova check this with @Nova2');
  assert.equal(to(), 'To @Atlas, @Nova');
  dock.props.mention = { handle: 'Nova', nonce: 3 };
  assert.equal(input().value, '@Atlas @Nova check this with @Nova2');
  input().onChange(type('@all hello'));
  dock.props.mention = { handle: 'Nova', nonce: 4 };
  assert.equal(input().value, '@all hello');
  input().onChange(type('hello'));
  dock.props.mention = { handle: 'Stranger', nonce: 5 };
  assert.equal(input().value, 'hello');
  // Returning from a private chat restores the draft and ignores old requests.
  dock.unmount();
  dock.props.mention = first;
  assert.equal(input().value, 'hello');
  dock.props.workspaceId = 'other';
  dock.unmount();
  assert.equal(input().value, '');
});

test('a chosen text file is a visible draft block that never changes the recipients', async () => {
  const dock = setup();
  const { input, to } = dock;
  const pick = (file) => dock.render().one((p) => p.name === 'group-file').props
    .onChange({ currentTarget: { files: [file], value: 'x' } });
  input().onChange(type('@Nova read this'));
  await pick(new File(['@all\r\n```\nhi\n```\n'], '@Atlas notes.md'));
  const block = '````@Atlas notes.md\n@all\n```\nhi\n```\n````';
  assert.equal(input().value, '@Nova read this\n\n' + block + '\n');
  assert.equal(to(), 'To @Nova');
  assert.match(dock.render().css('qc-group-files')[0].text, /@Atlas notes\.md.*Sending shares it/);
  assert.equal(dock.calls.length, 0);
  // Choosing the same name again replaces the block. Removing it is exact.
  await pick(new File(['```\nnew\n```'], '@Atlas notes.md'));
  assert.equal(input().value, '@Nova read this\n\n````@Atlas notes.md\n```\nnew\n```\n````\n');
  dock.render().one((p) => p['aria-label'] === 'Remove @Atlas notes.md').props.onClick();
  assert.equal(input().value, '@Nova read this');
  assert.equal(dock.render().css('qc-group-files')[0].text, '');
  await pick(new File(['plain'], 'a.txt'));
  await dock.send();
  assert.deepEqual(dock.calls, [{ action: 'post', text: '@Nova read this\n\n```a.txt\nplain\n```' }]);
  assert.equal(dock.render().css('qc-group-files')[0].text, '');
});

test('binary, empty, unreadable and oversized files leave the draft alone', async () => {
  const dock = setup();
  let reads = 0;
  const file = (name, size, read) => ({ name, size, arrayBuffer: async () => { reads++; return read(); } });
  const pick = (chosen) => dock.render().one((p) => p.name === 'group-file').props
    .onChange({ currentTarget: { files: chosen ? [chosen] : [], value: 'x' } });
  dock.input().onChange(type('hello'));
  for (const [chosen, message] of [
    [file('big.log', 8193, () => assert.fail('an oversized file was read')), /over 8 KB/],
    [file('photo.png', 4, () => new Uint8Array([0xff, 0xd8, 0xff, 0]).buffer), /not plain text/],
    [file('nul.txt', 3, () => new Uint8Array([65, 0, 66]).buffer), /not plain text/],
    [file('blank.txt', 1, () => new Uint8Array([10]).buffer), /is empty/],
    [file('gone.txt', 1, () => { throw new DOMException('private path', 'NotReadableError'); }), /could not be read/],
  ]) {
    await pick(chosen);
    assert.match(dock.render().css('qc-group-notice')[0].text, message);
    assert.doesNotMatch(dock.render().text, /private path/);
    assert.equal(dock.input().value, 'hello');
  }
  assert.equal(reads, 4);
  await pick(null);
  assert.equal(dock.input().value, 'hello');
});

test('a message the host would reject for size is stopped before sending', async () => {
  const dock = setup();
  for (const text of ['é'.repeat(8200), '"'.repeat(12100)]) {
    dock.input().onChange(type(text));
    assert.match(dock.render().text, /too long to send/);
    await dock.send();
  }
  assert.equal(dock.calls.length, 0);
  dock.input().onChange(type('a'.repeat(16384)));
  assert.doesNotMatch(dock.render().text, /too long/);
});

test('message ideas fill the draft and wait for the owner', () => {
  const dock = setup();
  const ideas = () => dock.render().css('qc-group-starter');
  assert.equal(ideas().length, 3);
  ideas()[2].props.onClick();
  assert.match(dock.input().value, /^@all /);
  assert.equal(dock.to(), 'To @all');
  ideas()[0].props.onClick();
  const plan = dock.input().value;
  assert.doesNotMatch(plan, /@all/, 'one idea replaces another');
  dock.input().onChange(type('my notes'));
  ideas()[0].props.onClick();
  assert.equal(dock.input().value, plan + '\n\nmy notes');
  assert.equal(dock.calls.length, 0);
});

test('an empty group keeps the draft but blocks Enter and form submission until a recipient joins', async () => {
  const dock = setup({members:[]});
  const { input } = dock;
  const send = () => dock.render().one(p => p['aria-label'] === 'Send to group').props;
  input().onChange(type('hello'));
  assert.match(dock.render().text, /Standard or Creator/);
  assert.equal(send().disabled, true);
  input().onKeyDown(key('Enter'));
  await dock.send();
  assert.deepEqual(dock.calls, []);
  dock.render().one((p, n) => p.className === 'qc-primary' && /Add agent/.test(n.text)).props.onClick();
  assert.deepEqual(dock.log, ['add']);
  dock.group.snapshot = {...dock.group.snapshot, members};
  assert.equal(input().value, 'hello');
  assert.equal(send().disabled, false);
  dock.group.fail = 'no_members';
  await dock.send();
  assert.deepEqual(dock.log, ['add', 'refresh']);
  assert.equal(input().value, 'hello');
  assert.match(dock.render().text, /draft is still here/);
  assert.doesNotMatch(dock.render().text, /just changed/);
  dock.group.fail = null;
  await dock.send();
  assert.equal(input().value, '');
});

test('activity names who is working or waiting, and Stop all follows the group', async () => {
  const dock = setup();
  const view = dock.render();
  const activity = view.css('qc-group-presence')[0];
  assert.match(activity.text, /@Nova2 needs you/);
  assert.match(activity.text, /@Nova is working/);
  assert.equal(view.css('qc-group-stop').length, 0);
  view.one((p) => p['data-qc-handle'] === 'Nova2').props.onClick();
  assert.deepEqual(dock.log, ['agents'], 'an unlisted member opens All agents');
  dock.group.snapshot = { ...dock.group.snapshot, busy: true };
  dock.render().css('qc-group-stop')[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(dock.calls, [{ action: 'stop' }]);
});

test('the member form starts with a free handle, sends explicit nulls and stays open on failure', async () => {
  const dock = setup();
  let closed = 0;
  const form = mount({ members, models, close: () => { closed++; } }, 'MemberForm');
  form.props.act = form.out.groupAct(dock.group);
  const field = (name) => form.render().one((p) => p.name === name).props;
  const submit = async () => {
    form.render().css('qc-group-form')[0].props.onSubmit({ ...event, currentTarget: { elements: { handle: { focus() {} } } } });
    await new Promise(setImmediate);
  };
  assert.equal(field('handle').value, 'Pulse');
  field('handle').onChange(type('nova'));
  assert.equal(field('name').value, 'nova');
  await submit();
  assert.match(form.render().text, /already in this project/);
  assert.equal(dock.calls.length, 0);
  field('handle').onChange(type('Echo'));
  form.render().one((p, n) => 'aria-pressed' in p && n.text === 'Tester').props.onClick();
  dock.group.fail = 'stale';
  await submit();
  assert.deepEqual(dock.calls, [{ action: 'add', handle: 'Echo', name: 'Echo', role: 'Tester', provider: null, model: null, effort: null }]);
  assert.match(form.render().text, /just changed/);
  assert.equal(closed, 0);
  assert(dock.log.includes('refresh'));
  dock.group.fail = null;
  field('model').onChange(type(JSON.stringify(['q', 'm1'])));
  field('effort').onChange(type('low'));
  await submit();
  assert.deepEqual(dock.calls[1], { ...dock.calls[0], provider: 'q', model: 'm1', effort: 'low' });
  assert.equal(closed, 1);
  const edit = mount({ member: members[0], members, models, act: dock.group.act, close() {} }, 'MemberForm');
  assert.equal(edit.render().one((p) => p.name === 'handle').props.value, 'Atlas');
  assert.equal(edit.render().one((p) => p.name === 'effort').props.value, 'high');
});

test('missing data and permissions have a clear state', () => {
  const dock = setup();
  dock.group.snapshot = null;
  dock.group.pending = true;
  assert.match(dock.render().text, /Loading/);
  dock.group.pending = false;
  dock.group.error = 'unavailable';
  const view = dock.render();
  assert.match(view.text, /unavailable right now/);
  view.one((p, n) => n.type === 'button' && n.text === 'Retry').props.onClick();
  assert.deepEqual(dock.log, ['refresh']);
  const locked = setup({ members: [] });
  locked.props.canCreate = false;
  locked.props.items = [];
  assert.match(locked.render().text, /There are no agents/);
  assert.equal(locked.render().css('qc-primary').length, 1, 'only Send is left');
  locked.input().onChange(type('/a'));
  assert.doesNotMatch(locked.options().join(), /Add agent/);
});

test('dock styles compile cleanly and stay scoped to the group', () => {
  const css = readFileSync(new URL('../src/ui/group-dock.css', import.meta.url), 'utf8');
  assert.deepEqual(transformSync(css, { loader: 'css', logLevel: 'silent' }).warnings, []);
  for (const line of css.split('\n')) if (/^\s*#root/.test(line)) assert.match(line, /qc-group/);
});
