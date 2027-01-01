import { createHash, randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { readPolicy } from './permissions.js';
import { installEditChecks } from './edit-check.js';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { rgPath } from '@vscode/ripgrep';
import { IndexClient } from './client.js';
import { coldDeadline, firstIntent } from './first.js';
import { callerIntent, evidenceGuidance, renderCallers, searchDeadline, searchRequest } from './search.js';
import { appVersion, buildId } from './version.js';
import { configured } from '../features.js';
import { installRecovery } from '../recovery.js';
import { installChanges } from '../changes.js';
import { installRecall } from '../recall.js';
import { installDelegation } from '../delegation.js';
import { installRemote } from '../remote.js';
import { installStudioHost } from '../group-host.js';
import { installAdaptive } from '../adaptive.js';
import { installPerformance } from '../performance.js';
import { installPerformanceRoute } from '../performance-route.js';
import { installReview } from '../review.js';
import { installReviewFollowup } from '../review-followup.js';

const modes = ['off', 'tools', 'shadow', 'auto', 'hybrid'];
const toolNames = ['explore_codebase', 'understand_symbol'];
const routes = new Set(['deepseek-account', 'deepseek-official']);
const sections = ['implementation','types','callers','dependencies','tests','references'];
const hash = value => createHash('sha256').update(value).digest('hex');
// Protocol identity shared with the serializer. Keep it stable across renames.
const maps = channel('orbit-code.request');
const output = { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] };

function logger(home, session) {
  if (process.env.DSH_PRO_TRACE !== '1') return () => {};
  const dir = join(home,'pro','reports');
  const path = join(dir, hash(String(session.id)).slice(0,16) + '-' + randomUUID() + '.jsonl');
  return (event, data = {}) => {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(path, JSON.stringify({ event, at: Date.now(), ...data }) + '\n', { mode: 0o600 });
    } catch { /* Diagnostics cannot break a turn. */ }
  };
}

function toolsFor(lookup) {
  const max_tokens = { type: 'integer', description: 'Conservative output budget from 128 to 4000. Default 1500.' };
  return [
    defineTool({
      name: toolNames[0],
      description: 'Find relevant local JS/TS symbols by topic or name. Returns paths and lines, not proof of behavior.',
      parameters: { query: { type: 'string', required: true }, max_tokens },
      isConcurrencySafe: () => true, output,
      execute: (a, exec) => lookup({ kind: 'explore', text: a.query, budget: a.max_tokens }, exec),
    }),
    defineTool({
      name: toolNames[1],
      description: 'Inspect a JS/TS definition, its callers, dependencies, types, tests and source in one lookup. Verify dynamic uses separately.',
      parameters: { symbol: { type: 'string', required: true },
        file: { type: 'string', description: 'Optional workspace-relative file to resolve a duplicate name.' },
        include: { type: 'array', items: { type: 'string' }, description: sections.join(', ') + '. Default all.' },
        max_tokens },
      isConcurrencySafe: () => true, output,
      execute: (a, exec) => lookup({ kind: 'symbol', symbol: a.symbol, file: a.file, include: a.include, budget: a.max_tokens }, exec),
    }),
  ];
}

