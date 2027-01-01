import { Avatar, Glyph } from './studio-shared.jsx';
import { WorkspaceRail } from './editorial-rail.jsx';
import { GroupDock, MemberForm, groupAct, useAction } from './group-dock.jsx';
import { GroupDetails, useGroupDetails } from './group-details.jsx';
import { StudioDock } from './studio-dock.jsx';
import { ReviewPanel } from './review-panel.jsx';
import { memberModel, roster, rosterSummary } from './group-view.js';
import { compactModel } from './composer-model.js';

const views = { strip: 'Strip', expanded: 'Expanded', hidden: 'Hidden' };
const paths = {
  sidebar:'M4 4h16v16H4zM10 4v16',
  studio:'M12 2.5 21 7.4v9.2L12 21.5 3 16.6V7.4L12 2.5ZM3 7.4 12 12l9-4.6M12 12v9.5',
  people:'M2.5 20v-2a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4v2M13 7.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM16 4a3.5 3.5 0 0 1 0 7m2 3a4 4 0 0 1 3 4v2',
  details:'M3 4h18v16H3ZM15 4v16',
  hidden:'M3 3l18 18M10 5a10 10 0 0 1 11 7l-2 3M5 6Q3 8 2 12q6 10 15 5M9 9a4 4 0 0 0 6 6',
  strip:'M3 4h18v16H3zM3 10h18',
  expanded:'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  stop:'M6 6h12v12H6Z',
};
function Icon({name}) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill={name==='stop'?'currentColor':'none'}
    stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" aria-hidden="true">
    <path d={paths[name]}/>
  </svg>;
}

function MenuButton({open}) {
  return <button type="button" className="qc-nav-open" aria-label="Projects and agents" aria-haspopup="dialog"
    onClick={open}><Icon name="sidebar"/></button>;
}

