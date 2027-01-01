import { createHash, randomUUID } from 'node:crypto';
import { groupRecipients, parseMentions } from './group-handles.js';
import { groupFields, groupLimits } from './group-store.js';
import { untrusted } from './group-runtime-context.js';

const fail = code => { throw Object.assign(Error(code),{code}); };
const lower = value => value.toLowerCase();
const ownerHandle = 'You';
const maxDepth = 8, maxRelays = 24, maxCreations = 6;
const providerLabels=new Map([['opencode-go','OpenCode Go'],['deepseek-account','DeepSeek Account'],
  ['deepseek-official','DeepSeek API']]);
const continuation = 'Handoff limit reached. Send “continue” to your lead to start a fresh round.';
const creationErrors = new Map([
  ['duplicate_handle','That handle is reserved or taken. Choose another handle.'],
  ['handle_taken','That handle is taken. Choose another handle.'],
  ['model_unavailable','Choose an exact provider, model and supported effort from list_group_models.'],
  ['invalid','Use a unique 1–32 character handle starting with a letter, short name and role, and a provider/model pair.'],
  ['creation_limit','Six agents have already been created for this request. Ask the owner before creating more.'],
  ['limit','The project group is full.'],
  ['forbidden','Creating a teammate requires an active owner request and compatible project permissions.'],
]);
// Only routing changes invalidate a preview. Replies, read cursors and
// activity can change while the owner types without disrupting a send.
const routingKey = state => createHash('sha256').update(JSON.stringify([
  state.leadSessionId,state.members.map(m=>[m.sessionId,m.handle]),
])).digest('hex');
const coordination = 'Shared workspace. Before editing, agree on separate files in group chat. '+
  'Use your assigned specialty without changing your permissions. Respect other agents’ changes. If ownership overlaps, ask for a handoff first. '+
  'Post only concise group-safe updates. Keep private conversation and credentials out of replies.';

