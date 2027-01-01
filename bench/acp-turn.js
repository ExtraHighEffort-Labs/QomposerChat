import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';

// A resumed adapter must run with the original synthetic home and workspace.
export async function acpTurn(rpc, cwd, model, prompt, signal, { followUps = [], resumeId, commands = [] } = {}) {
  // ACP v2 dispatches slash commands from a single text block. Unknown names
  // (including /memory) fall through to the model, so never probe for support.
  const pending = [...commands];
  assert(pending.every(command => command === '/compact'), 'Only the native ACP /compact command is supported');
  const meta = { name: 'harness-benchmark', version: '1' };
  const init = await rpc.request('initialize', { protocolVersion: 2, clientInfo: meta, info: meta,
    capabilities: {}, clientCapabilities: {} }, signal);
  assert.equal(init.protocolVersion, 2);
  const setup = { cwd, mcpServers: [] };
  const session = resumeId === undefined
    ? await rpc.request('session/new', setup, signal)
    : await rpc.request('session/resume', { ...setup, sessionId: resumeId }, signal);
  // session/resume returns options and available commands without echoing the ID.
  const sessionId = resumeId === undefined ? session.sessionId : resumeId;
  if (pending.length) {
    assert(init.info?.name === 'deepseek-harness-acp' &&
      session.availableCommands?.some(entry => entry.type === 'command' && entry.name === 'compact'),
      'ACP adapter did not advertise native /compact');
  }
  await rpc.request('session/set_config_option', { sessionId, type: 'id', configId: 'model', value: model }, signal);
  const updates = new EventEmitter();
  rpc.onNotification((method, params) => {
    if (method === 'session/update' && params.sessionId === sessionId && params.update.state === 'idle') {
      updates.emit('idle', params.update);
    }
  });
  async function submit(text) {
    // A local command can reach idle before its request acknowledgement.
    const [[idle]] = await Promise.all([
      once(updates, 'idle', { signal }),
      rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, signal),
    ]);
    return idle;
  }

  const commandResults = [];
  for (const command of pending) {
    const idle = await submit(command);
    assert.equal(idle.stopReason, 'end_turn');
    const compact = idle._meta?.['deepseek-harness-acp/compact'];
    assert(['empty', 'compacted'].includes(compact?.outcome), 'Missing successful ACP compaction outcome');
    commandResults.push(compact);
  }
  const ready = performance.now();
  let result = await submit(prompt);
  for (const text of followUps) {
    assert.equal(result.stopReason, 'end_turn');
    result = await submit(text);
  }
  return { result, ready, sessionId, commandResults };
}
