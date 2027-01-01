import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { teamCheckPresets } from './project-checks.js';
import { verificationOutcome } from './verify-rules.js';

const name = process.platform === 'win32' ? 'pwsh' : 'bash';
const description = 'Run the approved team check';

// Both native shells advertise a description but accept command alone. The
// guard sees the original JSON snapshot, before any executor defaults.
function approved(exec, command) {
  const args = exec?.arguments;
  const cwd = exec?.agent?.session?.header?.cwd;
  if (exec?.name !== name || exec.definition?.name !== name ||
      typeof exec.definition.output?.render !== 'function' ||
      exec.host !== undefined || exec.parent !== undefined || exec.signal?.aborted !== false ||
      typeof exec.token !== 'symbol' || typeof exec.callId !== 'string' ||
      !exec.callId.trim() || exec.rootCallId !== exec.callId ||
      typeof cwd !== 'string' || !isAbsolute(cwd) ||
      !args || Object.getPrototypeOf(args) !== Object.prototype) return false;
  const field = Object.getOwnPropertyDescriptor(args, 'command');
  const label = Object.getOwnPropertyDescriptor(args, 'description');
  return field?.enumerable === true && field.value === command &&
    (!label || (label.enumerable && label.value === description)) &&
    Reflect.ownKeys(args).length === (label ? 2 : 1);
}

function complete(stream) {
  return typeof stream?.text === 'string' && stream.truncated === false &&
    stream.spillPath === undefined && !stream.redacted;
}

function outcome(exec, result, cwd) {
  const { value, content, meta } = result ?? {};
  const sandbox = value?.sandbox;
  if (result?.isError !== false || result.error !== undefined || value?.kind !== 'foreground' ||
      sandbox?.mode !== 'read-only' || sandbox.denied !== false ||
      (sandbox.runnerFailed !== undefined && sandbox.runnerFailed !== false) ||
      !['full', 'partial'].includes(sandbox.enforcement)) return { status: 'blocked' };
  if (value.cwd !== cwd || (meta !== undefined && meta?.cwd !== cwd))
    return { status: 'unknown', stale: true };
  if (value.timedOut === true) return { status: 'timeout' };
  if (value.timedOut !== false || !Number.isFinite(value.timeoutMs) || value.timeoutMs <= 0 ||
      value.aborted !== false || value.stopped !== undefined ||
      value.signal !== null || !Number.isSafeInteger(value.exitCode) ||
      !complete(value.stdout) || !complete(value.stderr) ||
      result.redacted || result.truncated || value.redacted || value.truncated ||
      (meta !== undefined && !isDeepStrictEqual(meta, { cwd })) ||
      !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text' ||
      typeof content[0].text !== 'string' ||
      !isDeepStrictEqual(content, exec.definition.output.render(exec.arguments, value)))
    return { status: 'unknown' };
  // Parse only the complete, visible native projection. No stream fallback.
  return verificationOutcome({ text: content[0].text, exitCode: value.exitCode });
}

export function createTeamCheck(id) {
  const preset = teamCheckPresets().find(item => item.id === id);
  if (!preset) throw Object.assign(Error('Invalid team check.'), { code: 'invalid_check' });
  const { command } = preset;
  let pending, settled;

  // The registry mints a fresh symbol for every dispatch, even if the model
  // reuses a call ID. Policy may check the same execution more than once.
  function matches(exec) {
    return pending.callId === exec?.callId && pending.token === exec.token;
  }
  function current(exec) {
    return pending.agent === exec.agent && pending.session === exec.agent.session &&
      pending.cwd === exec.agent.session.header.cwd && pending.definition === exec.definition &&
      pending.render === exec.definition.output.render && pending.description === exec.arguments.description;
  }
  function allow(exec) {
    try {
      if (settled || !approved(exec, command)) return false;
      if (pending) return matches(exec) && current(exec);
      const { agent, definition, callId, token } = exec;
      pending = { agent, session: agent.session, cwd: agent.session.header.cwd, definition,
        render: definition.output.render, callId, token, description: exec.arguments.description };
      return true;
    } catch { return false; }
  }
  function result(exec, toolResult) {
    if (settled) return;
    try {
      // A native approval refusal can settle the call before guards run.
      if (!pending) {
        if (toolResult?.isError === true && approved(exec, command))
          settled = { status: 'blocked', checks: 0 };
        return;
      }
      if (!matches(exec)) return;
      settled = { status: 'unknown', checks: 1 };
      if (exec.agent?.session?.header?.cwd !== pending.cwd) settled.stale = true;
      else if (approved(exec, command) && current(exec))
        Object.assign(settled, outcome(exec, toolResult, pending.cwd));
    } catch { /* A malformed result or failed renderer cannot earn a retry. */ }
    finally { if (settled) pending = undefined; }
  }
  return { command, name, allow, result,
    evidence: () => ({ status: 'unknown', checks: 0, stale: false, ...settled }) };
}
