import { remoteRoot } from './remote-path.js';

const fail = code => { throw Object.assign(Error('Project chat unavailable'), {code}); };

// Each mounted project owns one reader. Mutations supersede polls but are
// never retried automatically (an interrupted response may have committed).
export function projectGroup(workspaceId, show, request=fetch) {
  const lifetime=new AbortController();
  let snapshot, tag, timer, reader, generation=0, writing=false;
  function publish(error) {
    if (!lifetime.signal.aborted) show({workspaceId,snapshot,error,pending:writing || (!snapshot && !error)});
  }
  async function act(input) {
    const read=input.action==='snapshot';
    if (lifetime.signal.aborted) fail('stale');
    if (writing) {
      if (read) return snapshot;
      fail('busy');
    }
    const current=++generation;
    clearTimeout(timer);
    reader?.abort();
    reader=read ? new AbortController() : undefined;
    writing=!read;
    if (!read || !snapshot) publish();
    const signals=[lifetime.signal,AbortSignal.timeout(15000)];
    if (reader) signals.push(reader.signal);
    let delay=5000;
    try {
      const response=await request(remoteRoot()+'orbit/group',{
        method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',
        referrerPolicy:'origin',signal:AbortSignal.any(signals),
        headers:{'Content-Type':'application/json','X-Orbit-Group':'1',...(read && tag ? {'If-None-Match':tag} : {})},
        body:JSON.stringify({...input,workspaceId}),
      });
      const result=response.status===204 ? snapshot : await response.json().catch(()=>null);
      if (current!==generation || lifetime.signal.aborted) fail('stale');
      if ([401,403].includes(response.status)) fail('forbidden');
      if (!response.ok) fail(result?.error??'unavailable');
      if (result?.workspaceId!==workspaceId || !Array.isArray(result.members) || !Array.isArray(result.messages)) fail('stale');
      snapshot=result;
      tag=read ? response.headers.get('etag') : null;
      writing=false;
      publish();
      delay=snapshot.busy ? 750 : 2400;
      return snapshot;
    } catch (error) {
      if (current===generation && !lifetime.signal.aborted) {
        writing=false;
        if (error.code==='forbidden' || error.code==='stale') snapshot=tag=undefined;
        publish(error);
      }
      throw error;
    } finally {
      if (current===generation && !lifetime.signal.aborted && !document.hidden)
        timer=setTimeout(refresh,delay);
    }
  }
  const refresh=()=>act({action:'snapshot'}).catch(()=>undefined);
  function visibility() {
    if (!document.hidden) refresh();
    else clearTimeout(timer);
  }
  function dispose() {
    clearTimeout(timer);
    lifetime.abort();
    snapshot=tag=undefined;
  }
  window.addEventListener('qc:roster-change',refresh,{signal:lifetime.signal});
  window.addEventListener('orbit:signout',()=>{ dispose(); show({}); },{signal:lifetime.signal});
  document.addEventListener('visibilitychange',visibility,{signal:lifetime.signal});
  return {dispose,act,refresh,workspaceId};
}

export function useProjectGroup(workspaceId,sessionCount) {
  const [view,set]=React.useState({});
  const ref=React.useRef(null);
  React.useLayoutEffect(()=>{
    set({});
    if (!workspaceId) return;
    const client=projectGroup(workspaceId,set);
    ref.current=client;
    client.refresh();
    return ()=>{ client.dispose(); ref.current=null; };
  },[workspaceId]);
  // An agent-created desk also emits a native workspace attachment.
  const previous=React.useRef();
  React.useEffect(()=>{
    if (workspaceId && previous.current?.id===workspaceId && previous.current.count!==sessionCount)
      ref.current?.refresh();
    previous.current={id:workspaceId,count:sessionCount};
  },[workspaceId,sessionCount]);
  const controls=React.useMemo(()=>({
    // A late model selection or form submission must never target the
    // workspace that replaced the one where the action began.
    refresh:()=>ref.current?.workspaceId===workspaceId ? ref.current?.refresh() : undefined,
    act:input=>ref.current?.workspaceId===workspaceId && ref.current ? ref.current.act(input) : Promise.reject(Error('Project closed')),
  }),[workspaceId]);
  return {...(workspaceId && view.workspaceId===workspaceId ? view : {pending:true}),...controls};
}