export function installIntelligence(ctx) {
  const mode = modes.includes(process.env.DSH_PRO_MODE) ? process.env.DSH_PRO_MODE : 'off';
  const withExpressions = process.env.DSH_PRO_SEARCH === 'expression' && mode !== 'shadow';
  const search = withExpressions || (process.env.DSH_PRO_SEARCH === 'smart' && mode !== 'shadow');
  const guidance = withExpressions && process.env.DSH_PRO_GUIDANCE === 'evidence';
  const states = new Map();
  // An empty contribution costs nothing in fresh sessions. On resume it
  // explicitly withdraws any previously admitted rule when no longer eligible.
  ctx.systemPrompt.section({
    name: 'orbit-code:caller-evidence',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GREP') + 1,
    interpolate: false,
    text: ({agent}) => guidance && states.has(agent) && !states.get(agent).profiled && routes.has(agent.model.current()?.provider) &&
      ctx.fs instanceof SandboxedFileSystem && !ctx.workingDirectory.host(agent.session) &&
      ctx.tools.get('grep',agent) && ctx.tools.get('read',agent) ? evidenceGuidance : '',
  });
  const features = configured();
  // Also reject interrupted fix inputs on a resume after the opt-in is removed.
  const followup = installReviewFollowup(ctx);
  const edits = !!features.DSH_PRO_EDIT_CHECK;
  if (mode === 'off' && !search && !Object.keys(features).length) return;
  const auto = ['hybrid','auto','shadow'].includes(mode);
  const context = auto && process.env.DSH_PRO_CONTEXT === 'first';
  const onDemand = ['hybrid','tools'].includes(mode);
  const home = resolveDshHome();
  const sessions = new Map();

  // The web host can retain agents across many idle turns. Keep a pair of
  // recent chats warm for quick switches, never lending a client to a peer.
  const idle = new Set();
  function cancelRetirement(state) {
    idle.delete(state);
    clearTimeout(state.idleTimer);
    state.idleTimer = undefined;
  }
  function retire(state) {
    cancelRetirement(state);
    if (!state.client || state.agent.status === 'running') return;
    // Detached warmups can outlive the turn. Their own deadlines still apply.
    if (state.client.busy) {
      state.idleTimer = setTimeout(retire, 100, state).unref();
      return;
    }
    state.client.stop();
    state.client = state.warmed = state.search = undefined;
  }
  function park(state) {
    if (!state.client || state.idleTimer) return;
    idle.add(state);
    state.idleTimer = setTimeout(retire, 60_000, state).unref();
    if (idle.size > 2) retire(idle.values().next().value);
  }
  ctx.on('agent/status', ({agent,status}) => {
    const state = states.get(agent);
    if (!state) return;
    if (status === 'idle') return park(state);
    cancelRetirement(state);
    if (auto && !state.client) {
      try { client(state); } catch { /* Retry at the first lookup. */ }
    }
  });

  function client(state) {
    const { agent } = state;
    if (state.profiled) return;
    if (state.controller.signal.aborted || !routes.has(agent.model.current()?.provider) || !(ctx.fs instanceof SandboxedFileSystem) ||
      ctx.workingDirectory.host(agent.session) || !ctx.tools.get('grep',agent)) return;
    const definition = ctx.tools.get('read',agent);
    if (!definition) return;
    const root = realpathSync.native(ctx.workingDirectory.get(agent.session));
    const grep = ctx.tools.get('grep',agent);
    const sameScope = state.indexRoot === root && state.read === definition && state.grep === grep;
    if (sameScope && state.client?.root === root && !state.client.closed) return state.client;
    state.client?.stop();
    state.client = state.warmed = state.search = undefined;
    const index = new IndexClient({ root, home, binary: rgPath, aliases:!!features.DSH_PRO_TS_PATHS,
      ...readPolicy(ctx,state,root,definition,grep,!!features.DSH_PRO_POLICY_CACHE) });
    // The client resolves the path again. Never send work if that resolution
    // differs from the root captured by the permission callbacks.
    if (index.root !== root) {
      index.stop('boundary');
      return;
    }
    // Duplicate suppression belongs to the turn history, not the worker.
    if (!sameScope) state.last = undefined;
    state.indexRoot = root;
    state.read = definition;
    state.grep = grep;
    state.client = index;
    return index;
  }

  const review = (features.DSH_PRO_VERIFY || features.DSH_PRO_CHECKPOINTS) && installChanges(ctx,states,features,home);
  if (edits || review) installEditChecks(ctx,states,edits ? client : undefined,review);
  if (features.DSH_PRO_FOLD || features.DSH_PRO_RECOVERY || features.DSH_PRO_LOOPS) installRecovery(ctx,states,features);

  async function query(state, q, signal, turn) {
    let result;
    try {
      const index = client(state);
      const timeout = q.kind === 'search' ? searchDeadline : q.kind === 'auto' ? 150 : 15000;
      result = index ? await index.ask(q, {signal,timeout,coldTimeout:q.first ? coldDeadline : timeout}) : {error:'restricted'};
      if (index && (signal.aborted || index !== client(state))) result = { error: 'cancelled' };
    } catch { result = { error: 'unavailable' }; }
    const { error, ms, locations, stats } = result;
    state.log('lookup', { kind: q.kind, turn, error, ms, locations, stats, bytes: Buffer.byteLength(result.text ?? '') });
    return result;
  }

  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.parentSession || !routes.has(agent.model.current()?.provider)) return;
    // Profiles receive only their advertised tools. Automatic navigation
    // and indexing must never search the workspace on their behalf.
    const profiled=ctx.get('orbitAgents')?.isProfile?.(agent)===true;
    const write=logger(home, agent.session);
    const log=profiled ? (event,data)=>{
      if (['loaded','input','usage','profile','delegation'].includes(event)) write(event,data);
    } : write;
    const state = { agent, log, profiled, controller: new AbortController(), handles: [] };
    states.set(agent,state);
    sessions.set(String(agent.session.id),state);
    if (!profiled && onDemand && ctx.fs instanceof SandboxedFileSystem && ctx.tools.get('read',agent) &&
        ctx.tools.get('grep',agent) && !ctx.workingDirectory.host(agent.session)) {
      const lookup = async (q, exec) => {
        const input = q.text ?? q.symbol;
        if (!input?.trim() || input.length > 512 || q.file?.length > 512 ||
            (q.include && (!q.include.length || q.include.some(k => !sections.includes(k)))) ||
            (q.budget !== undefined && (!Number.isInteger(q.budget) || q.budget < 128 || q.budget > 4000))) {
          throw new Error('Invalid lookup. Check the name, include list and max_tokens.');
        }
        if (exec.agent !== agent || exec.host !== undefined) throw new Error('Only available in the local parent workspace.');
        const result = await query(state, q, exec.signal, state.turn);
        if (result.error) throw new Error('Index unavailable. Use grep and read.');
        return result.text;
      };
      for (const tool of toolsFor(lookup)) {
        if (!ctx.tools.get(tool.name,agent)) state.handles.push(agent.ctx.tools.register(tool));
      }
    }
    log('loaded', { mode, buildId, appVersion, features, tools: state.handles.length, auto, search, withExpressions, guidance, context });
    if (auto) {
      try { client(state); } catch { /* Retry after the working directory has been bound. */ }
      // A promoted session may never start a turn or emit a status change.
      if (agent.status === 'idle') park(state);
    }
  });

  if (features.DSH_PRO_MEMORY || features.DSH_PRO_CONTINUITY) installRecall(ctx,states,features,home);
  if (features.DSH_PRO_AGENTS) installDelegation(ctx,states,home);
  installStudioHost(ctx,home,features.DSH_PRO_AGENTS);
  if (features.DSH_PRO_REMOTE) installRemote(ctx,home);
  if (features.DSH_PRO_ADAPTIVE && ctx.fs instanceof SandboxedFileSystem) installAdaptive(ctx,states,features);
  if (features.DSH_PRO_PERFORMANCE) installPerformanceRoute(ctx,installPerformance(ctx,states),features);
  if (features.DSH_PRO_REVIEW || features.DSH_PRO_TEST_SETUP)
    installReview(ctx,states,features,home,followup);

  ctx.on('agent/pre-step', async ({ agent, signal, turn, step, modelSelection }, next) => {
    const decision = await next();
    const state = states.get(agent);
    if (!state || signal.aborted || decision.kind !== 'enter') return decision;
    state.firstText = undefined;
    if (state.turn !== turn) { state.search = undefined; state.loop = undefined; }
    state.turn = turn;
    const human = decision.messages.filter(m => m.source.kind === 'user');
    if (!human.length) return decision;
    state.candidates = undefined;
    const text = human.flatMap(m => m.content.filter(b => b.type === 'text').map(b => b.text)).join(' ').slice(0, 2000);
    state.log('input', { turn, step });
    if (state.profiled) return decision;
    const casual = text.trim().length < 4 || /^(?:thanks?(?: you)?|thank you|ok(?:ay)?|yes|go ahead|continue|hi|hey|hello|good (?:morning|afternoon|evening))(?: there)?[.!?,\s]*$/i.test(text.trim());
    if (edits && step===1 && !casual && !auto) {
      try {
        const policy = ctx.get('sandboxPolicy')?.resolve({session:agent.session});
        if (policy && policy.mode !== 'read-only') {
          const index = client(state);
          if (index && state.warmed !== index) {
            state.warmed = index;
            void index.ask({kind:'warm'},{signal:state.controller.signal,timeout:1500});
          }
        }
      } catch { /* The mutation check can still try a cold lookup. */ }
    }
    if (search) {
      state.search = undefined;
      const names = callerIntent(text);
      if (names) {
        try {
          const index = client(state);
          if (index) {
            state.search = { names, index, seen:new Set(), sent:new Map(), files:new Set() };
            if (!auto) void index.ask({kind:'stats', prepare:names}, {signal:state.controller.signal});
          }
        } catch { /* Regular grep still works without the index. */ }
      }
    }
    if (!auto) return decision;
    const eligible = context && step === 1 && human.length === 1 && human[0].content.length === 1 &&
      human[0].content[0].type === 'text' && routes.has(modelSelection?.provider) &&
      ['deepseek-flash','deepseek-v4-pro'].includes(modelSelection.model);
    const first = eligible ? firstIntent(human[0].content[0].text) : undefined;
    if (context && !first) state.log('first',{turn,step,action:'skip',reason:eligible?'intent':'scope'});
    if (casual) {
      state.log('selection', { turn, action: 'skip', reason: 'casual' });
      return decision;
    }
    const result = await query(state, { kind:'auto', text, prepare:state.search?.names, first }, signal, turn);
    const rich = result.first?.text ? result.first : undefined;
    const snapshot = rich ?? result;
    if (snapshot.locations?.length) state.candidates = new Set(snapshot.locations.map(row => row.file));
    const reason = result.error || (signal.aborted ? 'cancelled' : !snapshot.text ? 'weak' :
      state.last === snapshot.text ? 'duplicate' : undefined);
    if (first) state.log('first',{turn,step,kind:first.kind,ms:result.ms,
      action:reason || !rich ? 'skip' : mode==='shadow' ? 'shadow' : 'append',
      reason:result.first?.reason ?? reason, bytes:rich ? Buffer.byteLength(rich.text) : 0,sites:rich?.sites});
    if (reason || signal.aborted || mode === 'shadow') {
      state.log('selection', { turn, action: reason ? 'skip' : 'shadow', reason });
      return decision;
    }
    state.last = snapshot.text;
    state.firstText = rich?.text;
    state.log('selection', { turn, action: 'append' });
    const evidence = createUserMessage({ content: [{ type: 'text', text: snapshot.text }],
      source: { kind: 'orbit-code-map', form: 'snapshot', sections: [{ name: 'workspace-index', text: snapshot.text }] } });
    return { ...decision, messages: [...decision.messages, evidence] };
  });

  if (search) ctx.on('tools/post-execute', async (exec,result,next) => {
    const decision = await next();
    const state = states.get(exec.agent);
    if (!state || exec.name !== 'grep') return decision;
    const active = state.search;
    const started = performance.now();
    const record = (action,reason,extra) => state.log('search',{
      turn:state.turn,action,reason,ms:performance.now()-started,...extra,
    });
    const skip = reason => { record('skip',reason); return decision; };
    try {
      const request = searchRequest(active?.names,exec,result,decision);
      if (request.skip) return skip(request.skip);
      if (exec.definition !== ctx.tools.get('grep',exec.agent) || active.index !== client(state)) return skip('scope');
      const q = {...request.query,withExpressions};
      const lookup = await query(state,q,exec.signal,state.turn);
      if (lookup.error || lookup.reason) return skip(lookup.error ?? lookup.reason);
      if (exec.signal.aborted || state.search !== active || active.index !== client(state)) return skip('cancelled');
      const key = site => q.symbol+':'+site.file+':'+site.line;
      const unseen = lookup.locations.filter(s=>!active.seen.has(key(s)));
      if (!unseen.length) return skip('duplicate');
      const addition = renderCallers(q.symbol,unseen,lookup.expressions);
      if (!addition) return skip('size');
      if (performance.now()-started > searchDeadline) return skip('timeout');
      for (const site of addition.rows) active.seen.add(key(site));
      if (process.env.DSH_PRO_TRACE === '1') active.sent.set(exec.callId,addition);
      record('append',undefined,{sites:addition.rows.length,expressions:addition.expressionCount,
        bytes:Buffer.byteLength(addition.text)});
      return {...decision,content:[{...result.content[0],text:result.content[0].text+addition.text}]};
    } catch { return skip('unavailable'); }
  });

  const receive = ({ sessionId, messages, tools }) => {
    const state = sessions.get(String(sessionId));
    if (!state) return;
    const tail = messages.at(-1)?.content ?? [];
    let searchResults = 0, searchExpressions = 0;
    if (state.search) for (const b of tail) {
      if (b.type !== 'tool_result' || b.is_error) continue;
      const addition = state.search.sent.get(b.tool_use_id);
      if (addition && Array.isArray(b.content) && b.content.some(c=>c.text?.endsWith(addition.text))) {
        searchResults++;
        searchExpressions += addition.expressionCount;
        for (const site of addition.rows) state.search.files.add(site.file);
      }
    }
    state.log('request', { turn: state.turn, tools: tools?.filter(t => toolNames.includes(t.name)).map(t => t.name) ?? [],
      diagnostics: tail.filter(b=>b.type==='tool_result' && !b.is_error && state.diagnostics?.has(b.tool_use_id) &&
        b.content?.some(c=>c.text?.includes(state.diagnostics.get(b.tool_use_id)))).length,
      declared: tools?.length ?? 0, deferred: tools?.filter(t=>t.deferLoading).length ?? 0,
      additions: messages.reduce((n,m)=>n+m.content.filter(b=>b.type==='tool_addition').length,0),
      removals: messages.reduce((n,m)=>n+m.content.filter(b=>b.type==='tool_removal').length,0),
      searchResults, searchExpressions,
      firstContext: Boolean(state.firstText && tail.some(b => b.type === 'text' && b.text === state.firstText)),
      map: Boolean(state.last && tail.some(b => b.type === 'text' && b.text === state.last)) });
  };
  if (process.env.DSH_PRO_TRACE === '1') maps.subscribe(receive);
  ctx.on('session/event', (session, event) => {
    const state = sessions.get(String(session.id));
    if (!state) return;
    const { data } = event;
    if (event.type === 'assistant/message' && data.usage) {
      const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = data.usage;
      state.log('usage', { turn: data.turn, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens });
    }
  });
  ctx.on('tools/result', (exec, result) => {
    const state = states.get(exec.agent);
    if (!state) return;
    const path = exec.name === 'read' ? exec.arguments?.file_path : exec.name === 'grep' ? exec.arguments?.path : undefined;
    const root = state.client?.root;
    let candidate, afterSearch;
    if (!result.isError && root && typeof path === 'string' && !exec.host) {
      const file = relative(root, resolve(root, path)).replaceAll('\\','/');
      if (state.candidates?.has(file)) candidate = file;
      if (exec.name === 'read' && state.search?.files.size) afterSearch = state.search.files.has(file) ? 'caller' : 'other';
    }
    state.log('tool', { turn: state.turn, name: exec.name, error: !!result.isError, candidate, afterSearch });
  });
  function close(agent) {
    const state = states.get(agent);
    if (!state) return;
    states.delete(agent);
    sessions.delete(String(agent.session.id));
    cancelRetirement(state);
    state.controller.abort();
    state.client?.stop();
    for (const dispose of state.handles) dispose();
  }
  ctx.on('agent/disposed', ({agent}) => close(agent));
  ctx.effect(() => () => {
    maps.unsubscribe(receive);
    for (const agent of states.keys()) close(agent);
  });
}
