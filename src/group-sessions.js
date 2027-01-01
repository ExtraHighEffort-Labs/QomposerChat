import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

const newAgentPreset = 'standard';
// Creator is the native Cordis coding preset. Keep each desk's own tools
// and permissions, and use the same allowlist before and after it wakes.
const groupPresets = new Set([newAgentPreset, 'cordis']);
const managed = id => id.startsWith('session-orbit-');
const cachedKeys = ['sessionListMetadata','agentPreset','workingDirectory','workingDirectoryHost','title'];
const fail = (code,extra) => { throw Object.assign(Error(code),{code},extra); };

// A usable project has one existing local directory, stored in its canonical
// spelling. Extra directories would widen what a new agent may write.
export function project(ctx,workspaceId) {
  const registry = ctx.workspaceRegistry;
  const workspace = registry.get(workspaceId);
  if (!workspace) return;
  try {
    const resources = registry.environments.get(workspace.defaultEnvironmentId)?.resources;
    if (resources?.length !== 1 || resources[0].kind !== 'dir') return;
    const root = registry.environments.mainDirectory(workspace.defaultEnvironmentId);
    if (!isAbsolute(root) || resolve(root) !== root || dirname(root) === root ||
        realpathSync.native(root) !== root || !lstatSync(root).isDirectory()) return;
    return {workspace,root};
  } catch { return; }
}

// Forks and rewinds are ordinary conversations. Origin and depth, not
// parentSession, identify side chats and delegated children.
const primary = (header,root) => !managed(header.id) && header.cwd === root &&
  (header.origin === undefined || header.origin === 'rewind') && !header.delegationDepth;

// Live state comes from incremental projections. Cold state comes from the
// in-memory projection cache, so polling never opens a log or resumes an agent.
function describe(ctx,header,root) {
  const session = ctx.sessions.get(header.id);
  if (session) {
    if (!groupPresets.has(ctx.agentPresets.presetForSession(session)) || ctx.workingDirectory.host(session) ||
        ctx.workingDirectory.get(session) !== root) return;
    const turn = ctx.agents.turnBoundaryOf(session);
    const blank = turn.openTurnStartSeq === null && turn.lastTurn === 0;
    // A named desk can predate the group store, even before its first turn.
    // Only the presence of a title matters. Never share the title itself.
    return {sessionId:header.id,status:ctx.agents.get(header.id)?.status === 'running' ? 'running' : 'idle',
      blank,...(blank && ctx.sessionTitle.get(session)?.title && {named:true})};
  }
  const values = ctx.sessionProjections.getProjectionsFromCache(header,cachedKeys)?.values ?? {};
  if (!groupPresets.has(values.agentPreset ?? header.agentPreset) || values.workingDirectoryHost ||
      (values.workingDirectory ?? root) !== root) return;
  // The native list also treats a missing cache row as a non-blank session.
  const blank = values.sessionListMetadata?.blank ?? false;
  return {sessionId:header.id,status:'idle',blank,...(blank && values.title && {named:true})};
}

function members(ctx,{workspace,root}) {
  const archived = new Set(ctx.workspaceRegistry.archivedSessionIds);
  return workspace.getSessionHeaders().flatMap(header=>{
    if (archived.has(header.id) || !primary(header,root)) return [];
    try { return describe(ctx,header,root) ?? []; } catch { return []; }
  });
}

export function projectSessions(ctx,workspaceId) {
  const found = project(ctx,workspaceId);
  return found ? members(ctx,found) : [];
}

const modes = ['read-only','workspace-write','danger-full-access'];
// Capture the authority at dispatch as well as checking it again on delivery.
// Plan mode is advisory upstream, so its handoffs also get a tool guard.
export function groupAuthority(ctx,id,discussion=false) {
  const agent=ctx.agents.get(id), approval=ctx.get('approval');
  if (!agent || !approval) return null;
  const {session}=agent, policy=ctx.sandboxPolicy.resolve({session});
  // Standard and Creator isolate planMode inside their preset group. The
  // session projection includes /plan commands waiting for the next step.
  const snapshot=ctx.sessionProjections.getProjections(session,['plan']), plan=snapshot.values.plan;
  if ('error' in snapshot || typeof plan?.active!=='boolean' || typeof plan.pending!=='boolean') return null;
  const rule=approval.overrideOf(session) ?? approval.config?.policy;
  const level=modes.indexOf(policy?.mode);
  if (level<0 || !policy.workspaceRoot || !['ask','never'].includes(rule)) return null;
  return {level,root:policy.workspaceRoot,extra:[...(policy.additionalWritableRoots??[])],
    ask:rule==='ask',planning:!!(discussion || plan?.active || plan?.pending)};
}

