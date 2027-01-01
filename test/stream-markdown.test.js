import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness } from '../scripts/harness.js';
import { patchMarkdown } from '../scripts/stream-markdown.js';

// Load the real client grammar, renderer and React element factories without a
// browser. Expose private helpers only in memory, never in the shipped bundle.
const root = join(harness().root, 'node_modules', '@deepseek-ai');
const read = (pkg, file) => readFileSync(join(root, 'dsh-client-ui-' + pkg, 'lib', file), 'utf8')
  .replaceAll('\r\n', '\n');
const original = read('primitives', 'client.js');
const patched = patchMarkdown(original);

function modules(sources, imports = {}) {
  const factories = new Map();
  const cache = new Map();
  const window = {
    addEventListener() {}, removeEventListener() {},
    __ModuleLoader__: { load({chunk, factory}) { factories.set(chunk ? './' + chunk : 'main', factory); } },
  };
  const document = { compatMode: 'CSS1Compat', createElement(tag) {
    assert.equal(tag, 'i');
    return { set innerHTML(value) { throw Error('Unexpected entity ' + value); } };
  } };
  for (const source of sources) new Function('window', 'document', source)(window, document);
  return function load(name) {
    if (Object.hasOwn(imports, name)) return imports[name];
    if (!cache.has(name)) cache.set(name, factories.get(name)(load));
    return cache.get(name);
  };
}

const react = modules(['client.rolldown-runtime.js', 'client.react.js', 'client.react-jsx-runtime.js']
  .map(file => read('react', file)));
function renderer(source) {
  const end = source.lastIndexOf('return module.exports');
  assert(end > 0);
  const expose = 'Object.assign(module.exports,{StreamingRenderer,renderSettled,parseGfmWithMath});';
  return modules([source.slice(0, end) + expose + source.slice(end)], {
    react: react('./client.react.js'), 'react/jsx-runtime': react('./client.react-jsx-runtime.js'),
    'react-dom': {}, '@tanstack/react-virtual': {}, '@deepseek-ai/dsh-client-store': {},
  })('main');
}
const before = renderer(original);
const after = renderer(patched);
const labels = { code: {}, footnotes: 'Notes' };
const snapshot = elements => JSON.stringify(elements, (key, value) => {
  // React context providers refer back to themselves.
  if (key === 'type' && value?.$$typeof) return [String(value.$$typeof), value.type?.name, value.displayName];
  if (typeof value === 'function') return 'component:' + value.name;
  return typeof value === 'symbol' ? String(value) : value;
});

function compare(texts, omitHtml = false) {
  const native = new before.StreamingRenderer(labels, omitHtml);
  const current = new after.StreamingRenderer(labels, omitHtml);
  for (const text of texts) {
    const expected = native.render(text);
    const elements = current.render(text);
    assert.equal(snapshot(elements), snapshot(expected), 'React output at ' + text.length);
    assert.deepEqual(current.parser.cached, native.parser.cached, 'Markdown tree at ' + text.length);
    assert.equal(current.render(text), elements);
  }
  const args = [texts.at(-1), labels, undefined, undefined, omitHtml, true];
  assert.equal(snapshot(after.renderSettled(...args)), snapshot(before.renderSettled(...args)));
}

test('stream patch refuses drift and duplicate application', () => {
  assert.throws(() => patchMarkdown(original.replace('var IncrementalMarkdownParser=class{',
    'var IncrementalMarkdownParser=class{ ')), /Unrecognized upstream/);
  assert.throws(() => patchMarkdown(patched), /Unrecognized upstream/);
});

const rows = (n, format) => Array.from({length:n}, (_, i) => format(i + 1)).join('');
const table = '| Module | Status | Path | Owner |\n| :--- | :---: | --- | ---: |\n';
const body = rows(12, i => '| **Test ' + i + '** | ok | fixture-' + i + ' | me |\n');
const list = rows(12, i => '- Check **test ' + i + '** before shipping.\n');

test('only a short suffix goes through the grammar while stable siblings retain identity', () => {
  for (const source of [list, table + body]) {
    const stream = new after.StreamingRenderer(labels, false);
    const first = stream.render(source);
    const old = stream.parser.cached.tail[0].node;
    const saved = JSON.stringify(old);
    const parse = stream.parser.parse;
    let length = 0;
    stream.parser.parse = text => { length += text.length; return parse(text); };
    const elements = stream.render(source + (source === list ? '- Partial **row' : '| Partial **row'));
    assert(length > 0 && length < source.length / 2);
    assert.equal(stream.parser.cached.tail[0].node.children[1], old.children[1]);
    assert.equal(JSON.stringify(old), saved);
    assert.equal(first[0].key, elements[0].key);
    if (source !== list) assert.equal(elements[0].props.tabIndex, 0);
  }
});

