import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import test from 'node:test';
import { installPerformance } from '../src/performance.js';

const attempts = channel('orbit-code.attempt');
const totals = '# tests 2\n# pass 2\n# fail 0';
const pass = { status: 'passed', passed: 2, failed: 0 };
const usage = { inputTokens: 9, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 1 };

function fixture(t) {
  const states = new Map(), hooks = {}, trace = [];
  let dispose;
  const recorder = installPerformance({
    on(name, hook) { hooks[name] = hook; },
    effect(setup) { dispose = setup(); },
  }, states);
  t.after(dispose);
  function create(id = 'private-session') {
    const session = { id }, agent = { session };
    states.set(agent, { log: (event, row) => trace.push({ event, row }) });
    hooks['agent/created']({ agent });
    let turn = 0, serial = 0;
    function emit(type, time, data, surfaceOp) {
      hooks['session/event'](session, { type, time, data: { turn, ...data }, surfaceOp });
    }
    function start(time = 1000) { turn++; emit('turn/start', time); }
    function end(kind = 'completed', time = 1100) {
      emit('turn/end', time, { reason: { kind } });
      return recorder.snapshot().turns[0];
    }
    function attempt(options) {
      attempts.publish({ sessionId: id, model: 'deepseek-flash', effort: 'low', escalated: false, ...options });
    }
    function call(name, args = {}) {
      const callId = 'private-call-' + ++serial;
      emit('tool/call', 1001, { callId, name, arguments: JSON.stringify(args) });
      return callId;
    }
    function result(callId, time, meta, isError = false, text = 'private-result') {
      emit('tool/result', time, { meta, message: { source: { callId }, isError,
        content: [{ type: 'text', text }] } }, 'append');
    }
    function edit(check, time = 1020) {
      result(call('edit', { file_path: 'private-path' }), time, { orbit: { verification: check } });
    }
    function shell(command = 'node --test', text = totals, value = {}, time = 1050, beforeResult) {
      const callId = call('pwsh', { command });
      beforeResult?.();
      hooks['tools/result']({ agent, name: 'pwsh', callId, rootCallId: callId,
        signal: new AbortController().signal, arguments: { command } },
      { isError: false, content: [{ type: 'text', text }],
        value: { kind: 'foreground', exitCode: 0, stdout: {}, stderr: {}, ...value } });
      result(callId, time, {}, false, text);
    }
    return { agent, start, end, emit, attempt, call, result, edit, shell };
  }
  return { ...create(), create, hooks, states, trace, ...recorder };
}

test('only completed rows leave the recorder, with actual wire choices and final verification time', t => {
  const f = fixture(t);
  f.attempt();
  f.start();
  f.attempt();
  f.emit('assistant/message', 1003, { usage }, 'append');
  f.emit('assistant/message', 1004, { usage }, { op: 'replace' });
  f.edit({ status: 'failed', failed: 1 });
  f.attempt({ model: 'deepseek-v4-pro', effort: 'max', escalated: true });
  f.emit('assistant/message', 1030, { usage }, 'append');
  f.edit(pass, 1040);
  f.shell();
  assert.deepEqual(f.snapshot(), { turns: [] });
  assert.deepEqual(f.trace, []);
  const row = f.end();
  assert.deepEqual(row, {
    endedAt: 1100, elapsedMs: 100, verifiedMs: 50, requests: 2,
    inputTokens: 24, outputTokens: 6, cachedTokens: 4, tools: 3, repeatedTools: 1,
    failedEdits: 0, firstCheck: 'failed', model: 'mixed', effort: 'mixed',
    escalations: 1, outcome: 'completed',
  });
  assert.deepEqual(f.trace, [{ event: 'performance', row }]);
  row.tools = 42;
  f.trace[0].row.tools = 8;
  assert.equal(f.snapshot().turns[0].tools, 3);
});

test('attempts count retries, missing or invalid usage never becomes a whole-turn total', t => {
  const f = fixture(t);
  f.start();
  f.attempt();
  f.emit('assistant/attempt', 1010);
  f.attempt();
  f.emit('assistant/message', 1020, { usage });
  const row = f.end();
  assert.equal(row.requests, 2);
  assert.equal(row.model, 'flash');
  assert.deepEqual([row.inputTokens, row.outputTokens, row.cachedTokens], [null, null, null]);
  for (const missing of [undefined, {}, { inputTokens: 0, outputTokens: 0, totalTokens: 0 }]) {
    f.start();
    f.attempt();
    f.emit('assistant/message', 1004, { usage });
    f.attempt();
    f.emit('assistant/message', 1005, { usage: missing });
    const r = f.end();
    assert.deepEqual([r.inputTokens, r.outputTokens, r.cachedTokens], [null, null, null]);
  }
  f.start();
  f.attempt();
  f.emit('assistant/message', 1005, { usage: { inputTokens: -1, outputTokens: 5 } });
  const partial = f.end();
  assert.deepEqual([partial.inputTokens, partial.outputTokens, partial.cachedTokens], [null, 5, null]);
  f.start();
  f.attempt();
  f.emit('assistant/message', 1005, { usage: { inputTokens: 8, outputTokens: 5 } });
  const uncached = f.end();
  assert.deepEqual([uncached.inputTokens, uncached.outputTokens, uncached.cachedTokens], [8, 5, null]);
});

