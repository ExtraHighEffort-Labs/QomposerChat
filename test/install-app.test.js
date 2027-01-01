import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Script } from 'node:vm';
import { transformSync } from 'esbuild';
import { harness } from '../scripts/harness.js';
import { prepareInstall } from '../scripts/install-app.js';

test('pinned install metadata launches the deployment root and uses local icons', () => {
  const web = 'node_modules/@deepseek-ai/dsh-web-frontend/dist/';
  const read = file => prepareInstall(web + file, readFileSync(join(harness().root, web, file), 'utf8'));
  const page = read('index.html');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'QomposerChat');
  assert.equal(manifest.short_name, manifest.name);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, manifest.theme_color);
  assert.ok(page.includes(`<meta name="theme-color" content="${manifest.theme_color}" />`));
  assert.match(page, /rel="apple-touch-icon" href="\.\/apple-touch-icon\.png"/);
  const link = page.match(/rel="manifest" href="([^"]+)"/)[1];
  const root = 'https://example.test/prefix/';
  const base = new URL(link, root + 'index.html?test=1#fragment');
  assert.equal(base.href, root + 'manifest.webmanifest');
  assert.equal(new URL(manifest.start_url, base).href, root);
  assert.equal(new URL(manifest.scope, base).href, root);
  assert.deepEqual(manifest.icons.map(icon => new URL(icon.src, base).href),
    ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png'].map(name => root + name));
  assert.equal(prepareInstall('other/index.html', 'unchanged'), 'unchanged');
  assert.throws(() => prepareInstall(web + 'index.html', '<head></head>'), /metadata/);
});

// Exercise the actual JSX and callbacks without a renderer, browser or server.
const script = new Script(transformSync(readFileSync(new URL('../src/ui/install-app.jsx', import.meta.url), 'utf8'),
  { loader: 'jsx', format: 'cjs' }).code);
function fixture(navigator = {}, hasManifest = true) {
  const mode = new EventTarget();
  const window = Object.assign(new EventTarget(), { navigator, matchMedia: () => mode });
  window.top = window;
  function load() {
    const module = {};
    script.runInNewContext({
      module, window, document: { querySelector: () => hasManifest },
      React: {
        useSyncExternalStore: (_, snapshot) => snapshot(),
        createElement: (type, props, ...children) =>
          typeof type === 'function' ? type(props) : { type, props, children },
      },
    });
    return module.exports;
  }
  const { InstallApp, mountInstallPrompt } = load();
  const release = mountInstallPrompt();
  const text = () => InstallApp().children[0].children[0].children[0];
  const button = () => InstallApp().children[1]?.props;
  function offer(prompt, userChoice) {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(Object.assign(event, { prompt, userChoice }));
    return event.defaultPrevented;
  }
  return { window, mode, load, release, text, button, offer, InstallApp };
}

test('a prompt survives opening Settings, is single-use and cleans up across bundles', async () => {
  const { window, mode, load, release, text, button, offer } = fixture();
  const second = load().mountInstallPrompt();
  assert.equal(getEventListeners(window, 'beforeinstallprompt').length, 1);
  let calls = 0;
  assert.ok(offer(() => { calls++; }, Promise.resolve({ outcome: 'dismissed' })));
  assert.equal(calls, 0);
  release();
  release();
  const click = button().onClick;
  const done = click();
  assert.equal(calls, 1);
  assert.ok(button().disabled);
  await click();
  await done;
  assert.equal(calls, 1);
  assert.equal(button(), undefined);
  assert.match(text(), /browser menu/);
  second();
  for (const name of ['beforeinstallprompt', 'appinstalled'])
    assert.equal(getEventListeners(window, name).length, 0);
  assert.equal(getEventListeners(mode, 'change').length, 0);
});

test('browser failure falls back and acceptance alone does not claim installation', async () => {
  const { window, text, button, offer } = fixture();
  offer(() => { throw Error('synthetic prompt failure'); });
  await button().onClick();
  assert.match(text(), /couldn’t open.*browser menu/);
  offer(async () => ({ outcome: 'accepted' }));
  await button().onClick();
  assert.match(text(), /accepted/);
  assert.equal(button(), undefined);
  window.dispatchEvent(new Event('appinstalled'));
  assert.match(text(), /is installed/);
});

test('a late prompt result cannot undo a confirmed installation', async () => {
  const { window, text, button, offer } = fixture();
  offer(async () => ({ outcome: 'dismissed' }));
  const done = button().onClick();
  assert.equal(offer(() => {}), false);
  window.dispatchEvent(new Event('appinstalled'));
  await done;
  assert.match(text(), /is installed/);
  assert.equal(button(), undefined);
});

test('standalone mode wins over pending prompts and viewer shells omit installation', async () => {
  const { mode, text, button, offer } = fixture();
  offer(async () => ({ outcome: 'accepted' }));
  const done = button().onClick();
  mode.matches = true;
  mode.dispatchEvent(new Event('change'));
  await done;
  assert.match(text(), /running in its own window/);
  assert.equal(offer(() => {}), false);
  assert.equal(button(), undefined);
  assert.match(fixture({ standalone: true }).text(), /running in its own window/);
  assert.equal(fixture({}, false).InstallApp(), null);
});

test('manual instructions follow platform and secure context', () => {
  assert.match(fixture({ userAgent: 'iPhone' }).text(), /Share.*Add to Home Screen/);
  assert.match(fixture({ userAgent: 'Macintosh', maxTouchPoints: 5 }).text(), /Share/);
  assert.match(fixture({ userAgent: 'Macintosh Safari' }).text(), /Add to Dock/);
  assert.match(fixture({ userAgent: 'Android' }).text(), /Add to Home screen/);
  const app = fixture();
  app.window.isSecureContext = false;
  assert.match(app.text(), /localhost or over HTTPS/);
});