test('only copy bounded suffixes and table headers, preserving exact UTF-16 input', () => {
  function check(header, stable, tail, delta, reuse) {
    const stream = new after.StreamingRenderer(labels, false);
    const text = header + stable + tail;
    stream.render(text);
    const first = stream.parser.cached.tail[0].node.children[0];
    const parse = stream.parser.parse;
    const inputs = [];
    stream.parser.parse = value => { inputs.push(value); return parse(value); };
    stream.render(text + delta);
    assert.deepEqual(inputs, [(reuse ? header + tail : text) + delta]);
    assert.equal(stream.parser.cached.tail[0].node.children[0] === first, reuse);
    compare([text, text + delta]);
  }

  // A retained row is 32 units. Test each limit independently on both sides.
  const item = '- ' + 'a'.repeat(29) + '\n';
  const row = '| ' + 'b'.repeat(27) + ' |\n';
  for (const offset of [-1, 0, 1]) {
    const header = '| a |\n| ' + '-'.repeat(53 + offset) + ' |\n';
    check(header, row.repeat(4), '| safe |\n| x', 'y', offset <= 0);
    for (const [head, line, end] of [['', item, '- safe\n- '], ['| a |\n| --- |\n', row, '| safe |\n| ']]) {
      for (const [count, limit] of [[4, 128], [160, 4096]]) {
        const tail = end + 'z'.repeat(limit + offset - head.length - end.length - 1);
        check(head, line.repeat(count), tail, '\ud83d', offset <= 0);
      }
    }
  }
});

test('native and incremental inputs preserve split emoji, lone surrogates and long lines', () => {
  for (const prefix of [list, table + body]) {
    for (const size of [32, 131073]) {
      const partial = prefix + (prefix === list ? '- ' : '| ') + 'a'.repeat(size) + '\ud83d';
      const paired = partial + '\ude80';
      const lone = paired + ' \udc00 text \ud800 end';
      compare([prefix, partial, paired, lone, lone + (prefix === list ? '\n- Next' : ' | b | c | d |\n| Next')]);
    }
  }
});

test('partial rows, ordered starts, tasks, formatted cells, links, alignment and every single-character cut', () => {
  const tick = String.fromCharCode(96);
  const items = rows(9, i => (i + 7) + '. [' + (i % 2 ? 'x' : ' ') + '] Path ' + tick + i + tick + '\n');
  for (const [prefix, suffix] of [
    [list, '- **CJK**文本 🐈\n- [file](src/app.ts:1)\n- <i>last</i>'],
    [items, '17. [ ] fix\n18. ~~Done~~\n    continuation\n19. final'],
    [table + body, '| a\\|b | ' + tick + 'c\\|d' + tick + ' | 🐈 | **e** |\n| short |\n| a | b | c | d | e |'],
    ['Tool results\n\nA summary follows.\n\n' + list, '- one\n- two\n- three\n\nNext.\n\n**Done**'],
  ]) {
    compare(Array.from({ length:suffix.length + 1 }, (_, i) => prefix + suffix.slice(0, i)));
    compare(Array.from({ length:8 }, (_, i) => (prefix + suffix.slice(0, i * 8)).replaceAll('\n', '\r\n')), true);
  }
});

test('fallback preserves references, loose or nested lists, block transitions, replacements and fences', () => {
  const lead = '- See [manual][id] and [^n]\n' + list;
  for (const prefix of [lead, '[^n]: Note\n\n' + list, table + body, list.replaceAll('- ', '* ')]) {
    for (const change of ['\n[id]: https://example.org/\n\n[^n]: Definition', '\n- second\n\n  * nested\n  * item',
      '- top\n  continued\n  1. sublist', '---\n\n## New heading', '\n~~~ts\nconst a = 1\n~~~\n', '  \r\n> quote\n']) {
      compare([prefix, prefix + change.slice(0, 2), prefix + change, prefix + change + '\n\nDone.\n\n**OK**']);
    }
  }
  compare([list, list + '- first', '', table + body, table + body + '| x', list.slice(5), list, '~~~js\n', '~~~js\none\ntwo\n']);
});

test('math stays literal while streaming and reaches the original settled grammar', () => {
  const stream = new after.StreamingRenderer(labels, false);
  stream.render(list);
  const text = list + '- Value $y=2$';
  assert.equal(snapshot(stream.render(text)), snapshot(new before.StreamingRenderer(labels, false).render(text)));
  // KaTeX DOM construction needs a browser. Compare its actual parser input here.
  const settled = after.parseGfmWithMath(text);
  assert.deepEqual(settled, before.parseGfmWithMath(text));
  assert.equal(settled.children[0].children.at(-1).children[0].children.at(-1).type, 'inlineMath');
});
