import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { codingOutcome, testCommand } from './adaptive-policy.js';

const attempts = channel('orbit-code.attempt');
const fields = channel('orbit-code.usage-fields');
const edits = new Set(['edit', 'write', 'apply_patch']);
const count = n => Number.isSafeInteger(n) && n >= 0;
const add = (n, value) => count(n) && count(value) && count(n + value) ? n + value : null;
const digest = value => createHash('sha256').update(value).digest('hex');
const key = id => typeof id === 'string' && id.length && id.length <= 256 ? digest(id) : undefined;

function attempt(turn, { model, effort, escalated }) {
  const family = model === 'deepseek-flash' ? 'flash' : model === 'deepseek-v4-pro' ? 'pro' : 'other';
  turn.model = turn.requests && family !== turn.model ? 'mixed' : family;
  if (!['off', 'low', 'high', 'max'].includes(effort) || (turn.requests && turn.effort === null))
    turn.effort = null;
  else turn.effort = turn.requests && effort !== turn.effort ? 'mixed' : effort;
  turn.escalations = add(turn.escalations, typeof escalated === 'boolean' ? Number(escalated) : null);
  turn.requests++;
}

function usage(turn, data) {
  turn.messages++;
  // DeepSeek's translator initializes both counters to zero even with no wire usage.
  const u = data.usage;
  const observed = turn.fields;
  turn.fields = undefined;
  const empty = !observed && u?.inputTokens === 0 && u.outputTokens === 0 && !u.cacheReadTokens && !u.cacheWriteTokens;
  // Native input is uncached. The dashboard includes both cache buckets
  // in total input but only reports a cache hit count when supplied.
  const input = add(add(u?.inputTokens, u?.cacheReadTokens ?? 0), u?.cacheWriteTokens ?? 0);
  turn.inputTokens = add(turn.inputTokens, empty || observed?.input === false ? null : input);
  turn.outputTokens = add(turn.outputTokens, empty || observed?.output === false ? null : u?.outputTokens);
  turn.cachedTokens = add(turn.cachedTokens, empty ? null : u?.cacheReadTokens);
}

function manualCheck(name, raw) {
  if ((name !== 'bash' && name !== 'pwsh') || typeof raw !== 'string' || raw.length > 4096) return false;
  try { return testCommand(name, JSON.parse(raw)); } catch { return false; }
}

function call(turn, { name, arguments: raw, callId }) {
  turn.tools++;
  // No names, arguments or call identifiers survive the observation. A cap
  // makes repetition unknown instead of silently reporting a lower count.
  if (turn.repeatedTools !== null) {
    if (typeof name !== 'string' || name.length > 256 || typeof raw !== 'string' || raw.length > 65536)
      turn.repeatedTools = null;
    else {
      const fingerprint = digest(JSON.stringify([name, raw]));
      if (turn.seen.has(fingerprint)) turn.repeatedTools++;
      else if (turn.seen.size === 256) turn.repeatedTools = null;
      else turn.seen.add(fingerprint);
    }
  }
  const edit = edits.has(name);
  if (!edit && !manualCheck(name, raw)) return;
  const id = key(callId);
  if (!id || turn.pending.size >= 64 || turn.pending.has(id)) {
    turn.incomplete = true;
    if (edit) turn.failedEdits = null;
    return;
  }
  turn.pending.set(id, { edit, revision: turn.revision });
}

function result(turn, { message, meta, error }, time) {
  const id = key(message?.source?.callId ?? message?.toolCallId);
  const pending = turn.pending.get(id);
  if (!pending) return;
  turn.pending.delete(id);
  const failed = message.isError || error || meta?.stopped;
  let status = failed ? null : pending.status ?? null;
  if (pending.edit) {
    if (failed) turn.failedEdits = add(turn.failedEdits, 1);
    if (failed && !meta?.stopped) return;
    // A stopped patch may already have committed some operations.
    turn.revision++;
    turn.verifiedMs = null;
    if (failed) return;
    const check = meta?.orbit?.verification;
    if (!check || check.status === 'skipped') return;
    if (check.status === 'passed' && count(check.passed) && check.passed > 0 && check.failed === 0)
      status = 'passed';
    else if (check.status === 'failed') status = 'failed';
  }
  if (turn.firstCheck === undefined) turn.firstCheck = status;
  if (!pending.edit && pending.revision !== turn.revision) return;
  turn.verifiedMs = status === 'passed' ? Math.max(0, time - turn.start) : null;
}

