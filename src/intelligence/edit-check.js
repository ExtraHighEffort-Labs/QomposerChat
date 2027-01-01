import { relative, isAbsolute } from 'node:path';

const mutations = new Set(['edit','write','apply_patch']);
export const editDeadline = 300;

// Consume only native, completed mutations. Display metadata and requested
// patch text are not proof of the actual before/after contents.
export function mutationChanges(root, name, value) {
  let effects;
  if (name === 'apply_patch') {
    if (value.phase !== 'commit' || value.cancelled || !value.operations.length ||
        value.operations.some(op=>op.status!=='completed' || !op.changes?.length)) return;
    // An add can overwrite a file. Without a before image, hold that file
    // constant in both programs and attribute no errors to its creation.
    effects = value.operations.flatMap(op=>op.changes.map(change=>
      op.kind==='add' && change.before===null ? {...change,before:change.after} : change));
  } else effects = [value];
  if (effects.length > 8) return;
  const changes = [];
  for (const {path,before,after} of effects) {
    if (!isAbsolute(path) || typeof after !== 'string' ||
        (typeof before !== 'string' && !(name==='write' && value.operation==='create' && before===null))) return;
    const file = relative(root,path).replaceAll('\\','/');
    if (!file || isAbsolute(file) || file.split('/').some(p=>!p || p.startsWith('.')) ||
        !/\.[cm]?[jt]sx?$/i.test(file) || Buffer.byteLength(after)>524288 ||
        (before && Buffer.byteLength(before)>524288)) return;
    changes.push({file,before,after});
  }
  return changes;
}

export function installEditChecks(ctx, states, client, review) {
  ctx.on('tools/post-execute', async (exec,result,next) => {
    let decision = await next();
    const state = states.get(exec.agent);
    if (!state || !mutations.has(exec.name) || exec.host!==undefined || exec.parent!==undefined ||
        result.isError || exec.signal.aborted || decision.kind!=='accept' || decision.content!==undefined ||
        Object.hasOwn(decision,'value') || result.content?.length!==1 || result.content[0].type!=='text') return decision;
    if (client) decision = await diagnose(exec,result,state,decision);
    if (review && !exec.signal.aborted) {
      try { return await review(exec,result,decision); }
      catch { state.log('reviewSkipped'); }
    }
    return decision;
  });

  async function diagnose(exec,result,state,decision) {
    const start = performance.now();
    const record = (status,count=0,bytes=0) => state.log('editCheck',{status,count,bytes,ms:performance.now()-start});
    try {
      const index = client(state);
      if (!index || exec.definition!==ctx.tools.get(exec.name,exec.agent)) return decision;
      const changes = mutationChanges(index.root,exec.name,result.value);
      if (!changes?.length) return decision;
      const delta = await index.ask({kind:'edit',changes},{signal:exec.signal,timeout:editDeadline});
      if (!delta.text || exec.signal.aborted || client(state)!==index || performance.now()-start>editDeadline) {
        record(delta.error==='timeout' ? 'timeout' : delta.reason==='nothing-new' ? 'clean' : 'skipped');
        return decision;
      }
      const addition = '\n\n'+delta.text;
      const bytes = Buffer.byteLength(addition);
      if (bytes>514) return decision;
      if (process.env.DSH_PRO_TRACE==='1') {
        state.diagnostics ??= new Map();
        state.diagnostics.set(exec.callId,addition);
        if (state.diagnostics.size>32) state.diagnostics.delete(state.diagnostics.keys().next().value);
      }
      record('appended',delta.locations.length,bytes);
      return {...decision,content:[{...result.content[0],text:result.content[0].text+addition}]};
    } catch { record('skipped'); return decision; }
  }
}
