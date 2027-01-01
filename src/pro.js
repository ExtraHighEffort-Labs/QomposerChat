import { defineTool } from '@deepseek-ai/dsh-tools';
import { installIntelligence } from './intelligence/plugin.js';
import { configured } from './features.js';

export const name = 'qomposerchat';
export const inject = ['tools', 'agents', 'workingDirectory', 'fs', 'systemPrompt'];

const loader = 'load_extra_tools';
const extras = new Set([
  'plugin_manager', 'cordis_inspect', 'workflow',
  'schedule_create', 'schedule_list', 'schedule_edit', 'schedule_view',
]);
// document_* and team_task_* already follow Office skill activation and
// Team mode respectively. Do not mask tools when their native gate opens.
const flashExtras = new Set([...extras, 'present', 'get_goal', 'create_goal', 'update_goal']);

// This hint can only save a discovery round trip. It never executes a tool.
const mentioned = /\b(?:plugins?|bundles?|cordis|workflows?|schedul(?:e[ds]?|ing)|remind(?:er|ers)?|cron)\b/i;
const flashMention = /\b(?:goals?|objectives?|long[- ]running|keep working|present|deliverables?|documents?|office|spreadsheets?|slides?|decks?|pdf|docx|xlsx|pptx)\b/i;

function needsGoalTools(ctx, agent) {
  // Keep the native controls reachable even on disarmed/resumed goals.
  try {
    const goals = ctx.get('goals');
    return !goals || goals.get(agent) !== undefined;
  } catch {
    return true;
  }
}

export function apply(ctx) {
  installIntelligence(ctx);
  const enabled = !!configured().DSH_PRO_TOOLS;
  const states = new Map();
  ctx.on('agent/created', ({ agent }) => {
    const route = agent.model.current();
    if (agent.session.header.parentSession || !['deepseek-official', 'deepseek-account'].includes(route?.provider)) return;
    const additive = enabled && route.model === 'deepseek-flash';
    const previous = agent.session.requestHeader()?.tools;
    // A stock session or a legacy session that dropped the loader stays as-is.
    if (previous && !previous.some(t => t.name === loader)) return;
    if (!additive && previous?.some(t => extras.has(t.name))) return;
    const optional = additive ? flashExtras : extras;
    const available = ctx.tools.getAll(agent).map(t => t.name);
    const names = available.filter(n => optional.has(n));
    if (!names.length || available.includes(loader)) return;

    const expanded = additive && (previous?.some(t => optional.has(t.name)) || needsGoalTools(ctx, agent));
    const lift = expanded ? undefined : agent.ctx.tools.restrict({ deny: names });
    const tool = defineTool({
      name: loader,
      description: 'Make these optional tools available on the next step if needed: ' + names.join(', ') +
        '. Existing approvals and tool restrictions still apply.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute() { return 'Check the next tool list. No operations were performed.'; },
    });
    const remove = agent.ctx.tools.register(tool);
    states.set(agent, { tool, lift, remove, names, additive });
  });

  function expand(agent, state) {
    if (!state?.lift) return;
    state.lift();
    state.lift = undefined;
    // Removing or redefining the loader rebases Flash's addition-only history.
    // Leave the original no-op registered, including after a process resume.
    if (!state.additive) {
      states.delete(agent);
      state.remove();
    }
  }
  if (enabled) ctx.on('goal/changed', ({ agent }) => {
    const state = states.get(agent);
    if (state?.additive) expand(agent, state);
  });
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const state = states.get(agent);
    if (!state?.lift || message.source.kind !== 'user') return;
    if (message.content.some(block => block.type === 'text' && (mentioned.test(block.text)
      || (state.additive && flashMention.test(block.text))
      || state.names.some(n => n !== 'present' && block.text.includes(n))))) {
      expand(agent, state);
    }
  });
  ctx.on('tools/result', (exec, result) => {
    const state = states.get(exec.agent);
    if (state && exec.definition === state.tool && !result.isError) {
      expand(exec.agent, state);
    }
  });
  ctx.on('agent/disposed', ({ agent }) => { states.delete(agent); });
  ctx.effect(() => () => {
    for (const state of states.values()) {
      state.lift?.();
      state.remove();
    }
    states.clear();
  });
}