export function allowsPeer(source,target) {
  if (!source || !target || source.root!==target.root || (source.ask && !target.ask)) return false;
  if (target.level>source.level || (source.planning && target.level && !target.planning)) return false;
  return target.level!==1 || source.level===2 || target.extra.every(path=>source.extra.includes(path));
}

// A new native session already has the owner's default. Only tighten that
// session, never the caller or the default. A planner creates read-only desks.
export function limitGroupSession(ctx,caller,id,initial) {
  const current=groupAuthority(ctx,caller), owner=groupAuthority(ctx,id);
  if (!initial || !current || !owner) fail('forbidden');
  const ceilings=[initial,current,owner];
  const allowed=target=>ceilings.every(limit=>allowsPeer(limit,target));
  if (!allowed(owner)) {
    const level=Math.min(...ceilings.map(p=>p.planning ? 0 : p.level));
    const session=ctx.agents.get(id).session;
    const preset=level>=1 && allowed({...owner,level:1,ask:true}) ? 'workspace-write' : 'read-only';
    const spec=ctx.permissionPresets.resolve(preset);
    if (spec.sandbox!==preset || spec.approval!=='ask') fail('forbidden');
    ctx.permissionPresets.set(session,preset);
    if (!allowed(groupAuthority(ctx,id))) fail('forbidden');
  }
}

// llm.listModels and llm.resolveModelInfo may request /models. The adapter's
// options() is the synchronous snapshot of that same catalog, without I/O.
async function providerModels(ctx,provider) {
  const adapter = ctx.get('llm')?.adapters.get(provider)?.adapter;
  const read = adapter?.dependencies?.options;
  if (typeof read !== 'function') return [];
  const connection = read();
  const configured = provider === 'deepseek-account'
    ? (await ctx.get('deepseekAccount')?.getState())?.status === 'credential-stored'
    : connection.apiKeyEnv && (await ctx.get('credentials')?.describe(connection.apiKeyEnv))?.configured;
  if (!configured) return [];
  // Let the native method describe efforts, but pin it to the local snapshot.
  const local = Object.create(adapter,{connection:{value:()=>Promise.resolve(connection)}});
  return Promise.all((connection.catalog?.offered ?? connection.offered ?? []).map(async({id})=>{
    const info = await local.resolveModel(provider,id);
    return {provider,model:id,label:info.name,efforts:(info.reasoning?.efforts ?? []).map(e=>String(e.id))};
  }));
}

export async function groupModels(ctx) {
  const groups = await Promise.all(['deepseek-account','deepseek-official'].map(async provider=>{
    try { return await providerModels(ctx,provider); } catch { return []; }
  }));
  const offered=groups.flat();
  // Only use the pinned Pi adapter's in-memory catalog. Its listModels()
  // resolves credentials and arbitrary adapters may issue network requests.
  for (const [provider,{adapter}] of ctx.get('llm')?.adapters ?? []) {
    if (!adapter?.config?.profiles || typeof adapter.modelInfo!=='function' ||
        typeof adapter.current!=='function' || provider.length>128) continue;
    try {
      const snapshot=adapter.current();
      if (!snapshot.profiles.has(provider)) continue;
      for (const {id} of snapshot.models.getModels(provider)) {
        if (offered.length>=512) break;
        if (!id || id.length>128) continue;
        const info=adapter.modelInfo(snapshot,provider,id);
        offered.push({provider,model:id,label:info.name||id,efforts:(info.reasoning?.efforts??[]).map(e=>String(e.id))});
      }
    } catch { /* Omit unavailable local routes. The native picker stays available. */ }
  }
  return offered;
}

function choice(settings) {
  const provider = settings?.provider || null, model = settings?.model || null, effort = settings?.effort || null;
  if (!provider !== !model || [provider,model,effort].some(v=>v !== null && typeof v !== 'string')) fail('invalid_request');
  return {provider,model,effort};
}

const label = settings => {
  const value = settings?.name || settings?.handle;
  return typeof value === 'string' ? value.trim() : '';
};