function finish(turn, endedAt, reason) {
  const outcome = reason === 'completed' ? 'completed' : reason === 'error' ? 'failed' :
    reason === 'aborted' ? 'cancelled' : 'other';
  // The session omits usage for discarded attempts. Never present the
  // surviving messages' subtotal as a whole-turn measurement.
  const measured = turn.messages > 0 && turn.messages === turn.requests;
  const elapsedMs = Math.max(0, endedAt - turn.start);
  return {
    endedAt, elapsedMs,
    verifiedMs: outcome === 'completed' && !turn.incomplete && !turn.pending.size &&
      count(turn.verifiedMs) && turn.verifiedMs <= elapsedMs ? turn.verifiedMs : null,
    requests: turn.requests,
    inputTokens: measured ? turn.inputTokens : null,
    outputTokens: measured ? turn.outputTokens : null,
    cachedTokens: measured ? turn.cachedTokens : null,
    tools: turn.tools, repeatedTools: turn.repeatedTools, failedEdits: turn.failedEdits,
    firstCheck: turn.firstCheck ?? null, model: turn.model, effort: turn.effort,
    escalations: turn.escalations, outcome,
  };
}

export function installPerformance(ctx, states) {
  const agents = new WeakMap(), active = new Map(), turns = [];
  ctx.on('agent/created', ({ agent }) => { agents.set(agent.session, agent); });
  ctx.on('agent/disposed', ({ agent }) => {
    agents.delete(agent.session);
    const id = String(agent.session.id);
    if (active.get(id)?.agent === agent) active.delete(id);
  });
  const receive = event => {
    try {
      const turn = active.get(String(event.sessionId));
      if (turn) attempt(turn, event);
    } catch { /* Diagnostics subscribers must never throw into the adapter. */ }
  };
  const presence = ({sessionId,input,output}) => {
    const turn = active.get(sessionId);
    if (turn) turn.fields = {input,output};
  };
  ctx.effect(() => {
    attempts.subscribe(receive);
    fields.subscribe(presence);
    return () => { attempts.unsubscribe(receive); fields.unsubscribe(presence); active.clear(); turns.length = 0; };
  });

  // Only the live tool observer has both the exit code and visible output.
  // Hold just its verdict until the session commits the matching result.
  ctx.on('tools/result', (exec, result) => {
    if (!exec.agent) return;
    const turn = active.get(String(exec.agent.session.id));
    if (turn?.agent !== exec.agent || states.get(exec.agent)?.verifying?.id === exec.callId) return;
    // Program calls don't emit standalone session tool events. They can
    // still change the files a previous check covered.
    if (exec.parent && edits.has(exec.name) && (!result.isError || result.meta?.stopped)) {
      turn.revision++;
      turn.verifiedMs = null;
    }
    if (exec.name !== 'bash' && exec.name !== 'pwsh') return;
    const pending = turn.pending.get(key(exec.callId));
    if (pending && !pending.edit) pending.status = codingOutcome(exec, result);
  });

  ctx.on('session/event', (session, { type, time = Date.now(), data, surfaceOp }) => {
    const agent = agents.get(session);
    if (!agent || !states.has(agent) || (surfaceOp && surfaceOp !== 'append')) return;
    if (!count(time)) time = Date.now();
    const id = String(session.id);
    if (type === 'turn/start') {
      if (active.size >= 100 && !active.has(id)) return;
      active.set(id, { agent, number: data.turn, start: time, requests: 0, messages: 0,
        model: 'other', effort: null, escalations: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0,
        tools: 0, repeatedTools: 0, failedEdits: 0, seen: new Set(), pending: new Map(),
        revision: 0, verifiedMs: null });
      return;
    }
    const turn = active.get(id);
    if (turn?.agent !== agent || turn.number !== data?.turn) return;
    if (type === 'assistant/message') usage(turn, data);
    if (type === 'tool/call') call(turn, data);
    if (type === 'tool/result') result(turn, data, time);
    if (type === 'turn/end') {
      active.delete(id);
      const row = finish(turn, time, data.reason?.kind);
      turns.unshift(row);
      if (turns.length > 100) turns.pop();
      try { states.get(agent).log('performance', { ...row }); } catch { /* Optional tracing. */ }
    }
  });
  return { snapshot: () => ({ turns: turns.map(row => ({ ...row })) }) };
}
