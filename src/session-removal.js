import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const path = '/orbit/session-removal';
const limit = 1024;
const codes = new Set(['busy','forbidden','invalid','unavailable','stale']);
const fail = code => { throw Object.assign(Error(code),{code}); };
const check = valid => { if (!valid) fail('invalid'); };
const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,199}$/i.test(id);

async function body(req) {
  const {'content-type':type,'content-length':length} = req.headers;
  check(typeof type === 'string' && /^application\/json(?:;\s*charset=utf-8)?$/i.test(type) &&
    req.headers['content-encoding'] === undefined &&
    (length === undefined || (/^\d+$/.test(length) && Number(length) <= limit)));
  const chunks = [];
  let size = 0;
  // Keep the socket available for the error response on a streamed overrun.
  for await (const chunk of req.iterator?.({destroyOnReturn:false}) ?? req) {
    size += chunk.length;
    check(size <= limit);
    chunks.push(chunk);
  }
  const raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
  const input = JSON.parse(raw);
  // JSON.parse merges duplicate names, so also count the keys on the wire.
  check(input && !Array.isArray(input) && Object.keys(input).length === 4 &&
    raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length === 5 && input.action === 'delete' &&
    validId(input.workspaceId) && validId(input.sessionId) && input.confirm === input.sessionId);
  return {workspaceId:input.workspaceId,sessionId:input.sessionId};
}

export function sessionRemovalRoute(remove) {
  return {kind:'exact',path,auth:'required',async handler(req,res,peer) {
    const admitted = () => peer?.principal?.kind === 'owner' && peer.signal?.aborted === false &&
      !req.aborted && !req.socket?.destroyed && !res.destroyed && !res.writableEnded;
    function send(status,value) {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(value));
    }
    const {host,origin,'sec-fetch-site':site} = req.headers;
    if (!admitted() || req.method !== 'POST' || req.url !== path || typeof host !== 'string' || !host ||
        !['https://'+host,'http://'+host].includes(origin) ||
        (site !== undefined && site !== 'same-origin') || req.headers['x-orbit-session'] !== '1' ||
        ['host','origin','content-type','content-length','sec-fetch-site','x-orbit-session']
          .some(key=>req.headersDistinct?.[key]?.length > 1)) return send(403,{error:'forbidden'});
    let request;
    try { request = await body(req); }
    catch { return admitted() ? send(400,{error:'invalid'}) : send(403,{error:'forbidden'}); }
    try {
      await remove(request,()=>{ if (!admitted()) fail('forbidden'); });
      send(200,{ok:true,sessionId:request.sessionId});
    } catch (error) {
      const code = codes.has(error?.code) ? error.code : 'unavailable';
      send(code === 'forbidden' ? 403 : 409,{error:code});
    }
  }};
}

// The native store renames and then recursively removes this one directory.
// Refuse a linked path or any linked entry before the store sees the request.
async function checkStorage(home,location,projectRoot) {
  if (location?.kind !== 'jsonl') fail('unavailable');
  const dir = dirname(location.path), project = dirname(dir);
  const root = await realpath(join(home,'sessions'));
  if (root!==join(await realpath(home),'sessions') || !(await lstat(join(home,'sessions'))).isDirectory() ||
      await realpath(dirname(project)) !== root) fail('unavailable');
  if (projectRoot && isAbsolute(projectRoot)) {
    const workspace=await realpath(projectRoot).catch(()=>projectRoot);
    const within=(a,b)=>{
      const path=relative(a,b);
      return !isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep);
    };
    if (within(workspace,dir) || within(dir,workspace)) fail('unavailable');
  }
  for (const part of [project,dir]) if (!(await lstat(part)).isDirectory()) fail('unavailable');
  if (await realpath(dir) !== join(root,basename(project),basename(dir))) fail('unavailable');
  const entries = await readdir(dir,{withFileTypes:true,recursive:true});
  if (!entries.every(entry=>entry.isFile() || entry.isDirectory())) fail('unavailable');
}

// Match the set that the native registry deletes. Ordinary forks and rewind
// children keep their own copied history and are not part of it.
function descendants(id,headers) {
  const ids = [id];
  for (const parent of ids) for (const header of headers.values()) {
    if (header.parentSession === parent && ['subagent','side'].includes(header.origin) &&
        !ids.includes(header.id)) ids.push(header.id);
  }
  return ids;
}

// The web controller discards the Agent's handle. Its lifecycle effect is
// the same complete teardown: stop the loop, drain and close the writer,
// then leave both registries. Refuse if the pinned host stops exposing it.
function lifecycle(ctx,id) {
  const label = 'agentLoop.lifecycle('+id+')';
  let root = ctx.fiber;
  while (root.parent.fiber !== root) root = root.parent.fiber;
  const fibers = [root,...[...ctx.registry.values()].flatMap(runtime=>[...runtime.fibers])];
  const found = fibers.flatMap(fiber=>[...fiber._disposables])
    .filter(dispose=>dispose[Symbol.for('cordis.effect')]?.label === label);
  if (found.length !== 1) fail('unavailable');
  return found[0];
}

