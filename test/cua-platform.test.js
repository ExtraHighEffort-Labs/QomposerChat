import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Script } from 'node:vm';
import { harness, project } from '../scripts/harness.js';
import { mountWorkbench } from '../scripts/workbench.js';

const file = 'node_modules/@deepseek-ai/dsh-cua/lib/client.js';
const pins = JSON.parse(readFileSync(join(project, 'scripts/brand-inputs.json'), 'utf8'));
const original = readFileSync(join(harness().root, file), 'utf8').replaceAll('\r\n', '\n');
assert.equal(createHash('sha256').update(original).digest('hex'), pins[file]);
const included = new Map();
const revised = mountWorkbench(file, original, (name, content) => included.set(name, content));

// Exercise the actual registration and provider projection in both bundles.
// Only the surrounding Cordis services and the inventory response are simulated.
function registration(source) {
  const start = source.indexOf('const PROVIDER_PLATFORMS=');
  const end = source.indexOf('function selectApplicationApproval(', start);
  assert(start > 0 && end > start);
  return new Script(source.slice(start, end) + '\nregisterCuaActionRows').runInNewContext({
    NS$1:'cuaActions', CuaActionRow() {},
    require(name) { assert.equal(name, 'react'); return {}; },
    _deepseek_ai_dsh_client_store:{createSnapshotStore(value) {
      const listeners = new Set();
      return {
        getSnapshot: () => value,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        update(fn) { value = {...value}; fn(value); for (const listener of listeners) listener(); },
      };
    }},
  });
}
const before = registration(original);
const after = registration(revised);
const inventory = (...names) => ({ok:true, value:{entries:names.map(name => ({
  moduleName:'@deepseek-ai/dsh-cua-' + name, enabled:true,
}))}});

function mount(register, list, allowed = true) {
  const events = new Map(), cleanup = [];
  let source, grant, release;
  function on(event, listener) {
    assert(!events.has(event));
    events.set(event, listener);
    return () => events.delete(event);
  }
  function access(value) {
    if (!value) { release?.(); release = undefined; }
    else if (!release && grant) {
      const effects = [...grant()];
      release = () => { for (const stop of effects.reverse()) stop(); };
    }
  }
  register({
    effect() {}, // dictionary registration
    inject(deps, start) {
      assert(deps.includes('remote:pluginInventory'));
      start({
        on, remote:{pluginInventory:{list}, $on:on},
        effect(setup) { cleanup.push(setup()); },
        remoteAccess:{whenAccess(action, setup) {
          assert.equal(action, 'pluginInventory/list');
          grant = setup;
          access(allowed);
        }},
      });
    },
    slots:{
      inject(name, setup) { assert.equal(name, 'tool.call.toolview'); setup(); },
      register(slot) { assert.equal(slot.key, 'cua'); source = slot.inject().hooks.cuaHost; },
    },
  });
  return {
    access, platform:() => source.getSnapshot().platform,
    watch:(listener = () => {}) => source.subscribe(listener),
    emit:(event, ...args) => events.get(event)?.(...args),
    dispose() { access(false); for (const stop of cleanup) stop(); events.clear(); },
  };
}

test('the pinned action-row change preserves permission reads and enters the build fingerprint', () => {
  new Script(revised);
  assert(included.get('ui/cua-platform.js')?.includes('observePlatform'));
  const rest = text => text.slice(text.indexOf('ctx.slots.inject(`tool.call.toolview`,'));
  assert(rest(original).includes('readNativePlatforms(ctx.remote.pluginInventory)'));
  assert.equal(rest(revised), rest(original));
  assert.throws(() => mountWorkbench(file, revised, () => {}), /Expected a unique cua anchor/);
});

test('registration and the first connection read no inventory until an action row subscribes', async t => {
  // Size of one decoded response in the desktop trace. No real profile data.
  const sample = inventory('macos');
  const meta = sample.value.entries[0].meta = {icon:''};
  meta.icon = 'a'.repeat(443980 - Buffer.byteLength(JSON.stringify(sample)));
  const wire = JSON.stringify(sample);
  for (const [name, register, expected] of [['original', before, 2], ['revised', after, 0]]) {
    let calls = 0, decoded = 0;
    const tab = mount(register, () => {
      calls++;
      decoded += Buffer.byteLength(wire);
      return JSON.parse(wire);
    });
    tab.emit('connection/reset');
    await settle();
    t.diagnostic(JSON.stringify({name, phase:'registration + first connection, no rows', calls, decoded}));
    assert.equal(calls, expected);
    const a = tab.watch(), b = tab.watch();
    await settle();
    assert.equal(tab.platform(), 'macos');
    assert.equal(calls, register === before ? 2 : 1);
    a(); b();
    if (register === after) {
      tab.emit('settings/document-updated', 'cua-macos');
      tab.emit('plugin-manager/changed');
      tab.emit('connection/reset');
      assert.equal(calls, 1);
      const close = tab.watch();
      await settle();
      assert.equal(calls, 2);
      close();
    }
    tab.dispose();
  }
});

test('refresh only when needed, retaining provider order and rejecting superseded answers', async () => {
  const calls = [];
  const tab = mount(after, () => {
    const call = Promise.withResolvers();
    calls.push(call);
    return call.promise;
  });
  const stop = tab.watch();
  tab.emit('settings/document-updated', 'locale');
  assert.equal(calls.length, 1);
  tab.emit('settings/document-updated', 'ui-cua');
  const latest = inventory('macos', 'windows', 'macos');
  latest.value.entries[2].enabled = false;
  calls[1].resolve(latest);
  await settle();
  calls[0].resolve(inventory('macos'));
  await settle();
  assert.equal(tab.platform(), 'windows');
  tab.emit('plugin-manager/changed');
  calls[2].resolve({ok:false});
  await settle();
  assert.equal(tab.platform(), 'windows');
  tab.emit('connection/reset');
  calls[3].reject(Error('disconnected'));
  await settle();
  assert.equal(tab.platform(), 'windows');
  stop();
  tab.emit('connection/reset');
  tab.emit('plugin-manager/changed');
  assert.equal(calls.length, 4);
  const close = tab.watch();
  calls[4].resolve(inventory('unknown'));
  await settle();
  assert.equal(tab.platform(), null);
  close(); tab.dispose();
});

test('grants, late responses and disposal stay local to the subscribing peer', async () => {
  const slow = Promise.withResolvers(), last = Promise.withResolvers();
  const replies = [inventory('windows'), slow.promise, inventory('macos'), last.promise];
  const tab = mount(after, () => replies.shift(), false);
  const other = mount(after, () => inventory('windows'));
  const stop = tab.watch(), close = other.watch();
  assert.equal(replies.length, 4);
  tab.access(true);
  await settle();
  assert.equal(tab.platform(), 'windows');
  tab.emit('connection/reset');
  tab.access(false);
  assert.equal(tab.platform(), null);
  tab.emit('connection/reset');
  assert.equal(replies.length, 2);
  tab.access(true);
  await settle();
  slow.resolve(inventory('windows'));
  await settle();
  assert.equal(tab.platform(), 'macos');
  assert.equal(other.platform(), 'windows');
  tab.emit('plugin-manager/changed');
  assert.equal(replies.length, 0);
  tab.dispose();
  last.resolve(inventory('macos'));
  await settle();
  assert.equal(tab.platform(), null);
  stop(); close(); other.dispose();
});
