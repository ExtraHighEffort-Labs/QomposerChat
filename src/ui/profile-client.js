import { defaults, nameKey, presets, validateAssignment, validatePack, validateRole } from '../profile-schema.js';
import { remoteRoot } from './remote-path.js';

const errors = new Set([
  'stale_revision','stale_id','source_unavailable','profile_unavailable','duplicate_name','library_full',
  'storage_unavailable','permission_denied','invalid_pack','untrusted','stale_preview','busy','queue_full',
  'invalid','unavailable',
]);
const fields = {
  list:[], save:['revision','role'], toggle:['revision','id','enabled'], remove:['revision','id'],
  preset:['revision','preset','enabled'], preview:['kind'], import:['revision','kind','digest','index'],
  delegate:['confirmed','revision','id','roleId','sourceId','sourceRevision','task','files','requestLimit','minutes','review'],
};
const presetIds = new Set(presets.map(p=>p.id));
const tools = new Set(presets.flatMap(p=>p.tools));
const hex = (s,length=32) => typeof s==='string' && s.length===length && /^[a-f0-9]+$/.test(s);
const integer = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;
const text = (s,max,multiline=false) => typeof s==='string' && s.length<=max && s.isWellFormed() &&
  /[^\s\p{Cf}]/u.test(s) && !/\p{Bidi_Control}/u.test(s) &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(multiline ? s.replace(/[\r\n\t]/g,'') : s);
const sameDefinition = (a,b) => a.name===b.name && a.instructions===b.instructions && a.preset===b.preset;

export function initialProfileSnapshot() {
  return {revision:0,roles:[],disabledPresets:[],unavailable:true,sources:[],extension:'off',busy:false,pending:false};
}

function check(ok,code='invalid') {
  if (!ok) throw Object.assign(Error(),{code});
}

function labels(values,allowed) {
  check(Array.isArray(values) && values.length<=allowed.size && values.every(value=>allowed.has(value)) &&
    new Set(values).size===values.length);
  return values.slice();
}

function entry({id,name,instructions,preset,origin,enabled}) {
  check(typeof enabled==='boolean');
  if (origin==='builtin') {
    const fixed = defaults.find(role=>role.id===id);
    check(fixed && sameDefinition(fixed,{name,instructions,preset}));
    return {...fixed,origin,enabled};
  }
  check(['personal','project','extension'].includes(origin));
  return {...validateRole({id,name,instructions,preset}),origin,enabled};
}

function source({id,revision,route,writable,tools:available}) {
  check(text(id,256) && id===id.trim() && hex(revision) && ['account','api-key'].includes(route) &&
    typeof writable==='boolean');
  return {id,revision,route,writable,tools:labels(available,tools)};
}

// A revision identifies the complete library the owner inspected. Sources
// and busy state can change independently, even during a plain refresh.
function sameLibrary(a,b) {
  return a.disabledPresets.length===b.disabledPresets.length &&
    a.disabledPresets.every(p=>b.disabledPresets.includes(p)) && a.roles.length===b.roles.length &&
    a.roles.every(role=>b.roles.some(r=>r.id===role.id && r.enabled===role.enabled &&
      r.origin===role.origin && sameDefinition(r,role)));
}

