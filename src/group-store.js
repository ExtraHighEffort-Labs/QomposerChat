// The shared transcript and member registry for one project. Only messages
// the host explicitly appends are kept. Nothing is collected from sessions.
import { nextHandle, validHandle } from './group-handles.js';
import { fail, groupFiles, maxRecord } from './group-store-files.js';

export const groupLimits=Object.freeze({members:256,messages:500,textBytes:16384,recordBytes:maxRecord});
const kinds=new Set(['user','agent','handoff','status']);
const editable={handle:32,name:80,role:80,model:128,provider:128,effort:32};
const controls=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const maxHop=1000;
const lower=value=>value.toLowerCase();
const unique=items=>new Set(items).size===items.length;
const count=value=>Number.isSafeInteger(value) && value>=0;
const opaque=(value,max=256)=>typeof value==='string' && value.length>0 && value.length<=max &&
  value.isWellFormed() && !controls.test(value) && !/\s/u.test(value);
const label=(value,max)=>typeof value==='string' && value.length>0 && value.length<=max &&
  value.isWellFormed() && value.trim()===value && !controls.test(value);

// Chat may quote a credential. Keep the message and drop the value. This is a
// backstop for common shapes, not a promise to recognize every secret.
const secrets=[
  [/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*-----|$)/gi,'[redacted]'],
  [/\b(?:sk[-_]|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|AIza|AKIA|ASIA|ya29\.|hf_|pypi-)[a-z0-9_.-]{12,}/gi,'[redacted]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,'[redacted]'],
  [/\b(bearer|basic)\s+[a-z0-9+/_.~-]{12,}=*/gi,'$1 [redacted]'],
  [/(:\/\/)[^\s/@]+@/g,'$1[redacted]@'],
  [/([?&#](?:key|code|sig|signature|session|ticket|token|access_token|api_key)=)[^\s&#]+/gi,'$1[redacted]'],
  [/((?:api[-_ ]?key|token|password|passwd|pwd|secret|authorization|cookie|private[-_ ]?key|credential|access[-_ ]?key)["']?\s*[:=]\s*["']?)(?!\[redacted\]|(?:bearer|basic)\s|(?:string|number|boolean|undefined|null|true|false|required|missing|invalid|expired)\b|process\.env)[^\s"',;]{6,}/gi,'$1[redacted]'],
  [/(--(?:api[-_]?key|[\w-]{0,40}token|password|secret|auth|cookie)\s+)(?!\[redacted\])[^\s]+/gi,'$1[redacted]'],
  [/\b((?:api[-_ ]?key|(?:access|refresh|auth)[-_ ]?token|password|client[-_ ]?secret)\s+is\s+)(?=\S*\d)\S{6,}/gi,'$1[redacted]'],
];
const redact=text=>secrets.reduce((value,[pattern,replacement])=>value.replace(pattern,replacement),text);

// Redaction can lengthen text, so a stored message may pass the input limit.
// Keep line breaks and tabs. Drop terminal controls and bidi overrides.
const noise=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
const validText=text=>typeof text==='string' && text.isWellFormed() && text.trim()!=='' &&
  Buffer.byteLength(text)<=groupLimits.textBytes*2 && text.search(noise)===-1;
function cleanText(text) {
  if (typeof text!=='string' || Buffer.byteLength(text)>groupLimits.textBytes) fail('invalid');
  return redact(text.replace(/\r\n?/g,'\n').replace(noise,''));
}

const validMentions=list=>Array.isArray(list) && list.length<=groupLimits.members &&
  list.every(item=>item==='all' || validHandle(item)) && unique(list.map(lower));

const member=({sessionId,handle,name,role,model,provider,effort,seen})=>
  ({sessionId,handle,name,role,model,provider,effort,seen});
const message=({seq,time,kind,sessionId,handle,text,mentions,root,hop})=>
  ({seq,time,kind,sessionId,handle,text,mentions:Array.isArray(mentions) ? [...mentions] : mentions,root,hop});

const validMessage=item=>kinds.has(item.kind) && (item.sessionId===null || opaque(item.sessionId)) &&
  validHandle(item.handle) && validText(item.text) && validMentions(item.mentions) &&
  opaque(item.root,128) && count(item.hop) && item.hop<=maxHop;

// Rebuild every field from saved data. A damaged record is unavailable. It is
// never treated as an empty group and overwritten.
function canonical(saved) {
  if (!saved || !count(saved.revision) || !Array.isArray(saved.members) || !Array.isArray(saved.messages) ||
      saved.members.length>groupLimits.members || saved.messages.length>groupLimits.messages) fail();
  const members=saved.members.map(member), messages=saved.messages.map(message);
  const last=messages.at(-1)?.seq??0;
  const ids=new Set(members.map(item=>item.sessionId));
  if (ids.size!==members.length || members.some(item=>!opaque(item.sessionId) || !validHandle(item.handle) ||
      !label(item.name,editable.name) || !count(item.seen) || item.seen>last ||
      ['role','model','provider','effort'].some(key=>item[key]!==null && !label(item[key],editable[key]))) ||
      !unique(members.map(item=>lower(item.handle)))) fail();
  if (messages.some((item,i)=>!validMessage(item) || !count(item.time) || !count(item.seq) || !item.seq ||
      (i && item.seq!==messages[i-1].seq+1) || (item.sessionId!==null && !ids.has(item.sessionId)))) fail();
  return {revision:saved.revision,members,messages};
}

const size=value=>Buffer.byteLength(JSON.stringify(value));
// Drop the oldest messages first. The newest one always remains, so sequence
// numbers never restart. Leave room for the scope and checksum fields.
function trim(state) {
  let messages=state.messages.slice(-groupLimits.messages);
  let bytes=size({...state,messages})+1024, drop=0;
  while (bytes>maxRecord && drop<messages.length-1) bytes-=size(messages[drop++])+1;
  return {...state,messages:messages.slice(drop)};
}
const commit=(state,change)=>trim({...state,...change,revision:state.revision+1});

export function groupFields(value) {
  if (!value || typeof value!=='object' || Array.isArray(value) ||
      Reflect.ownKeys(value).some(key=>!Object.hasOwn(editable,key))) fail('invalid');
  const patch={};
  for (const [key,input] of Object.entries(value)) {
    if (input===undefined) continue;
    if (key==='handle') {
      patch.handle=typeof input==='string' ? input.trim().replace(/^@/,'') : input;
      if (!validHandle(patch.handle) || redact(patch.handle)!==patch.handle) fail('invalid');
      continue;
    }
    if (input!==null && typeof input!=='string') fail('invalid');
    const text=input?.normalize().trim() || null;
    if (text!==null && (!label(text,editable[key]) || redact(text)!==text)) fail('invalid');
    patch[key]=text;
  }
  return patch;
}

function edit(state,sessionId,patch) {
  const old=state.members.find(item=>item.sessionId===sessionId);
  if (!old) fail('unknown_member');
  const next={...old,...patch};
  // An unnamed member shows its handle, including after a handle change.
  if (next.name===null || (!Object.hasOwn(patch,'name') && old.name===old.handle)) next.name=next.handle;
  if (state.members.some(item=>item!==old && lower(item.handle)===lower(next.handle))) fail('handle_taken');
  if (Object.keys(next).every(key=>next[key]===old[key])) return state;
  return commit(state,{members:state.members.map(item=>item===old ? next : item)});
}

function join(state,ids) {
  const known=new Set(state.members.map(item=>item.sessionId));
  const added=ids.filter(id=>!known.has(id));
  if (!added.length) return state;
  if (known.size+added.length>groupLimits.members) fail('limit');
  // A retained message keeps its author's handle. Do not give that name to a
  // new session, even if its first owner was renamed or removed.
  const taken=[...state.members,...state.messages].map(item=>item.handle);
  const members=[...state.members];
  for (const sessionId of added) {
    const handle=nextHandle(taken);
    taken.push(handle);
    members.push({sessionId,handle,name:handle,role:null,model:null,provider:null,effort:null,seen:0});
  }
  return commit(state,{members});
}

function add(state,input) {
  if (input.sessionId!==null && !state.members.some(item=>item.sessionId===input.sessionId)) fail('unknown_member');
  const last=state.messages.at(-1);
  const item=message({...input,seq:(last?.seq??0)+1,time:Math.max(Date.now(),last?.time??0)});
  return commit(state,{messages:[...state.messages,item]});
}

function mark(state,sessionId,seq) {
  const old=state.members.find(item=>item.sessionId===sessionId);
  if (!old) fail('unknown_member');
  if (seq>(state.messages.at(-1)?.seq??0)) fail('invalid');
  if (seq<=old.seen) return state;
  return commit(state,{members:state.members.map(item=>item===old ? {...old,seen:seq} : item)});
}

function remove(state,sessionId) {
  if (!state.members.some(item=>item.sessionId===sessionId)) return state;
  return commit(state,{members:state.members.filter(item=>item.sessionId!==sessionId),
    messages:state.messages.map(item=>item.sessionId===sessionId ? {...item,sessionId:null} : item)});
}

// Pass rootOf(workspaceId) to also refuse a store that overlaps the project
// folder. Without it the store cannot know where the project lives.
export function openGroupStore(home,{rootOf}={}) {
  const files=groupFiles(home,{canonical,rootOf,empty:()=>({revision:0,members:[],messages:[]})});
  const workspace=id=>opaque(id,512) ? id : fail('invalid');
  const session=id=>opaque(id) ? id : fail('invalid');
  const update=async(id,work)=>structuredClone(await files.update(id,work));
  return {
    async read(workspaceId) { return structuredClone(await files.read(workspace(workspaceId))); },
    async ensure(workspaceId,sessionIds) {
      workspace(workspaceId);
      if (!Array.isArray(sessionIds) || sessionIds.length>4096) fail('invalid');
      const ids=[...new Set(sessionIds)].map(session);
      return update(workspaceId,state=>join(state,ids));
    },
    async update(workspaceId,sessionId,fields) {
      workspace(workspaceId); session(sessionId);
      const patch=groupFields(fields);
      return update(workspaceId,state=>edit(state,sessionId,patch));
    },
    async setLead(workspaceId,sessionId) {
      workspace(workspaceId); session(sessionId);
      return update(workspaceId,state=>{
        // The first eligible member leads. Pinning by ID survives renames
        // and restores without changing the checksummed record format.
        const lead=state.members.find(m=>m.sessionId===sessionId);
        if (!lead) fail('unknown_member');
        if (state.members[0]===lead) return state;
        return commit(state,{members:[lead,...state.members.filter(m=>m!==lead)]});
      });
    },
    async append(workspaceId,input) {
      workspace(workspaceId);
      if (!input || typeof input!=='object') fail('invalid');
      const item=message({...input,text:cleanText(input.text)});
      if (!validMessage(item)) fail('invalid');
      return update(workspaceId,state=>add(state,item));
    },
    async seen(workspaceId,sessionId,seq) {
      workspace(workspaceId); session(sessionId);
      if (!count(seq)) fail('invalid');
      return update(workspaceId,state=>mark(state,sessionId,seq));
    },
    async forget(workspaceId,sessionId) {
      workspace(workspaceId); session(sessionId);
      return update(workspaceId,state=>remove(state,sessionId));
    },
  };
}