async function selection(ctx,route,effort,inherited,catalog) {
  const entry = (catalog ?? await groupModels(ctx)).find(m=>m.provider === route?.provider && m.model === route.model);
  if (!entry || (effort && !entry.efforts.includes(effort))) fail('model_unavailable');
  const reasoningEffort = effort ?? (entry.efforts.includes(inherited) ? inherited : undefined);
  return {provider:entry.provider,model:entry.model,...reasoningEffort === undefined ? {} : {reasoningEffort}};
}

function idle(ctx,agent) {
  return agent.status === 'idle' && agent.phase.kind === 'idle' && !agent.lifetimeSignal.aborted &&
    !agent.inbox.hasPending && !agent.inbox.nextTurn.length && !agent.inbox.nextStep.length &&
    ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq === null;
}

const member = (ctx,workspaceId,id) => projectSessions(ctx,workspaceId).find(s=>s.sessionId === id);

async function resolveAgent(ctx,id) {
  const found = await ctx.sessionController.resolveAgent(id);
  if (found.error) throw found.error;
  return found.agent;
}

export async function createGroupSession(ctx,workspaceId,settings,guard) {
  const wanted = choice(settings), title = label(settings);
  if (!title) fail('invalid_request');
  const chosen = wanted.model || wanted.effort
    ? await selection(ctx,wanted.model ? wanted : ctx.agentDefaultModel.currentSelection(),wanted.effort,undefined,guard?.models)
    : undefined;
  // Check last: native creation would recreate a project directory that has gone.
  const found = project(ctx,workspaceId);
  if (!found || found.workspace.sessionIds.some(managed) || ctx.get('orbitRemote')?.draining()) fail('source_unavailable');
  // The native command pins the user's default permission preset and attaches the workspace.
  if (guard && !guard.admitted()) fail('forbidden');
  const {sessionId} = await ctx.sessionController.create({workspaceId,agentPreset:newAgentPreset});
  try {
    const agent = await resolveAgent(ctx,sessionId);
    if (!member(ctx,workspaceId,sessionId)?.blank || !idle(ctx,agent)) fail('source_unavailable');
    if (guard) {
      if (!guard.admitted()) fail('forbidden');
      limitGroupSession(ctx,guard.caller,sessionId,guard.initial);
    }
    // sessionController.selectModel would also replace the user's global default.
    if (chosen) agent.model.select(chosen);
    ctx.sessionTitle.rename(agent.session,title);
    await ctx.sessions.flush(agent.session);
    return sessionId;
  } catch (error) {
    // Archiving is reversible and keeps a half-configured agent out of the project.
    await ctx.workspaceRegistry.archiveSession(sessionId).catch(()=>{});
    fail('create_failed',{sessionId,cause:error});
  }
}

export async function updateGroupSession(ctx,workspaceId,sessionId,settings,previous) {
  const wanted = choice(settings), before = choice(previous), title = label(settings);
  const route = wanted.model !== before.model || wanted.provider !== before.provider;
  const effort = wanted.effort !== before.effort;
  const named = !!title && title !== label(previous);
  const current = member(ctx,workspaceId,sessionId);
  if (!current) fail('source_unavailable');
  // Only an unused chat may be renamed, so an existing conversation keeps its title.
  const rename = named && current.blank;
  if (!route && !effort && !rename) return {model:false,name:false};
  if (current.status !== 'idle') fail('busy');
  const agent = await resolveAgent(ctx,sessionId);
  const active = agent.model.current();
  const chosen = route && !wanted.model
    ? ctx.agentDefaultModel.currentSelection()
    : route || effort
    ? await selection(ctx,route ? wanted : active,wanted.effort,effort ? undefined : active?.reasoningEffort)
    : undefined;
  // Nothing below awaits before the writes, so these checks cannot go stale.
  const now = member(ctx,workspaceId,sessionId);
  if (!now || ctx.agents.get(sessionId) !== agent) fail('source_unavailable');
  if (!idle(ctx,agent)) fail('busy');
  if (chosen) agent.model.select(chosen);
  const existing = ctx.sessionTitle.get(agent.session)?.title;
  const renamed = rename && now.blank && (!existing || existing === label(previous));
  if (renamed) ctx.sessionTitle.rename(agent.session,title);
  await ctx.sessions.flush(agent.session);
  return {model:!!chosen,name:renamed};
}