function occupied(ctx,id) {
  const agent = ctx.agents.get(id);
  if (agent) {
    if (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length ||
        ctx.get('goals')?.get(agent)?.activation === 'armed') return true;
  } else if (ctx.sessions.get(id)) return true;
  return !!ctx.get('jobs')?.list(id).some(job=>['running','stopping'].includes(job.status)) ||
    !!ctx.get('terminalController')?.list(id).some(item=>item.state === 'running');
}

async function queued(ctx,id) {
  const view = await ctx.sessionQuery.observeSession(id);
  try {
    const inbox = view.projections?.values.inbox;
    if (!Array.isArray(inbox?.['next-turn']) || !Array.isArray(inbox['next-step'])) fail('unavailable');
    return inbox['next-turn'].length > 0 || inbox['next-step'].length > 0;
  } finally { view[Symbol.dispose](); }
}

export function createSessionRemoval(ctx,home,groups) {
  if (!isAbsolute(home)) throw Error('Session removal needs an absolute home');
  const registry = ctx.workspaceRegistry, persistence = ctx.sessionPersistence;
  let pending = false, removing = new Set();
  // A browser following the chat can ask to resume it at any moment. Reject
  // that Agent before it can accept work. Its stored log stays unchanged.
  ctx.on('agent/created',({agent})=>{
    if (removing.has(agent.id)) throw Error('This session is being deleted');
  },{prepend:true});

  function cache() {
    const service = ctx.get('sessionProjectionCache');
    if (!service) return;
    if (typeof service.table?.deleteMany !== 'function') fail('unavailable');
    return service.table;
  }

  async function run({workspaceId,sessionId},guard) {
    const checkpoints = cache();
    function current(ids) {
      guard();
      if (ctx.get('orbitRemote')?.draining()) fail('unavailable');
      for (const id of ids) {
        const owner = registry.resolveBySession(id);
        if (id === sessionId && !owner) fail('stale');
        if (owner && owner.id !== workspaceId) fail('forbidden');
      }
      // Delegation and review pin source sessions across projects.
      if (ctx.get('orbitAgents')?.busy() || ctx.get('orbitReview')?.busy() ||
          ids.some(id=>groups?.busy(workspaceId,id) || occupied(ctx,id))) fail('busy');
    }
    current([sessionId]);
    if (!persistence.capabilities().delete) fail('unavailable');
    const stored = new Map((await persistence.list()).map(item=>[item.header.id,item]));
    const headers = new Map([...stored].map(([id,item])=>[id,item.header]));
    for (const session of ctx.sessions.list()) headers.set(session.id,session.header);
    if (['subagent','side'].includes(headers.get(sessionId)?.origin)) fail('forbidden');
    const ids = descendants(sessionId,headers);
    current(ids);
    for (const id of ids) {
      const location = stored.get(id)?.location;
      if (location) await checkStorage(home,location,headers.get(id)?.cwd);
      const activity = await ctx.waterfall('workspace/session-activity',{sessionId:id},async()=>[]);
      if (activity.length || (stored.has(id) && !ctx.agents.get(id) && await queued(ctx,id))) fail('busy');
    }

    // No await may separate the final check from closing admission.
    current(ids);
    const live = ids.map(id=>ctx.agents.get(id)).filter(agent=>agent && agent.session.header.origin !== 'subagent');
    const disposers = live.map(agent=>lifecycle(ctx,agent.id));
    removing = new Set(ids);
    const closed = await Promise.allSettled(disposers.map(dispose=>dispose()));
    if (closed.some(result=>result.status === 'rejected') || live.some(agent=>ctx.agents.get(agent.id))) fail('unavailable');
    // Checkpoints are rebuildable. Removing them first means a crash cannot
    // leave conversation state behind without its session.
    await checkpoints?.deleteMany(ids);
    for (let attempt = 1; ; attempt++) {
      try {
        await registry.deleteSession(sessionId);
        break;
      } catch (error) {
        if (error?.name === 'SessionAlreadyOwnedError') {
          // A rejected resume can hold the writer while it unwinds.
          if (attempt === 10) fail('busy');
          await delay(100);
        } else if (error?.name === 'WorkspaceSessionReleaseTimeoutError') fail('busy');
        else if (error?.name === 'WorkspaceUnknownSessionError') fail('stale');
        else throw error;
      }
    }
    // The session is gone from here on. Later cleanup must not report failure.
    for (const cleanup of [()=>checkpoints?.deleteMany(ids),
      ...ids.map(id=>()=>groups?.forget(workspaceId,id))]) {
      try { await cleanup(); }
      catch { ctx.logger.warn('Session removal follow-up cleanup failed'); }
    }
  }

  return async function remove(request,guard = ()=>{}) {
    if (pending) fail('busy');
    pending = true;
    try { await run(request,guard); }
    finally { pending = false; removing = new Set(); }
  };
}

export function installSessionRemoval(ctx,home,groups) {
  ctx.inject(['webServer','sessionController','workspaceRegistry','sessionPersistence','sessionQuery','sessions','agents'],web=>{
    web.effect(()=>web.webServer.register(sessionRemovalRoute(createSessionRemoval(web,home,groups))));
  });
}