function StudioPicker({mode,setMode,focusChat}) {
  const button=React.useRef(null), menu=React.useRef(null);
  const [open,toggle]=React.useState(false);
  React.useEffect(()=>{
    if (!open) return;
    const leave=e=>{ if (!menu.current?.contains(e.target)) toggle(false); };
    const key=e=>{
      if (e.key!=='Escape') return;
      e.stopPropagation();
      e.preventDefault();
      toggle(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown',leave);
    document.addEventListener('focusin',leave);
    document.addEventListener('keydown',key,true);
    return ()=>{
      document.removeEventListener('pointerdown',leave);
      document.removeEventListener('focusin',leave);
      document.removeEventListener('keydown',key,true);
    };
  },[open]);
  return <div className="qc-studio-choice" ref={menu}>
    <button type="button" ref={button} onClick={()=>toggle(!open)} title={'Live Studio · '+views[mode]}
      className="qc-picker-trigger" aria-label="Studio display" aria-expanded={open} data-shown={mode!=='hidden'}>
      <Icon name="studio"/><span>Studio</span><Glyph name="down"/>
    </button>
    {open && <div role="group" aria-label="Studio display" className="qc-studio-modes">
      {Object.entries(views).map(([key,title])=>
        <button type="button" key={key} aria-pressed={key===mode} onClick={()=>{
          toggle(false);setMode(key);button.current?.focus({preventScroll:true});
        }}>
          <Icon name={key}/>{title}{mode===key && <Glyph name="done"/>}
        </button>)}
      {focusChat && <button className="qc-focus-option" type="button" onClick={()=>{
        toggle(false);focusChat();button.current?.focus({preventScroll:true});
      }}><Icon name="expanded"/>Full screen chat</button>}
    </div>}
  </div>;
}

export function PrivateTools({studio}) {
  const shell=React.useContext(studio.shell);
  if (!shell) return null;
  const {mode,setMode,items,active}=shell;
  const own=items.filter(row=>row.id===active);
  return <div className="qc-studio qc-direct-actions">
    {studio.api.review && own.length===1 && <ReviewPanel sessionId={active} rows={own}/>}
    <StudioPicker mode={mode} setMode={setMode}/>
  </div>;
}

export function PrivateIdentity({shell,studio,id}) {
  const {group,items}=shell;
  const member=group.snapshot?.members.find(m=>m.sessionId===id);
  const native=studio.model(id);
  const model=member?.model?memberModel(group.snapshot.models,member):native;
  const person=member?.handle ?? items.find(row=>row.id===id)?.handle;
  return <>
    {person && <b className="qc-direct-handle" data-qc-handle={person}>@{person}</b>}
    {model && model!=='Model unavailable' && <span className="qc-direct-model" title={model}>{compactModel(model)}</span>}
  </>;
}

export function PrivateMenu({shell}) {
  return shell && <MenuButton open={shell.openDrawer}/>;
}

function GroupHeader({shell,ready,chosen,show,showAgents,details,canCreate,showMember}) {
  const {items,mode,setMode,group,openDrawer,focusChat,focused}=shell;
  const snapshot=group.snapshot;
  const entries=roster(snapshot?.members??[],items);
  const count=items.reduce((sum,row)=>sum+(row.minions?.length??0),0);
  const active=entries.filter(e=>e.state==='running').length;
  const waiting=items.filter(r=>r.pending).length;
  const summary=rosterSummary(entries);
  const lead=entries.find(e=>e.member.sessionId===snapshot?.leadSessionId)?.member;
  const leadAction=useAction(groupAct(group),'Could not change the lead agent.');
  const stop=useAction(groupAct(group),'Could not stop the group.');
  const latest=snapshot?.messages.at(-1)?.seq;
  const seen=React.useRef(latest);
  React.useEffect(()=>{ if(mode!=='expanded'||seen.current==null) seen.current=latest; },[latest,mode]);
  const unread=mode==='expanded'?snapshot?.messages.filter(m=>m.seq>seen.current && ['agent','handoff'].includes(m.kind)).length:0;
  const sizeLabel=focused?'Exit full screen':mode==='expanded'?'Back to chat':'Full screen group chat';
  return <>
    <header className="qc-editorial-head qc-group-bar">
      <MenuButton open={openDrawer}/>
      <button type="button" className="qc-switch" onClick={()=>show('projects')} disabled={!ready}
        aria-label={'Switch project · '+(chosen?.title||'Projects')} aria-haspopup="dialog">
        <span>Group Chat</span><Glyph name="down"/>
        <span className="qc-title oc-sr"><strong>{chosen?.title}</strong></span>
      </button>
      <button type="button" className="qc-people" onClick={showAgents} title={summary}
        aria-label={'View all agents · '+summary} aria-haspopup="dialog">
        <span className="qc-faces">
          {entries.slice(0,3).map(({member,state,index})=><Avatar key={member.sessionId} id={member.sessionId} state={state} seat={index}/>)}
          {!entries.length && <Icon name="people"/>}
        </span>
        <span className="qc-presence" data-active={active>0} data-waiting={waiting>0}>
          {waiting ? waiting+' waiting' : active ? active+' active' : entries.length+(entries.length===1?' agent':' agents')}
          {count>0 && ' · '+count+(count===1?' minion':' minions')}
        </span>
      </button>
      {lead && <label className="qc-group-lead" title={'Lead · @'+lead.handle}>
        <Glyph name="crown"/><span>@{lead.handle}</span><Glyph name="down"/>
        <select name="lead" aria-label="Lead agent" value={lead.sessionId}
          disabled={group.pending || leadAction.busy || entries.length<2}
          onChange={e=>leadAction.run({action:'lead',sessionId:e.currentTarget.value,routing:snapshot.routing})}>
          {entries.map(({member})=><option key={member.sessionId} value={member.sessionId}>@{member.handle}</option>)}
        </select>
      </label>}
      <div className="qc-head-actions">
        {snapshot?.busy && <button type="button" className="qc-group-stop" disabled={stop.busy}
          onClick={()=>stop.run({action:'stop'})} aria-label="Stop all" title="Stop all"><Icon name="stop"/><span>Stop all</span></button>}
        {canCreate && snapshot && !entries.length && <button type="button" className="qc-head-add"
          aria-label="Add teammate" onClick={()=>showMember(null)}><Glyph name="add"/></button>}
        {!focused && <StudioPicker mode={mode} setMode={setMode} focusChat={mode!=='expanded'?focusChat:null}/>}
        <button type="button" className="qc-details-toggle" aria-label="Group details" aria-expanded={details.open} aria-controls={details.open?details.id:undefined}
          title="Group details" onClick={details.toggle}><Icon name="details"/><span>Details</span></button>
        <button type="button" className="qc-group-size" aria-pressed={focused} title={sizeLabel}
          aria-label={sizeLabel} onClick={()=>mode==='expanded'?setMode('strip'):focusChat()}>
          <Glyph name={mode==='expanded'||focused?'restore':'expand'}/>
          {unread>0 && <b className="qc-group-unread" role="status">{unread}</b>}
        </button>
        <button type="button" className="qc-room-menu" title="Room settings" aria-label="Room settings" aria-haspopup="dialog" onClick={()=>show('settings')}><Glyph name="more"/></button>
      </div>
    </header>
    {(leadAction.error||stop.error) && <p className="qc-head-error" role="alert">{leadAction.error||stop.error}</p>}
  </>;
}

// Cross-highlight only public handles from the current snapshot, never message content.
function useHighlight(root, members) {
  React.useEffect(()=>{
    const node=root.current;
    if (!node || !members?.length) return;
    const handles=new Map(members.map(m=>[m.sessionId,m.handle]));
    const marked=new Set();
    function clear() {
      for (const el of marked) el.removeAttribute('data-peer-highlight');
      marked.clear();
    }
    function point(event) {
      const target=event.target.closest?.('[data-qc-handle],.qc-group-member,.qc-group-mention');
      if (!target) {clear();return;}
      const who=el=>el.dataset.qcHandle || handles.get(el.dataset.sessionId) ||
        (el.matches('.qc-group-mention') ? el.textContent.trim().replace(/^@/,'') : '');
      const handle=who(target);
      if (!handle || marked.has(target)) return;
      clear();
      for (const el of node.querySelectorAll('[data-qc-handle],.qc-group-member,.qc-group-mention')) {
        if (who(el)!==handle) continue;
        el.setAttribute('data-peer-highlight','');
        marked.add(el);
      }
    }
    node.addEventListener('pointerover',point);
    node.addEventListener('focusin',point);
    node.addEventListener('focusout',clear);
    node.addEventListener('pointerleave',clear);
    return ()=>{
      node.removeEventListener('pointerover',point);
      node.removeEventListener('focusin',point);
      node.removeEventListener('focusout',clear);
      node.removeEventListener('pointerleave',clear);
      clear();
    };
  },[root,members]);
}

export function EditorialShell({ctx,studio,projects,chosen,stats,items,group,enter,choose,mayAdd,canCreate,show,showAgents,
  nav,active,thread,panel,panelId,ready,groups,view,style,showMinions,start,paused,dialog,close,mode,setMode:saveMode,host,permission}) {
  const key=chosen?.workspaceId;
  const [focused,focus]=React.useState(false);
  const setMode=React.useCallback(value=>{focus(false);saveMode(value);},[saveMode]);
  const [drawer,toggleDrawer]=React.useState(false);
  const [mention,insert]=React.useState(()=>studio.addressed);
  const details=useGroupDetails(key);
  const direct=!!thread;
  const openDrawer=()=>toggleDrawer(true);
  const closeDrawer=()=>toggleDrawer(false);
  const showMember=member=>show({form:true,member,key});
  const back=()=>studio.room(active,key);
  const shell={ctx,studio,group,active,items,mode,setMode,openDrawer,focused,focusChat:()=>focus(value=>!value)};
  const expanded=mode==='expanded';
  useHighlight(host,group.snapshot?.members);
  React.useLayoutEffect(()=>{
    studio.addressed=undefined;
    if (!(expanded || focused) || panel) return;
    const escape=e=>{
      if (e.key!=='Escape'||e.defaultPrevented||e.isComposing||document.querySelector('dialog:modal, :popover-open')) return;
      e.preventDefault();
      if (focused) focus(false); else setMode('strip');
    };
    document.addEventListener('keydown',escape);
    return ()=>document.removeEventListener('keydown',escape);
  },[expanded,focused,panel,setMode,studio]);
  function address(handle) {
    const member=group.snapshot?.members.find(m=>m.handle===handle);
    if (!member) return;
    const next={handle,workspaceId:key,nonce:performance.now()};
    if (expanded) setMode('strip');
    if (direct) {
      studio.addressed=next;
      back();
    } else insert(next);
  }
  const dock=ready && !panel && <StudioDock key={key} ctx={ctx} studio={studio} style={style} view={view}
    mode={focused?'hidden':mode} setMode={setMode} showStyles={chosen?()=>show('styles'):undefined}
    items={items} current={active} enter={enter} showAgents={showAgents} showMinions={showMinions}
    onEmpty={canCreate?()=>group.snapshot?showMember(null):start():undefined} mention={address}/>;
  const route=wid=>{closeDrawer();choose(wid);};
  const controls=<WorkspaceRail ctx={ctx} studio={studio} projects={projects} chosen={chosen} stats={stats}
    items={items} group={group} enter={enter} choose={route} mayAdd={mayAdd} canCreate={canCreate}
    showNew={()=>show('new')} showAgents={showAgents} showMember={showMember} nav={nav}
    quick={studio.api.palette} active={panel?undefined:active} direct={direct||!!panel} back={back} drawer={drawer} closeDrawer={closeDrawer}/>;
  const panelState={...details,open:details.open&&!focused&&!expanded,toggle:event=>{
    if (expanded) setMode('strip');
    if (focused) focus(false);
    if (!(expanded||focused)||!details.open) details.toggle(event);
  }};
  return <studio.shell.Provider value={shell}>
    {ready && <div className="qc-studio qc-rail-seat" data-still={paused}>{controls}</div>}
    {panel ? (
      <div className="qc-subview">
        <div className="qc-studio qc-panel-return">
          <MenuButton open={openDrawer}/>
          <button type="button" onClick={back}><Glyph name="prev"/>Group Chat</button>
          <i/><strong>{panelId==='orbit-agents'?'Agents Board':panelId==='plugins'?'Plugins & MCP':'Schedules'}</strong>
          <button type="button" aria-label="Quick switch" onClick={studio.api.palette}><Glyph name="search"/></button>
        </div>
        <div className="qc-subview-body">{panel}</div>
      </div>
    ) : direct ? thread(<div className="qc-studio qc-workspace qc-thread-studio" data-still={paused}>{dock}</div>) : (
      <div className="qc-studio qc-workspace qc-primary-chat" data-still={paused} data-chat-focus={focused||undefined}>
        <GroupHeader key={key} {...{shell,ready,chosen,show,showAgents,canCreate,showMember}} details={panelState}/>
        {dock}
        {groups ? <GroupDock {...{ctx,studio,items,group,enter,showAgents,canCreate,showMember,permission}} workspaceId={key}
          home={false} mention={mention?.workspaceId===key?mention:null} onStudio={()=>setMode('expanded')} onDetails={panelState.toggle}/>
        : <div className="qc-welcome-state" role="status">
            <h2>{!ready?'Connecting to your workspace…':chosen?'Group chat unavailable':'Open a project to start'}</h2>
            {ready && chosen && <button type="button" onClick={start} disabled={!canCreate}>Open private chat</button>}
            {ready && mayAdd && <button type="button" className="qc-primary" onClick={()=>show('new')}><Glyph name="add"/>New project</button>}
          </div>}
      </div>
    )}
    {direct && <div className="qc-thread-track"/>}
    {!panel && !direct && ready &&
      <GroupDetails {...{ctx,studio,group,items,chosen,enter}} details={panelState}/>}
    {dialog?.form && dialog.key===key && group.snapshot && <div className="qc-studio qc-modal-seat">
      <MemberForm key={dialog.member?.sessionId??'new'} member={dialog.member} members={group.snapshot.members}
        models={group.snapshot.models} act={groupAct(group)} close={close}/>
    </div>}
  </studio.shell.Provider>;
}
