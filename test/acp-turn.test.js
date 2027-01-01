import assert from 'node:assert/strict';
import test from 'node:test';
import { acpTurn } from '../bench/acp-turn.js';

const compact = { outcome: 'compacted', items: 3, retried: false };
const availableCommands = [{ type: 'command', name: 'compact' }];

function fixture({ advertised = availableCommands, metadata = compact, stopReason = 'end_turn' } = {}) {
  const calls = [], prompts = [];
  let notify, busy = false;
  const rpc = {
    onNotification(callback) { notify = callback; },
    async request(method, params, signal) {
      assert.equal(signal, controller.signal);
      calls.push(method);
      if (method === 'initialize') return { protocolVersion: 2, info: { name: 'deepseek-harness-acp' } };
      if (method === 'session/new') return { sessionId: 'saved', availableCommands: advertised };
      assert.equal(params.sessionId, 'saved');
      if (method === 'session/resume') {
        assert.deepEqual(params, { cwd: 'workspace', mcpServers: [], sessionId: 'saved' });
        return { availableCommands: advertised };
      }
      if (method === 'session/set_config_option') {
        assert.deepEqual(params, { sessionId: 'saved', type: 'id', configId: 'model', value: 'deepseek-flash' });
        return {};
      }
      assert.equal(method, 'session/prompt');
      assert.equal(busy, false, 'started a prompt before the previous idle');
      busy = true;
      const text = params.prompt[0].text;
      assert.deepEqual(params.prompt, [{ type: 'text', text }]);
      prompts.push(text);
      const update = { state: 'idle', stopReason, index: prompts.length };
      notify('session/update', { sessionId: 'other', update });
      const finish = () => {
        busy = false;
        notify('session/update', { sessionId: 'saved', update });
      };
      if (text === '/compact') {
        update._meta = { 'deepseek-harness-acp/compact': metadata };
        finish(); // Commands can finish before acknowledgement.
      } else setImmediate(finish);
      return { messageId: String(prompts.length) };
    },
  };
  const controller = new AbortController();
  const run = options => acpTurn(rpc, 'workspace', 'deepseek-flash', 'first', controller.signal, options);
  return { run, calls, prompts };
}

test('ACP defaults create a session and return its idle update', async () => {
  const { run, calls } = fixture();
  const start = performance.now();
  const { ready, result, sessionId, commandResults } = await run();
  assert.deepEqual(calls, ['initialize', 'session/new', 'session/set_config_option', 'session/prompt']);
  assert(ready >= start && ready <= performance.now());
  assert.equal(sessionId, 'saved');
  assert.equal(result.index, 1);
  assert.deepEqual(commandResults, []);
});

test('ACP resumes by ID, compacts first and waits for each follow-up', async () => {
  const { run, calls, prompts } = fixture();
  const turn = await run({ resumeId: 'saved', commands: ['/compact'], followUps: ['second', 'third'] });
  assert.equal(calls[1], 'session/resume');
  assert(!calls.includes('session/new'));
  assert.equal(turn.sessionId, 'saved');
  assert.deepEqual(turn.commandResults, [compact]);
  assert.deepEqual(prompts, ['/compact', 'first', 'second', 'third']);
  assert.equal(turn.result.index, 4);
});

test('ACP refuses unsupported or unadvertised commands before submitting any text', async () => {
  const unknown = fixture();
  await assert.rejects(unknown.run({ commands: ['/compact', '/memory'] }), /Only the native/);
  assert.deepEqual(unknown.prompts, []);
  const missing = fixture({ advertised: [] });
  await assert.rejects(missing.run({ commands: ['/compact'] }), /did not advertise/);
  assert.deepEqual(missing.prompts, []);
});

test('ACP stops after an unverified command or failed intermediate turn', async () => {
  const missing = fixture({ metadata: null });
  await assert.rejects(missing.run({ commands: ['/compact'] }), /compaction outcome/);
  assert.deepEqual(missing.prompts, ['/compact']);
  const failed = fixture({ stopReason: 'error' });
  await assert.rejects(failed.run({ followUps: ['second'] }), /end_turn/);
  assert.deepEqual(failed.prompts, ['first']);
});
