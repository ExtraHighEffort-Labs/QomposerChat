import { chooseAdaptive, codingOutcome, routinePrompt } from './adaptive-policy.js';
import { maxProBytes, observeRoute, proSignal } from './adaptive-transport.js';

function same(a, b) {
  return !!a && !!b && a.provider === b.provider && a.model === b.model &&
    a.reasoningEffort === b.reasoningEffort;
}

function local(ctx, agent, root) {
  const {session} = agent;
  const {header} = session;
  if (header.parentSession || header.origin || header.isSeeded || session.inheritedEventCount ||
      session.id.startsWith('session-orbit-') || ctx.workingDirectory.host(session)) return false;
  const policy = ctx.get('sandboxPolicy')?.resolve({session});
  return ['read-only','workspace-write'].includes(policy?.mode) &&
    policy.workspaceRoot === root && root && root === ctx.workingDirectory.get(session);
}

function startTurn(turn, selection, messages) {
  if (messages.length !== 1 || messages[0].source?.kind !== 'user' || messages[0].source.form ||
      selection.model !== 'deepseek-flash' || !['deepseek-official','deepseek-account'].includes(selection.provider))
    return;
  const [message] = messages;
  const [block] = message.content;
  // ACP explicitly selects High on initialization. Only a direct, one-turn
  // user instruction can release that pin. Never inspect historical prompts.
  const instruction = message.content.length === 1 && block.type === 'text' &&
    /^\[adaptive\][ \t]+(?=\S)/.exec(block.text);
  if (selection.reasoningEffort !== undefined && !(selection.reasoningEffort === 'high' && instruction)) return;
  const routine = routinePrompt(instruction
    ? [{...message,content:[{...block,text:block.text.slice(instruction[0].length)}]}] : messages);
  return {turn, original:selection, routine, failures:0, spent:false, seen:new Set()};
}

// Stay on Flash for large histories or attachments. Allow room for tool
// definitions and extensions, then enforce the real byte limit at dispatch.
function smallTextHistory(session) {
  let remaining = maxProBytes / 2;
  for (const message of session.deriveMessages()) {
    for (const block of message.content) {
      if (block.type === 'image' || block.type === 'file') return false;
      remaining -= 64 + Buffer.byteLength(block.text ?? block.arguments ?? '');
      if (remaining < 0) return false;
    }
  }
  return true;
}

export function installAdaptive(ctx, states, features) {
  if (!features.DSH_PRO_ADAPTIVE) return;
  const turns = new WeakMap();
  ctx.on('tools/result', (exec, result) => {
    const current = turns.get(exec.agent);
    const state = states.get(exec.agent);
    if (!current || current.turn !== state?.turn || state.verifying?.id === exec.callId ||
        current.seen.has(exec.callId) || current.seen.size >= 512) return;
    const outcome = codingOutcome(exec, result);
    if (!outcome || !exec.definition || !exec.toolStep?.declares(exec.definition) ||
        ctx.tools.get(exec.name,exec.agent) !== exec.definition) return;
    current.seen.add(exec.callId);
    // A parallel batch is one round. Failures win over a simultaneous pass.
    if (outcome === 'failed' || !current.round) current.round = outcome;
  });
  ctx.on('agent/disposed', ({agent}) => turns.delete(agent));
  ctx.on('agent/status', ({agent,status}) => { if (status === 'idle') turns.delete(agent); });

  ctx.provide('orbitAdaptive', {
    select(agent, base, claimed, {turn,step}, signal) {
      const state = states.get(agent);
      if (!state || signal.aborted || state.controller.signal.aborted) return;
      try {
        let current = turns.get(agent);
        if (step === 1) {
          turns.delete(agent);
          current = startTurn(turn,base,claimed);
          if (current) {
            current.root = ctx.workingDirectory.get(agent.session);
            current.route = observeRoute(signal,agent.session.id,base.provider);
            turns.set(agent,current);
          }
        }
        if (!current || current.turn !== turn) return;
        if (!same(current.original,base) || !local(ctx,agent,current.root) ||
            (step > 1 && claimed.some(message => message.source.kind === 'user'))) {
          turns.delete(agent);
          return;
        }
        if (current.round === 'failed') current.failures++;
        if (current.round === 'passed') current.failures = 0;
        current.round = undefined;
        // Native tool-call ids are unique within one assistant step only.
        current.seen.clear();
        const {failures,spent} = current;
        const allowed = !!features.DSH_PRO_ESCALATE && current.route.pro && failures >= 2 && !spent &&
          !claimed.length && smallTextHistory(agent.session);
        const pin = {provider:base.provider,model:base.model};
        const selection = chooseAdaptive({selection:pin, routine:step === 1 && current.routine,
          adaptive:true, failures, spent, escalate:allowed});
        if (selection === pin || same(selection,base)) return;
        const escalated = selection.model !== base.model;
        if (escalated) current.spent = true;
        const valid = () => turns.get(agent) === current && !state.controller.signal.aborted &&
          !signal.aborted && same(agent.model.current(),base) && local(ctx,agent,current.root);
        return {
          original:base, selection:Object.freeze(selection), escalated,
          signal:escalated ? proSignal(signal,agent.session.id,base.provider,valid) : signal,
          configure(controls, info) {
            // Use the adapter's already-bound capabilities. A disabled or
            // Max default remains pinned unless the user chose another effort.
            if (!escalated && base.reasoningEffort === undefined &&
                (['off','max'].includes(info.reasoning?.defaultEffort) ||
                 !info.reasoning?.efforts.some(e => e.id === selection.reasoningEffort))) {
              const {reasoningEffort,...rest} = controls;
              return rest;
            }
            return controls;
          },
          preserve(config) {
            if (!valid()) throw Error('QomposerChat selection changed during preparation');
            if (!escalated && config.reasoningEffort !== selection.reasoningEffort) return;
            // request/header records the real model. Put the original choice
            // in the native pending slot *before* that header. It survives
            // interruption and is retired only by a matching future header.
            agent.session.append('model/selection',base);
            state.log('adaptive',{turn,step,effort:selection.reasoningEffort,escalated,failures});
          },
        };
      } catch {
        turns.delete(agent);
        return;
      }
    },
  });
}
