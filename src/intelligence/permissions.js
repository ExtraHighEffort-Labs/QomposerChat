import { join } from 'node:path';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { apply as jobTools } from '@deepseek-ai/dsh-tool-jobs';

// Only reuse decisions for the pinned, policy-neutral job-output listener.
// An arbitrary waterfall can change its answer without publishing an event.
// Missing Cordis metadata, a custom listener, or dispatch instrumentation
// therefore disables reuse. Synchronous guards are checked even on a hit.
export function readPolicy(ctx, state, root, read, grep, cache) {
  const { agent } = state;
  const carrier = scopeTarget(ctx.tools,agent);
  let sequence = 0, previous, previousPolicy, token;
  function current() {
    return !state.controller.signal.aborted && !ctx.workingDirectory.host(agent.session) &&
      ctx.tools.get('read',agent) === read && ctx.tools.get('grep',agent) === grep;
  }
  function key() {
    const hooks = ctx.events?._hooks;
    const listeners = hooks?.['tools/pre-execute'];
    if (!current() || hooks?.['internal/dispatch']?.length || listeners?.length !== 1 ||
        listeners[0].ctx?.fiber?.runtime?.callback !== jobTools || listeners[0].removed) return;
    const sandbox = ctx.get('sandboxPolicy')?.resolve({session:agent.session});
    if (!sandbox || sandbox.workspaceRoot !== root) return;
    const policy = JSON.stringify([sandbox.mode,sandbox.workspaceRoot,sandbox.additionalWritableRoots]);
    if (previous !== listeners[0].callback || previousPolicy !== policy) {
      previous = listeners[0].callback;
      previousPolicy = policy;
      token = {};
    }
    return token;
  }
  function execution(name,definition,args) {
    const callId = 'pro-index-' + ++sequence;
    return { agent, definition, name, callId, rootCallId:callId,
      token:{}, signal:state.controller.signal, arguments:Object.freeze(args) };
  }
  async function permitted(name,definition,args) {
    if (!current()) return false;
    const exec = execution(name,definition,args);
    const gate = await ctx.waterfall(carrier,'tools/pre-execute',exec,async()=>({kind:'allow'}));
    return gate.kind === 'allow' && ctx.tools.checkGuards(exec) === undefined;
  }
  return {
    allow: async file => await permitted('read',read,{file_path:file}) &&
      await permitted('read',read,{file_path:join(root,file)}),
    allowSearch: pattern => permitted('grep',grep,{pattern}),
    policyKey: cache ? key : undefined,
    guard: file => [file,join(root,file)].every(file_path =>
      ctx.tools.checkGuards(execution('read',read,{file_path})) === undefined),
  };
}
