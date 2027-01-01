import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';
import { defaults, nameKey, presets, validateRole } from './profile-schema.js';

const limit=32;
const revision=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const id=z.string().regex(/^[a-f0-9]{32}$/);
const builtin=z.enum(defaults.map(role=>role.id));
const preset=z.enum(presets.map(item=>item.id));
const enabled=z.boolean();
const unique=items=>new Set(items).size===items.length;
const fail=code=>{throw Object.assign(Error(code),{code});};

// Only store overrides for the built-ins. Never restore their instructions
// or tool permissions from an account's saved data.
const entry=z.strictObject({
  id,name:z.string(),instructions:z.string(),preset,enabled,
  origin:z.enum(['personal','project','extension']),
}).refine(({origin,enabled,...role})=>{
  try {
    const canonical=validateRole(role);
    return Object.keys(role).every(key=>role[key]===canonical[key]);
  } catch { return false; }
});
const schema=z.strictObject({
  revision,roles:z.array(entry).max(limit),
  disabledBuiltins:z.array(builtin).max(defaults.length).refine(unique),
  disabledPresets:z.array(preset).max(presets.length).refine(unique),
}).refine(({roles})=>unique(roles.map(role=>role.id)) &&
  unique([...defaults,...roles].map(role=>nameKey(role.name))));
const spec=defineDomain({
  name:'orbit_profiles',version:1,tables:{},
  global:{schema,initial:{revision:0,roles:[],disabledBuiltins:[],disabledPresets:[]}},
});

const mutation=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('save'),revision,role:z.unknown()}),
  z.strictObject({action:z.literal('import'),revision,role:z.unknown(),origin:z.enum(['project','extension'])}),
  z.strictObject({action:z.literal('toggle'),revision,id:z.union([id,builtin]),enabled}),
  z.strictObject({action:z.literal('remove'),revision,id}),
  z.strictObject({action:z.literal('preset'),revision,preset,enabled}),
]);
function parseMutation(input) {
  try {
    if (![Object.prototype,null].includes(Object.getPrototypeOf(input))) fail('invalid');
    for (const key of Reflect.ownKeys(input)) {
      const field=Object.getOwnPropertyDescriptor(input,key);
      if (typeof key!=='string' || !field?.enumerable || !Object.hasOwn(field,'value')) fail('invalid');
    }
    const change=mutation.parse(input);
    if (change.action==='save' || change.action==='import') change.role=validateRole(change.role);
    return change;
  } catch { fail('invalid'); }
}

function update(saved,change) {
  const next={...saved,revision:saved.revision+1,roles:saved.roles.slice()};
  const {action,role,enabled,preset}=change;
  const id=role?.id??change.id;
  const index=next.roles.findIndex(item=>item.id===id);
  const disabled=(items,key)=>enabled ? items.filter(value=>value!==key) : [...new Set([...items,key])];
  if (action==='preset') {
    next.disabledPresets=disabled(saved.disabledPresets,preset);
  } else if (action==='toggle' && defaults.some(item=>item.id===id)) {
    next.disabledBuiltins=disabled(saved.disabledBuiltins,id);
  } else if (action==='save' || action==='import') {
    if (action==='import' && index!==-1) fail('stale_id');
    if (index===-1 && next.roles.length>=limit) fail('library_full');
    const name=nameKey(role.name);
    if ([...defaults,...next.roles].some(item=>item.id!==id && nameKey(item.name)===name)) fail('duplicate_name');
    const origin=change.origin??next.roles[index]?.origin??'personal';
    next.roles[index===-1?next.roles.length:index]={...role,origin,enabled:false};
  } else {
    if (index===-1) fail('stale_id');
    if (action==='remove') next.roles.splice(index,1);
    else next.roles[index]={...next.roles[index],enabled};
  }
  return next;
}

export async function profileStore(storageDomain,onRevoke=()=>{}) {
  let domain,saved,closing,pending=0,writing=Promise.resolve();
  const leases=new Map();
  try {
    domain=await storageDomain.open(spec);
    saved=schema.parse(domain.global.get());
  } catch { saved=undefined; }

  function snapshot() {
    if (!saved || closing) return {revision:0,roles:[],disabledPresets:[],unavailable:true};
    const builtins=defaults.map(role=>({...role,origin:'builtin',enabled:!saved.disabledBuiltins.includes(role.id)}));
    return structuredClone({revision:saved.revision,roles:[...builtins,...saved.roles],
      disabledPresets:saved.disabledPresets,unavailable:false});
  }

  function current(id,revision) {
    if (!saved || closing || pending || revision!==saved.revision) return false;
    const fixed=defaults.find(item=>item.id===id);
    const role=fixed??saved.roles.find(item=>item.id===id);
    if (!role || saved.disabledPresets.includes(role.preset)) return false;
    return fixed ? !saved.disabledBuiltins.includes(id) : role.enabled;
  }

  // Launch consent covers a complete library revision. Once admitted, only
  // a change to that role or its preset should interrupt the owner's work.
  function pin(id,revision) {
    if (!current(id,revision)) fail('profile_unavailable');
    if (!leases.has(id)) {
      const role=defaults.find(r=>r.id===id)??saved.roles.find(r=>r.id===id);
      leases.set(id,{preset:role.preset});
    }
    const lease=leases.get(id);
    return ()=>!!saved && !closing && leases.get(id)===lease;
  }
  function revoke(change) {
    const size=leases.size;
    if (!change) leases.clear();
    else if (change.action==='preset') {
      for (const [id,lease] of leases) if (lease.preset===change.preset) leases.delete(id);
    } else leases.delete(change.id??change.role.id);
    if (leases.size!==size) onRevoke();
  }

  function check(admitted) {
    let allowed;
    try { allowed=admitted(); } catch { fail('forbidden'); }
    if (allowed!==true) fail('forbidden');
    if (!saved || closing) fail('storage_unavailable');
  }

  async function mutate(input,admitted=()=>true) {
    check(admitted);
    const change=parseMutation(input);
    if (change.revision!==saved.revision) fail('stale_revision');
    const next=update(saved,change);
    // Revoke old dispatch grants immediately, but expose the new library
    // only after its write lands. A queued owner may lose admission or CAS.
    pending++;
    revoke(change);
    const write=writing.then(async()=>{
      try {
        check(admitted);
        if (change.revision!==saved.revision) fail('stale_revision');
        try {
          await domain.global.set(schema.parse(next));
        } catch {
          saved=undefined;
          revoke();
          fail('storage_unavailable');
        }
        saved=next;
        check(admitted);
        return snapshot();
      } finally { pending--; }
    });
    writing=write.catch(()=>{});
    return write;
  }

  return {snapshot,current,pin,mutate,close() {
    revoke();
    closing??=writing.then(()=>domain?.close()).catch(()=>{}).finally(()=>{
      domain=undefined;
      saved=undefined;
    });
    return closing;
  }};
}