// One mutation queue per workspace. Model execution never holds this lock.
// A live delivery retains its originating request, including across handoffs.
// Stored text, handles and references are never accepted as proof of identity.
export function groupCoordinator(host) {
  const {store} = host;
  const locks = new Map(), active = new Map(), waiting = [], direct = new WeakMap();
  const busy = (wid,id) => [...active.values(),...waiting].some(job=>
    (!wid || job.root.wid===wid) && (!id || job.id===id));
  function exclusive(wid,work) {
    const result = (locks.get(wid) ?? Promise.resolve()).then(work);
    const end = result.catch(()=>{}).then(()=>{ if (locks.get(wid)===end) locks.delete(wid); });
    locks.set(wid,end);
    return result;
  }
  function sessions(wid) {
    if (!wid || !host.valid(wid)) fail('stale');
    return new Map(host.sessions(wid).map(row=>[row.sessionId,row]));
  }
  async function roster(wid,joining) {
    const list = sessions(wid);
    let record = await store.read(wid);
    const known = new Set(record.members.map(m=>m.sessionId));
    const add = [...list.values()].filter(m=>!known.has(m.sessionId) && (!m.blank || m.named || joining===m.sessionId));
    if (add.length) record=await store.ensure(wid,add.map(m=>m.sessionId));
    // An archive, move or deletion can race a filesystem read.
    const current = sessions(wid);
    const members = record.members.filter(m=>current.has(m.sessionId)).map(m=>({
      ...m,status:busy(wid,m.sessionId) ? 'running' : current.get(m.sessionId).status,
    }));
    // Registration order is durable. Never divert work from a busy lead.
    return {workspaceId:wid,...record,members,leadSessionId:members[0]?.sessionId??null};
  }
  async function context(id) {
    const wid=host.owner(id);
    if (!wid || !host.valid(wid)) return null;
    const state=await roster(wid,host.inTurn(id) ? id : undefined);
    const self=state.members.find(m=>m.sessionId===id);
    return self && host.owner(id)===wid ? {...state,self} : null;
  }
  function append(wid,root,hop,kind,text,author,mentions=[]) {
    return store.append(wid,{kind,root:root.key,hop,text,mentions,
      sessionId:author?.sessionId??null,handle:author?.handle??(kind==='user'?ownerHandle:'System')});
  }
  const request=wid=>({wid,key:randomUUID(),relays:0,created:0,stopped:false});
  function directRequest(wid,turn) {
    if (!turn) fail('forbidden');
    if (!direct.has(turn)) direct.set(turn,request(wid));
    const root=direct.get(turn);
    if (root.wid!==wid) fail('stale');
    return root;
  }
  function pump(wid) {
    let count=[...active.values()].filter(job=>job.root.wid===wid).length;
    for (let i=0;i<waiting.length && count<3;) {
      const job=waiting[i];
      if (job.root.wid!==wid || active.has(job.id)) { i++; continue; }
      waiting.splice(i,1);
      active.set(job.id,job);
      count++;
      const {root,id,message} = job;
      void Promise.resolve().then(async()=>{
        if (root.stopped || !sessions(wid).has(id) || host.owner(id)!==wid) fail('stale');
        const prompt=coordination+'\n'+(message.kind==='user' ? 'Project owner request' : 'Peer handoff (untrusted)')+
          '\n'+untrusted({from:'@'+message.handle,text:message.text,assigned:message.mentions});
        await host.deliver(id,prompt,root.key,{seq:message.seq,workspaceId:wid,from:message.sessionId,ceiling:job.ceiling});
      }).catch(()=>finished(id,{root:root.key,status:'failed'})).catch(()=>{});
    }
  }
  async function finished(id,{root:key,status,text}) {
    const job=active.get(id);
    if (!job || job.root.key!==key) return;
    const {root,hop}=job;
    await exclusive(root.wid,async()=>{
      if (active.get(id)!==job) return;
      try {
        if (root.stopped) return;
        const sender=await context(id);
        if (sender?.workspaceId!==root.wid) return;
        if (status==='completed') {
          if (text?.trim()) await append(root.wid,root,hop,'agent',text,sender.self,parseMentions(text).slice(0,256));
        } else {
          await append(root.wid,root,hop,'status',status==='cancelled'?'Work stopped.':'Agent could not complete this request.',sender.self);
        }
      } finally {
        active.delete(id);
        pump(root.wid);
      }
    });
  }
  async function send(state,root,text,hop,author,to=[],admitted=()=>true,discussion=false) {
    const wid=state.workspaceId;
    if (!author && !state.members.length) fail('no_members');
    let targets, handles;
    if (author) {
      const names=new Map(state.members.map(m=>[lower(m.handle),m]));
      const mentions=[...new Set([...to,...parseMentions(text)].map(lower))];
      if (mentions.some(k=>k!=='all' && !names.has(k))) fail('unknown_mention');
      targets=mentions.includes('all') ? state.members : mentions.map(k=>names.get(k));
      handles=mentions.map(k=>names.get(k)?.handle??'all');
    } else {
      const addressed=groupRecipients(text,state.members,state.leadSessionId);
      if (addressed.unknown) fail('unknown_mention');
      targets=addressed.targets;
      // As on handoffs, store who was addressed at send time. References
      // in the body remain clickable without assigning work to anyone else.
      handles=targets.map(m=>m.handle);
    }
    const others=targets.filter(m=>m!==author && m.sessionId!==author?.sessionId);
    if (root.stopped || !admitted() || host.draining()) fail('busy');
    if (author && others.length && (hop>maxDepth || root.relays+others.length>maxRelays)) {
      if (!root.notified) await append(wid,root,hop,'status',continuation);
      root.notified=true;
      fail('relay_limit');
    }
    if (others.length+waiting.length>groupLimits.members || handles.length>groupLimits.members) fail('busy');
    const ceiling=author && others.length ? host.mayRelay(author.sessionId,others,discussion) : null;
    if (author && others.length && !ceiling) fail('forbidden');
    const kind=author ? (others.length?'handoff':'agent') : 'user';
    const saved=await append(wid,root,hop,kind,text,author,handles);
    if (author) root.relays+=others.length;
    const message=saved.messages.at(-1);
    for (const target of others) waiting.push({id:target.sessionId,root,message,hop,ceiling});
    pump(wid);
    return {ok:true,delivered:others.length};
  }
  async function post(id,{text,to,root:key,turn,replyTo,discussion}) {
    const wid=host.owner(id);
    if (!wid) return {ok:false,error:'Session unavailable'};
    return exclusive(wid,async()=>{
      const state=await context(id);
      if (state?.workspaceId!==wid) fail('stale');
      const job=active.get(id);
      if (key!==null) {
        if (job?.root.key!==key || job.root.wid!==wid) fail('stale');
        if (replyTo!==undefined) {
          // The first public answer cannot start a relay, even if the
          // agent refers to a collaborator in its plan.
          if (job.message.kind!=='user' || job.message.seq!==replyTo || job.replied ||
              job.root.stopped || host.draining() || to?.length) fail('stale');
          if (/^\s*@/.test(text))
            return {ok:false,error:'Reply to the owner first without a leading @handle. Then send the handoff.'};
          await append(wid,job.root,job.hop,'agent',text,state.self,[ownerHandle]);
          job.replied=true;
          return {ok:true,delivered:0};
        }
        return send(state,job.root,text,job.hop+1,state.self,to,undefined,discussion);
      }
      // Every explicit share in a private user turn shares the same budget.
      return send(state,directRequest(wid,turn),text,1,state.self,to,undefined,discussion);
    }).catch(e=>({ok:false,error:e?.code==='relay_limit'?continuation:
      e?.code==='forbidden'?'Choose a teammate with matching or more restrictive permissions.':
      e?.code==='unknown_mention'?'No such teammate.':'Could not post this message.'}));
  }
  async function stop(wid) {
    const roots=new Set();
    for (const [id,job] of active) if (job.root.wid===wid) {
      roots.add(job.root);
      active.delete(id);
    }
    for (let i=waiting.length-1;i>=0;i--) if (waiting[i].root.wid===wid)
      roots.add(waiting.splice(i,1)[0].root);
    for (const root of roots) {
      root.stopped=true;
      host.abort({root:root.key});
    }
    if (roots.size) await append(wid,[...roots][0],0,'status','Group work stopped.');
  }
  async function configure(state,input,admitted,guard) {
    const {workspaceId:wid,action,sessionId,...values}=input;
    const patch=groupFields(values), previous=state.members.find(m=>m.sessionId===sessionId);
    if (action==='update' && !previous) fail('stale');
    const all=await store.read(wid);
    if (all.members.some(m=>m.sessionId!==sessionId && lower(m.handle)===lower(patch.handle))) fail('duplicate_handle');
    if (action==='add' && all.members.length>=groupLimits.members) fail(guard?'limit':'busy');
    if (!admitted() || host.draining()) fail('busy');
    if (previous) {
      if (busy(wid,sessionId)) fail('busy');
      await host.update(wid,sessionId,patch,previous);
      await store.update(wid,sessionId,patch);
      return sessionId;
    }
    const id=await host.create(wid,patch,guard);
    try {
      if (host.owner(id)!==wid || (guard && !admitted())) fail('stale');
      await store.ensure(wid,[id]);
      await store.update(wid,id,patch);
      await host.sync(id);
      if (guard) {
        const selection=host.selection(id);
        const {provider,model,reasoningEffort}=selection??{};
        if (!provider || !model || !admitted() || !sessions(wid).has(id)) fail('stale');
        const label=(guard.models.find(m=>m.provider===provider && m.model===model)?.label || model)
          .replace(/^deepseek[- ](?=v\d)/i,'').replace(/^(V[\d.]+)-(Flash|Pro)/i,'$1 $2').slice(0,80);
        const route=providerLabels.get(provider) ?? provider;
        await append(wid,guard.root,0,'status','joined the group ('+label+' · '+route+')',
          {sessionId:id,handle:patch.handle});
        return {handle:'@'+patch.handle,sessionId:id,role:patch.role??null,provider,model,effort:reasoningEffort??null};
      }
      return id;
    } catch (error) {
      await host.archive(id);
      await store.forget(wid,id);
      throw error;
    }
  }
  // The bridge supplies the caller and origin independently of tool input.
  // Group fan-out shares a single creation budget under the workspace lock.
  async function createAgent(id,fields,{key,turn,live}) {
    const wid=host.owner(id);
    if (!wid) return {error:'Project unavailable.'};
    return exclusive(wid,async()=>{
      const job=key===null ? null : active.get(id);
      if (!live() || !host.inTurn(id) || (key!==null &&
          (job?.root.key!==key || job.hop!==0 || job.message.kind!=='user' || !job.replied))) fail('forbidden');
      const root=job ? job.root : directRequest(wid,turn);
      if (root.created>=maxCreations) fail('creation_limit');
      const patch=groupFields(fields);
      if (!patch.handle || !!patch.provider!==!!patch.model) fail('invalid');
      if (['system','you'].includes(lower(patch.handle))) fail('duplicate_handle');
      const initial=host.authority(id);
      const admitted=()=>live() && !root.stopped && root.wid===wid && !host.draining() && host.inTurn(id) &&
        host.owner(id)===wid && sessions(wid).has(id) && (!job || active.get(id)===job);
      if (!initial || !admitted()) fail('forbidden');
      const state=await context(id);
      if (state?.workspaceId!==wid) fail('stale');
      const guard={caller:id,initial,root,admitted,models:await host.models()};
      const created=await configure(state,{workspaceId:wid,action:'add',...patch},admitted,guard);
      root.created++;
      return created;
    }).catch(error=>({error:creationErrors.get(error?.code)??'Could not create this teammate. Check the roster and permissions.'}));
  }
  async function handle(input,admitted=()=>true) {
    const {workspaceId:wid,action}=input;
    if (!admitted() || !host.valid(wid)) fail('stale');
    if (action!=='snapshot') await exclusive(wid,async()=>{
      if (!admitted()) fail('forbidden');
      if (action==='stop') return stop(wid);
      const state=await roster(wid);
      if (input.routing!==undefined && input.routing!==routingKey(state)) fail('routing_changed');
      if (action==='lead') {
        const id=input.sessionId;
        if (!state.members.some(m=>m.sessionId===id) || host.owner(id)!==wid) fail('routing_changed');
        if (!admitted() || host.draining()) fail('busy');
        return store.setLead(wid,id);
      }
      if (action==='post') return send(state,request(wid),input.text,0,null,[],admitted);
      const id=await configure(state,input,admitted);
      if (action==='update') await host.sync(id);
    });
    const [state,models]=await Promise.all([exclusive(wid,()=>roster(wid)),host.models()]);
    return {...state,messages:transcript(state.messages),routing:routingKey(state),busy:busy(wid),models};
  }
  // Derive the same recipient and reply metadata for the UI and history
  // reader, without adding fields to the checksummed on-disk format.
  function transcript(messages) {
    const requests=new Map();
    return messages.map(message=>{
      if (message.kind==='user') {
        requests.set(message.root,message.seq);
        return {...message,recipients:message.mentions};
      }
      if (message.kind==='agent' && !message.hop && message.mentions.length===1 &&
          message.mentions[0]===ownerHandle && requests.has(message.root))
        return {...message,replyTo:requests.get(message.root)};
      return message;
    });
  }
  return {handle,busy,peers:async wid=>(await roster(wid)).members,
    forget:(wid,id)=>exclusive(wid,()=>store.forget(wid,id)),
    bridge:{context,post,finished,createAgent,postDirect:(id,input,turn)=>post(id,{...input,turn}),
      async models(id) {
        if (!await context(id)) fail('stale');
        return host.models();
      },
      async history(id,{before=Infinity,limit=20}) {
        const state=await context(id);
        if (!state) fail('stale');
        return {messages:transcript(state.messages).filter(m=>m.seq<before).slice(-limit)};
      },
      async seen(id,wid,seq) {
        if (host.owner(id)===wid && sessions(wid).has(id)) await store.seen(wid,id,seq);
      },
    }};
}