test('only final passing checks after edits verify a completed turn', t => {
  const f = fixture(t);
  for (const invalidate of [
    () => f.edit(undefined, 1060),
    () => f.edit({ status: 'passed', passed: 0, failed: 0 }, 1060),
    () => f.result(f.call('apply_patch'), 1060, { stopped: true, orbit: { verification: pass } }),
    () => f.shell('npm test', totals, { exitCode: 1 }, 1060),
    () => f.shell('npm test', 'ok', {}, 1060),
    () => f.hooks['tools/result']({ agent: f.agent, name: 'edit', callId: 'nested', parent: {} }, { isError: false }),
    () => f.call('write'),
  ]) {
    f.start();
    f.edit(pass);
    invalidate();
    const row = f.end();
    assert.equal(row.firstCheck, 'passed');
    assert.equal(row.verifiedMs, null);
  }
  f.start();
  f.shell('node --test', totals, {}, 1050, () => f.edit(undefined));
  assert.equal(f.end().verifiedMs, null);
  f.start();
  f.result(f.call('write'), 1010, {}, true);
  f.result(f.call('apply_patch'), 1020, { stopped: true });
  f.shell(String.raw`python -I C:\Tools\agent-heavy.py npm.cmd test`);
  const repaired = f.end();
  assert.equal(repaired.verifiedMs, 50);
  assert.equal(repaired.failedEdits, 2);
  for (const [kind, outcome] of [['aborted', 'cancelled'], ['error', 'failed'], ['max-tokens', 'other']]) {
    f.start();
    f.edit(pass);
    const row = f.end(kind);
    assert.equal(row.outcome, outcome);
    assert.equal(row.verifiedMs, null);
  }
});

test('manual checks require matching runner, structured foreground exit and unambiguous totals', t => {
  const f = fixture(t);
  for (const args of [
    ['echo hello'], ['npm test && echo done'], ['node --test', '2 passed'],
    ['node --test', totals, { kind: 'background' }], ['npm test', totals, { exitCode: null }],
    ['npm test', totals, { stdout: { truncated: true } }], ['npm test', totals, { timedOut: true }],
    ['npm test', totals, { sandbox: { denied: true } }],
  ]) {
    f.start();
    f.shell(...args);
    const row = f.end();
    assert.equal(row.firstCheck, null);
    assert.equal(row.verifiedMs, null);
  }
  f.start();
  f.result(f.call('bash', { command: 'node --test' }), 1030, {}, false, totals);
  assert.equal(f.end().verifiedMs, null);
  f.start();
  f.shell('npm test', '# tests 2\n# pass 1\n# fail 1', { exitCode: 1 });
  assert.equal(f.end().firstCheck, 'failed');
});

test('concurrent sessions, disposal, foreign events and untrusted labels stay isolated', t => {
  const f = fixture(t), other = f.create('private-other');
  f.start();
  other.start();
  other.attempt({ model: 'deepseek-v4-pro', effort: 'off' });
  f.attempt({ model: 'private-model', effort: 'private-effort' });
  f.emit('turn/end', 1020, { turn: 100 });
  f.call('private-tool', { path: 'private-value' });
  const row = f.end('private-outcome', 'private-time');
  assert.ok(Number.isSafeInteger(row.endedAt));
  assert.equal(row.model, 'other');
  assert.equal(row.outcome, 'other');
  assert.equal(row.effort, null);
  assert.equal(row.requests, 1);
  assert.equal(other.end().model, 'pro');
  f.start();
  f.hooks['agent/disposed']({ agent: f.agent });
  f.end();
  f.states.delete(other.agent);
  other.start();
  other.end();
  assert.equal(f.snapshot().turns.length, 2);
  assert.doesNotMatch(JSON.stringify([f.trace, f.snapshot()]), /private/);
});

test('retention, fingerprint and active-call caps fail conservatively even if trace writing fails', t => {
  const f = fixture(t);
  f.states.get(f.agent).log = () => { throw Error('trace unavailable'); };
  for (let i = 1; i <= 102; i++) {
    f.start();
    f.end('completed', 1000 + i);
  }
  assert.deepEqual(f.snapshot().turns.map(r => r.endedAt), Array.from({ length: 100 }, (_, i) => 1102 - i));
  f.start();
  for (let i = 0; i < 257; i++) f.call('read', { i });
  assert.equal(f.end().repeatedTools, null);
  f.start();
  f.call('write', { content: 'x'.repeat(65537) });
  for (let i = 0; i < 64; i++) f.call('edit');
  const row = f.end();
  assert.equal(row.repeatedTools, null);
  assert.equal(row.failedEdits, null);
});