function snapshot(data,body,previous,library) {
  const {revision,unavailable,extension,busy} = data;
  check(integer(revision,0,Number.MAX_SAFE_INTEGER) && typeof unavailable==='boolean' &&
    typeof busy==='boolean' && ['off','untrusted','ready'].includes(extension));
  check(Array.isArray(data.roles) && data.roles.length<=32+defaults.length &&
    Array.isArray(data.sources) && data.sources.length<=4096);
  const roles = data.roles.map(entry), sources = data.sources.map(source);
  check(roles.filter(r=>r.origin!=='builtin').length<=32 &&
    new Set(roles.map(r=>r.id)).size===roles.length && new Set(roles.map(r=>nameKey(r.name))).size===roles.length &&
    new Set(sources.map(s=>s.id)).size===sources.length);
  const disabledPresets = labels(data.disabledPresets,presetIds);
  const next = {revision,roles,disabledPresets,unavailable,sources,extension,busy,pending:false};
  if (unavailable) check(body.action==='list' && !roles.length);
  else if (library) check(revision>library.revision || (revision===library.revision && sameLibrary(next,library)));

  // A read cannot deliver a launch receipt or grant consent to import a
  // different pack. Only expose these fields for the matching request.
  if (body.action==='preview') {
    const {kind,sourceId,digest,roles:templates} = data.preview;
    check(kind===body.kind && sourceId===body.sourceId && hex(digest,64) &&
      Array.isArray(templates) && templates.length<=12);
    if (kind==='project') {
      const original = previous.sources.find(s=>s.id===sourceId);
      check(sources.some(s=>s.id===sourceId && s.revision===original.revision && s.tools.includes('read')));
    } else check(extension==='ready');
    const pack = validatePack({version:1,roles:templates.map(({name,instructions,preset})=>({name,instructions,preset}))});
    next.preview = {kind,digest,roles:pack.roles};
    if (kind==='project') next.preview.sourceId = sourceId;
  }
  if (body.action==='delegate') {
    check(data.started===body.id);
    next.started = body.id;
  }
  return next;
}

// Copy only exact, own data fields before notifying the UI. In particular
// never fill in a missing confirmation, revision or editable file list.
function prepare(input,view,submitted) {
  check(input && typeof input==='object' && [Object.prototype,null].includes(Object.getPrototypeOf(input)));
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const action = descriptors.action?.value;
  check(typeof action==='string' && Object.hasOwn(fields,action));
  const names = ['action',...fields[action]];
  if (['preview','import'].includes(action) && descriptors.kind?.value==='project') names.push('sourceId');
  check(Reflect.ownKeys(descriptors).length===names.length);
  const body = Object.fromEntries(names.map(key=>{
    const field = descriptors[key];
    check(field?.enumerable && Object.hasOwn(field,'value'));
    return [key,field.value];
  }));
  if (action==='list') return body;
  check(!view.unavailable,'storage_unavailable');
  if (action!=='preview') check(body.revision===view.revision,'stale_revision');
  if (action==='save') body.role = validateRole(body.role);
  if (action==='toggle' || action==='remove') {
    const role = view.roles.find(r=>r.id===body.id);
    check(role && (action==='toggle' || role.origin!=='builtin'),'stale_id');
  }
  if (action==='preset') check(presetIds.has(body.preset));
  if (action==='preset' || action==='toggle') check(typeof body.enabled==='boolean');
  if (action==='preview' || action==='import') {
    check(['project','extension'].includes(body.kind));
    if (body.kind==='project') check(view.sources.some(s=>s.id===body.sourceId && s.tools.includes('read')),'source_unavailable');
    else check(view.extension==='ready','untrusted');
    const p = view.preview;
    if (action==='import') check(p && p.kind===body.kind && p.sourceId===body.sourceId &&
      p.digest===body.digest && integer(body.index,0,p.roles.length-1),'stale_preview');
  }
  if (action==='delegate') {
    check(body.confirmed===true && hex(body.id) && text(body.task,4000,true) && typeof body.review==='boolean' &&
      integer(body.requestLimit,body.review?3:1,50) && integer(body.minutes,1,60));
    check(!submitted.has(body.id),'stale_id');
    check(!view.busy,'busy');
    const role = view.roles.find(r=>r.id===body.roleId);
    check(role?.enabled && !view.disabledPresets.includes(role.preset),'profile_unavailable');
    const preset = presets.find(p=>p.id===role.preset);
    const parent = view.sources.find(s=>s.id===body.sourceId && s.revision===body.sourceRevision);
    check(parent,'source_unavailable');
    check((!preset.writable || parent.writable) && preset.tools.every(t=>parent.tools.includes(t)),'permission_denied');
    check(!body.review || preset.writable);
    body.files = validateAssignment(body.files,preset.id);
  }
  return body;
}

