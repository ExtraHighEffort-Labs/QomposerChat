import { activity, batches } from './activity.js';
export { advance } from './activity.js';

export function Summary({state,elapsed,fallback}) {
  const {text,check,tone,verification,checkpoints=[]}=activity(state);
  // The native localized "completed in" label expects duration parts
  // immediately after it, including on handoffs without a tool summary.
  if(!text&&!check&&!verification&&!checkpoints.length)
    return elapsed?.length ? <span>{fallback}<span className="oc-duration">{elapsed.map(part=>part.text).join('')}</span></span> : fallback;
  return <span className="oc-summary">
    {text&&<span>{text}</span>}
    {verification&&<span data-test-outcome={verification.tone}>{verification.text}</span>}
    {check&&<span data-test-outcome={tone}>{check}</span>}
    {!!checkpoints.length&&<span className="oc-checkpoints">
      {checkpoints.length===1?'Checkpoint':checkpoints.length+' checkpoints'}
      {checkpoints.map(id=><code key={id}>{id}</code>)}
    </span>}
    {elapsed&&<span className="oc-duration">{elapsed.map(part=>part.text).join('')}</span>}
  </span>;
}

export function live(useChatNode,anchor){
  const number=useChatNode(anchor??'',node=>node?.location?.turn?.turn);
  const state=useChatNode(number===undefined?'':'12:turn-process'+number,node=>node?.data?.orbit);
  return activity(state).live;
}

// A disclosure contains the original tool cards. No output is re-rendered from
// a command string, and a failed or pending call always keeps its own row.
export function group(members,store,render) {
  const blocks=members.map(member=>{
    const node=store.get(member.key);
    const block=node?.data?.root;
    if(node?.kind!=='tool-call'||node.visibility==='hidden'||block?.kind!=='tool-result')return null;
    return {name:block.name,failed:block.isError,turn:node.location?.turn?.turn};
  });
  const groups=batches(blocks);
  if(!groups.length)return members.map(render);
  const rows=[];
  let cursor=0;
  for(const {start,end} of groups){
    for(;cursor<start;cursor++)rows.push(render(members[cursor]));
    const calls=blocks.slice(start,end).map(block=>({...block,done:true}));
    rows.push(<details key={'inspection-'+members[start].key} className="oc-inspection">
      <summary>{activity({calls}).text}</summary>
      {members.slice(start,end).map(render)}
    </details>);
    cursor=end;
  }
  return rows.concat(members.slice(cursor).map(render));
}
