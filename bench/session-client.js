// Browserless fixture for the web client's Session Controller and list store.
// The Cordis root, selection and remote inputs are isolated from the user's app.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, project } from '../scripts/harness.js';
import { patchSessionList } from '../scripts/session-list.js';

export const sessionId = i => 'd0109ff0-99cc-4f85-88cd-' + String(i + 1).padStart(12,'0');
export function rows(count) {
  return Array.from({ length: count }, (_, i) => ({
    sessionId: sessionId(i), updatedAt: 1700000000000 - i, agentAvailable: !i, running: !i,
    formatStatus: 'current', cwd: 'C:/sample/project' + (i % 12), blank: false,
    projections: { kind: 'cached', asOfSeq: 12, values: {
      title: 'Project task ' + i, sessionListMetadata: { blank: false, lastPromptAt: 1700000000000 - i },
    } },
  }));
}

const hash = text => createHash('sha256').update(text).digest('hex');
const dataURL = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');

export async function sessionClients() {
  const root = harness().root;
  const pkg = join(root, 'node_modules/@deepseek-ai');
  const pins = JSON.parse(readFileSync(join(project,'scripts/brand-inputs.json'),'utf8'));
  function pinned(file, digest = pins['node_modules/@deepseek-ai/' + file]) {
    const text = readFileSync(join(pkg,file),'utf8').replaceAll('\r\n','\n');
    assert.equal(hash(text), digest, file);
    return text;
  }
  // dsh-client-store is shipped in the frontend, not as a standalone dependency.
  // Use the actual store and its bundled dependency sources for both clients.
  const map = JSON.parse(pinned('dsh-web-frontend/dist/assets/index-BhM5BQUM.js.map',
    'c1efba1c81d68c0ef27c90f483f7c6b43ce79f54315082dbf825fa1314e8283d'));
  function moduleSource(suffix) {
    const source = map.sourcesContent[map.sources.findIndex(path => path.endsWith(suffix))];
    assert(source, suffix);
    return source;
  }
  let store = moduleSource('/client/store/lib/index.js');
  for (const [name, file] of [
    ['zustand/vanilla','/zustand/esm/vanilla.mjs'],
    ['zustand/middleware','/zustand/esm/middleware.mjs'],
    ['immer','/immer/dist/immer.mjs'],
  ]) store = store.replace('from "' + name + '"', () => 'from "' + dataURL(moduleSource(file)) + '"');
  const clientStore = await import(dataURL(store));
  const gateway = await import(pathToFileURL(join(pkg,'dsh-api-gateway/lib/client.node.js')));
  const require = createRequire(join(root,'package.json'));
  const cordis = require('@deepseek-ai/cordis');
  function load(text, name) {
    let result;
    const dependencies = {
      '@deepseek-ai/dsh-client-store': clientStore,
      '@deepseek-ai/dsh-api-gateway/client': gateway,
      '@deepseek-ai/cordis': name === 'UiSessionStatus' ? { ...cordis, Service: class {} } : cordis,
    };
    const window = { __ModuleLoader__: { load({ factory }) {
      result = factory(key => dependencies[key]);
    } } };
    Function('window', text.replace('return module.exports}});', 'return ' + name + '}});'))(window);
    assert.equal(typeof result, 'function', name);
    return result;
  }
  const original = pinned('dsh-api-session-controller/lib/client.js');
  const patched = patchSessionList(original);
  assert.throws(() => patchSessionList(patched), /Unexpected session list bundle/);
  const Status = load(pinned('dsh-client-ui-session-status/lib/client.js'), 'UiSessionStatus');
  const classes = { native: load(original,'ClientSessions'), orbit: load(patched,'ClientSessions') };
  function open(mode, items, overrides = {}) {
    const cleanup = [];
    const ctx = {
      effect(factory) { cleanup.push(factory()); },
      reflect: { provide() {} },
      plugin: () => ({ ctx: { extend: scope => ({ ...scope, effect() {} }) }, dispose() {} }),
      remote: { $on: () => () => {}, sessionStatus: {} },
    };
    const session = { list: async () => ({ ok: true, value: { items } }), ...overrides };
    const service = new classes[mode](ctx, { session });
    const pending = clientStore.createSnapshotStore(new Map());
    return {
      service, pending,
      attachStatus: () => new Status(ctx,service,pending),
      async close() { while (cleanup.length) await cleanup.pop()(); },
    };
  }
  return { open, hashes: { native: hash(original), orbit: hash(patched) } };
}
