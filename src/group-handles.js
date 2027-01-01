// Browser-safe. Handles are stored without @ and compared without case.
const names=['Atlas','Nova','Pulse','Echo','Orion','Sage','Ember','Juno','Quill','Vega','Milo','Iris',
  'Onyx','Piper','Rune','Lyra','Finch','Cedar','Kite','Wren','Comet','Hazel','Dash','Opal',
  'Scout','Luna','Flint','Maple','Pixel','Koda','Indigo','Zephyr'];
const pattern=/^[a-z](?:[a-z0-9_-]{0,30}[a-z0-9])?$/i;

export function validHandle(value) {
  return typeof value==='string' && pattern.test(value) && value.toLowerCase()!=='all';
}

// Reuse the name list with a number once every plain name is taken.
export function nextHandle(existingHandles) {
  const taken=new Set(existingHandles.map(value=>String(value).toLowerCase()));
  for (let round=1;;round++) {
    for (const name of names) {
      const handle=round===1 ? name : name+round;
      if (!taken.has(handle.toLowerCase())) return handle;
    }
  }
}

// A mention starts a word or follows opening punctuation. That leaves out
// emails, URLs and package scopes. Code is not addressed to anyone either.
const code=/```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const mention=/(?<=^|[\s([{"'“‘*~,;!?>—–]|(?:^|\s)_{1,3})@([a-z](?:[a-z0-9_-]{0,30}[a-z0-9])?)(?![_-]*[\p{L}\p{N}\p{M}@/\\]|\.[\p{L}\p{N}])/giu;

export function parseMentions(text) {
  if (typeof text!=='string') return [];
  const found=new Map();
  for (const [,handle] of text.replace(code,'`').matchAll(mention)) {
    const key=handle.toLowerCase();
    if (!found.has(key)) found.set(key,key==='all' ? key : handle);
  }
  return [...found.values()];
}

// Owner messages address only a leading list, e.g. "@Ada, @Ben review".
// Peer posts still use parseMentions above. A name in prose is context.
const address=/@([a-z][a-z0-9_-]*)(?![\p{L}\p{N}\p{M}_@/\\-]|\.[\p{L}\p{N}])/iyu;
const separator=/(?:[ \t]*,[ \t]*|[ \t]+)/y;
export function groupRecipients(text,members,leadSessionId) {
  const names=new Map(members.map(m=>[m.handle.toLowerCase(),m]));
  const targets=new Set();
  const source=text.trimStart();
  let all=false, at=0;
  while (source[at]==='@') {
    address.lastIndex=at;
    const match=address.exec(source);
    if (!match) break;
    const key=match[1].toLowerCase();
    if (key==='all') all=true;
    else if (names.has(key)) targets.add(names.get(key));
    else return {targets:[],unknown:match[1]};
    separator.lastIndex=address.lastIndex;
    if (!separator.test(source)) break;
    at=separator.lastIndex;
  }
  if (all) return {targets:members,all:true};
  if (!targets.size && members.length)
    targets.add(members.find(m=>m.sessionId===leadSessionId) ?? members[0]);
  return {targets:[...targets]};
}
