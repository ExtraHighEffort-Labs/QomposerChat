import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import { compactModel } from '../src/ui/composer-model.js';
import { chatStyle } from '../scripts/chat-style.js';
import { harness, project } from '../scripts/harness.js';
import { mountWorkbench } from '../scripts/workbench.js';

const clients = join(harness().root, 'node_modules/@deepseek-ai');
const client = (name) => join(clients, 'dsh-client-ui-' + name, 'lib/client.js').replaceAll('\\', '/');
const source = (file) => readFileSync(join(project, file), 'utf8');

test('the model trigger drops the vendor and snapshot date but keeps version and tier', () => {
  for (const [full, short] of [
    ['DeepSeek V4.1 Flash 1214', 'V4.1 Flash'],
    ['DeepSeek-V4.1-Flash', 'V4.1 Flash'],
    ['DeepSeek-V4-Pro', 'V4 Pro'],
    ['deepseek-v4-pro-20261214', 'V4 Pro'],
    ['DeepSeek V4.1 Flash (2026-12-14)', 'V4.1 Flash'],
    ['DeepSeek V4.1 Flash Preview 0105', 'V4.1 Flash Preview'],
    ['DeepSeek R2 0528', 'R2'],
    ['claude-sonnet-4-20250514', 'claude-sonnet-4'],
  ]) assert.equal(compactModel(full), short);
});

test('numbers that are not known snapshot dates and custom names stay intact', () => {
  for (const name of ['GPT-4 1106', 'Local 2048', 'DeepSeek Coder 33B', 'Qwen 3 235B', '1214', 'My model', ''])
    assert.equal(compactModel(name), name);
  assert.equal(compactModel('DeepSeek V4 Flash 2048'), 'V4 Flash 2048');
  assert.equal(compactModel(undefined), undefined);
});

test('the mounted trigger shortens only its visible label and retains the model identity', () => {
  const file = client('model-selection');
  const mounted = mountWorkbench(file, readFileSync(file, 'utf8'), () => {});
  new Script(mounted, { filename: file });
  const start = mounted.indexOf('title:triggerDescription,children:') + 'title:triggerDescription,children:'.length;
  const end = mounted.indexOf(',`trigger`,true)', start) + ',`trigger`,true)'.length;
  assert(start > 40 && end > start);
  const label = new Function('currentChoice', 'modelLabel', 'renderModelLabel', 'OrbitModel',
    'return ' + mounted.slice(start, end));
  const model = { id: 'flash', name: 'DeepSeek V4.1 Flash 1214', badge: { text: 'New' } };
  const seen = label({ group: { provider: 'p' }, model }, model.name, (...args) => args, { compactModel });
  assert.deepEqual(seen, ['p', { ...model, name: 'V4.1 Flash' }, 'trigger', true]);
  assert.equal(model.name, 'DeepSeek V4.1 Flash 1214');
  assert.equal(label(undefined, 'Select a model', assert.fail, { compactModel }), 'Select a model');
  // The picker and accessible name still read the original catalog name.
  assert(mounted.includes('const modelLabel=waiting?t(`trigger.loading`):currentChoice?.model.name'));
  assert(mounted.includes('t(`trigger.ariaEffort`,{model:modelLabel,effort:effortLabel})'));
});

test('composer and conversation bar selectors resolve in the pinned clients', () => {
  const bundles = readdirSync(clients).map((name) => join(clients, name, 'lib/client.js'))
    .filter(existsSync).map((file) => readFileSync(file, 'utf8'));
  const css = chatStyle(source('src/chat.css') + '\n' + source('src/ui/studio.css'), bundles);
  assert.deepEqual(transformSync(css, { loader: 'css', logLevel: 'silent' }).warnings, []);
  assert(!/\.[A-Za-z0-9]+__/.test(css));
});

test('composer text and controls meet AA contrast in both themes', () => {
  const css = source('src/ui/editorial.css');
  const channel = (v) => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  const luminance = (hex) => [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)))
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + .05) / (low + .05);
  };
  for (const theme of ['  body {', '  body[data-ds-dark-theme] {']) {
    const block = css.slice(css.indexOf('\n' + theme)).split('}')[0];
    const color = (name) => block.match(new RegExp('--qc-' + name + ': (#[0-9a-f]{6});'))[1];
    for (const [text, surface] of [['ink','card'],['ink','chip'],['caption','card'],['caption','chip'],
      ['on-action','action'],['on-stop','stop'],['on-stop','stop-hover'],['accent-ink','user'],['amber-ink','rail']])
      assert(contrast(color(text), color(surface)) >= 4.5, theme + text + ' on ' + surface);
    assert(contrast(color('focus'), color('card')) >= 3, theme + 'focus');
  }
});
