import { verificationOutcome } from './verify-rules.js';

// A claim can include injected context or several queued instructions. Only
// lower effort for a single direct question whose entire text we recognize.
export function routinePrompt(messages) {
  if (!Array.isArray(messages) || messages.length !== 1) return false;
  const message = messages[0];
  if (message?.role !== 'user' || message.source?.kind !== 'user' || message.source.form !== undefined ||
      !Array.isArray(message.content) || message.content.length !== 1) return false;
  const block = message.content[0];
  if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length > 120 ||
      /[\r\n\u2028\u2029]/.test(block.text)) return false;
  const text = block.text.trim().replace(/[ \t]+/g, ' ');
  if (/^(?:hi|hello|hey)(?: there)?[!?.]?$/i.test(text)) return true;
  if (/^what(?:'s| is) (?:the )?(?:current (?:git )?branch|current working directory|project version)\?$/i.test(text)) return true;
  const match = /^(?:where is (\S+?)(?: defined| declared| used| located)?|(?:which file|what|who) (?:defines|declares|imports|calls|uses) (\S+)|what does (\S+) do)\?$/i.exec(text);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  return !!target && /^(`?)[\w$][\w$./-]*(?:\(\))?\1$/.test(target);
}

export function testCommand(shell, args) {
  if (shell !== 'pwsh' && shell !== 'bash') return false;
  if (args?.run_in_background || typeof args?.command !== 'string' || args.command.length > 2048) return false;
  let command = args.command.replaceAll('\\', '/');
  if (shell === 'pwsh') command = command.replace(/^[ \t]*&[ \t]+/, '');
  if (/[;&|$<>\r\n\x60(){}]/.test(command)) return false;
  command = command.trim().replace(/^python3?(?:\.exe)?\s+-I\s+c:\/tools\/agent-heavy\.py\s+(?:--bash\s+)?/i, '');
  return /^(?:(?:\S+\/)?node(?:\.exe)?\s+--test|(?:npm(?:\.cmd)?|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w.-]+)?|(?:python3?\s+-m\s+)?pytest|(?:npx\s+)?(?:vitest|jest))(?:\s|$)/i.test(command);
}

// verificationOutcome can also report 'failed' for an arbitrary nonzero
// exit or an error line. Only complete runner totals establish test evidence.
function counted(check) {
  if (!Number.isSafeInteger(check?.passed) || check.passed < 0 || !Number.isSafeInteger(check.failed)) return;
  if (check.status === 'failed' && check.failed > 0) return 'failed';
  if (check.status === 'passed' && check.passed > 0 && check.failed === 0) return 'passed';
}

export function codingOutcome(exec, result) {
  if (!exec?.callId || exec.callId !== exec.rootCallId || exec.parent !== undefined ||
      exec.host !== undefined || exec.arguments?.sandbox_permissions || exec.signal?.aborted !== false || !result) return;
  if (result.isError === true) {
    const info = result.error?.info;
    if (exec.name === 'edit' && info?.name === 'FsError' &&
        (info.code === 'FS_EDIT_NOT_FOUND' || info.code === 'FS_AMBIGUOUS_EDIT')) return 'failed';
    return;
  }
  if (result.isError !== false || result.error || result.meta?.stopped) return;
  if (['edit', 'write', 'apply_patch'].includes(exec.name)) return counted(result.meta?.orbit?.verification);
  if (!['bash', 'pwsh'].includes(exec.name) || !testCommand(exec.name, exec.arguments)) return;
  const { value, content } = result;
  if (value?.kind !== 'foreground' || !Number.isInteger(value.exitCode) || value.timedOut || value.aborted ||
      value.stopped !== undefined || value.signal || value.sandbox?.denied || value.sandbox?.runnerFailed ||
      (value.sandbox?.mode && !['read-only','workspace-write'].includes(value.sandbox.mode)) ||
      value.stdout?.truncated || value.stderr?.truncated) return;
  // Stay within the visible projection. Never recover redacted or spilled output.
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return;
  const text = content[0].text;
  if (typeof text !== 'string' || text.length > 1_048_576 ||
      /\b(?:EACCES|EPERM|operation not permitted|access denied|blocked by (?:policy|sandbox)|heavy job busy)\b/i.test(text)) return;
  return counted(verificationOutcome({ text, exitCode: value.exitCode }));
}

export function chooseAdaptive({ selection, routine, failures = 0, spent, adaptive, escalate }) {
  if (!adaptive || selection?.model !== 'deepseek-flash' || selection.reasoningEffort !== undefined ||
      !['deepseek-official', 'deepseek-account'].includes(selection.provider)) return selection;
  if (failures >= 2 && escalate && !spent)
    return { ...selection, model: 'deepseek-v4-pro', reasoningEffort: 'high' };
  if (failures >= 1) return { ...selection, reasoningEffort: 'high' };
  if (routine) return { ...selection, reasoningEffort: 'low' };
  return selection;
}