function acknowledged(body,previous,next) {
  if (['list','preview','delegate'].includes(body.action)) return true;
  if (next.revision<=body.revision) return false;
  const role = next.roles.find(r=>r.id===(body.role?.id ?? body.id));
  switch (body.action) {
    case 'preset': return next.disabledPresets.includes(body.preset)===!body.enabled;
    case 'toggle': return role?.enabled===body.enabled;
    case 'remove': return !role;
    case 'save': return role && !role.enabled && sameDefinition(role,body.role) &&
      role.origin===(previous.roles.find(r=>r.id===role.id)?.origin ?? 'personal');
    case 'import': return next.roles.some(r=>r.origin===body.kind && !r.enabled &&
      !previous.roles.some(old=>old.id===r.id) && sameDefinition(r,previous.preview.roles[body.index]));
  }
}

async function post(body,signal) {
  const response = await fetch(remoteRoot()+'orbit/profiles',{
    method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
    cache:'no-store',referrerPolicy:'no-referrer',signal,
    headers:{'content-type':'application/json','x-orbit-profiles':'1'},body:JSON.stringify(body),
  });
  if (response.status===401 || response.status===403) return {error:'forbidden'};
  const data = await response.json();
  if ((response.status===400 && data?.error==='invalid') ||
      (response.status===409 && errors.has(data?.error))) return {error:data.error};
  check(response.status===200 && !Object.hasOwn(data,'error'));
  return data;
}

export function createProfileClient(onChange) {
  let view = initialProfileSnapshot(), connection, request, library, needsRefresh = false;
  const submitted = new Set();
  function show(next) {
    view = next;
    onChange(structuredClone(next));
  }
  function stop(error) {
    if (!connection) return;
    connection = library = undefined;
    needsRefresh = false;
    globalThis.window?.removeEventListener('orbit:signout',signOut);
    request?.abort();
    request = undefined;
    show(error ? {...initialProfileSnapshot(),error} : initialProfileSnapshot());
  }
  function signOut() { stop('forbidden'); }

  // One in-flight owner action. A lost reply requires an explicit refresh,
  // never a retry. Run IDs remain consumed across a reconnect.
  async function send(input) {
    if (!connection || request) return false;
    const previous = view;
    const {preview,started,error:priorError,...base} = previous;
    let body;
    try { body = prepare(input,previous,submitted); }
    catch (err) {
      if (!needsRefresh) show({...base,error:errors.has(err?.code)?err.code:'invalid'});
      return false;
    }
    if (needsRefresh && body.action!=='list') return false;
    const current = request = new AbortController();
    show({...base,pending:true});
    if (request!==current) return false;
    if (body.action==='delegate') submitted.add(body.id);
    let next, error;
    try {
      const signal = AbortSignal.any([current.signal,AbortSignal.timeout(15000)]);
      const data = await post(body,signal);
      signal.throwIfAborted();
      if (data.error) error = data.error;
      else {
        next = snapshot(data,body,previous,library);
        if (!acknowledged(body,previous,next)) error = 'unconfirmed';
      }
    } catch {
      error = ['list','preview'].includes(body.action) ? 'unavailable' : 'unconfirmed';
    }
    if (request!==current) return false;
    request = undefined;
    if (error==='forbidden') {
      signOut();
      return false;
    }
    if (error) {
      // A failed refresh cannot make the previous library actionable again.
      needsRefresh = body.action==='list' || ['unconfirmed','unavailable','stale_revision',
        'stale_id','profile_unavailable','storage_unavailable'].includes(error);
      // Losing a source invalidates its grant, but must not prevent the
      // owner from revoking a role or preset in the same dialog.
      if (error==='source_unavailable') base.sources = base.sources.filter(s=>s.id!==body.sourceId);
      show({...base,error});
    } else {
      needsRefresh = false;
      if (!next.unavailable) library = {revision:next.revision,roles:next.roles,disabledPresets:next.disabledPresets};
      show(next);
    }
    return !error;
  }
  const refresh = () => send({action:'list'});
  return {
    send,refresh,
    connect() {
      if (connection) return connection;
      const disconnect = () => { if (connection===disconnect) stop(); };
      connection = disconnect;
      globalThis.window?.addEventListener('orbit:signout',signOut);
      void refresh();
      return disconnect;
    },
    dispose:()=>stop(),
  };
}
