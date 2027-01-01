import { matches, sessionIndex, showActivity, states, timeLabel } from './sessions.js';
import { quickSwitchCommands } from './quick-switch.js';
import { AgentInbox, AgentAlerts } from './agent-inbox.jsx';
import { Delegation } from './delegation.jsx';
import { agentBoard } from './agent-board.js';
import { InstallApp, mountInstallPrompt } from './install-app.jsx';
import { RemoteConnection } from './remote-connection.js';
import { RemotePanel } from './remote-panel.jsx';
import { PreviousDevices } from './previous-devices.jsx';
import { PerformancePanel } from './performance-panel.jsx';
import { ReviewPanel } from './review-panel.jsx';
import { ProjectChecks } from './project-checks.jsx';
import { TeamPanel } from './team-panel.jsx';
import { ComparePanel } from './compare-panel.jsx';
import { registerBranches } from './branches.jsx';
import { AgentGroup } from './agent-group.jsx';
import { registerStudio } from './studio.jsx';
import { registerThreadDetails } from './thread-details.jsx';
import { SessionRow } from './session-actions.jsx';

const icons = {
  agents:'M9 3h6m-3 0v4M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm3 5v2m8-2v2m-7 3h6',
  folder:'M3 7V5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18',
  terminal:'M4 4h16a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 4 4Zm3 5 3 3-3 3m6 0h4',
  command:'M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3Z',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  chat:'M21 12a9 9 0 0 1-9 9 10 10 0 0 1-4-.9L3 21l1-5a9 9 0 1 1 17-4Z',
  pin:'m15 3 6 6m-2-2-5 7v3l-1 1-7-7 1-1h3l7-5M3 21l6.5-6.5',
  plus:'M5 12h14M12 5v14', right:'m9 6 6 6-6 6', back:'M20 12H4m6 6-6-6 6-6',
  branch:'M5 4v9a4 4 0 0 0 4 4h10m-4-4 4 4-4 4',
  updown:'m8 9 4-4 4 4M8 15l4 4 4-4', enter:'M20 5v6a3 3 0 0 1-3 3H5m4-4-4 4 4 4',
  check:'m5 12 4 4L19 6', warn:'M12 7v6m0 3v.5M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
};
function Icon({name,size=17}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>;
}
function useStore(store) {
  const subscribe=React.useCallback(listener=>store.subscribe(listener),[store]);
  return React.useSyncExternalStore(subscribe,()=>store.getSnapshot());
}
function useIndex(ctx,includeSources=false) {
  const list=useStore(ctx.sessions.list), spaces=useStore(ctx.workspaces.list);
  const statuses=useStore(ctx.uiSession.sessionStatus);
  const rows=React.useMemo(()=>{
    const named=globalThis.document?.querySelector('meta[name="orbit-group"]')
      ? new Set(list.ids.filter(id=>list.byId[id]?.blank && list.byId[id].title)) : undefined;
    return sessionIndex(list,spaces,statuses,named);
  },[list,spaces,statuses]);
  const sources=React.useMemo(()=>includeSources ? sessionIndex(list,spaces,statuses,true) : rows,
    [list,spaces,statuses,includeSources,rows]);
  return {rows,sources,spaces,ready:list.phase==='ready'};
}

function Status({row,compact=false}) {
  const icon=row.pending || row.state==='failed'?'warn':row.state==='complete'?'check':null;
  return <span data-state={row.state} className="oc-state" title={states[row.state]}>
    {icon?<Icon name={icon} size={15}/>:<i aria-hidden="true"/>}
    <span className={compact?'oc-sr':undefined}>{states[row.state]}</span>
  </span>;
}

function TeamLauncher({ctx,api,rows,ready}) {
  const state=useStore(api.tasks);
  const connected=useHostConnection(ctx);
  return <TeamPanel rows={rows} api={api} ready={ready && connected} attention={state.ready && state.team}/>;
}

function useHostConnection(ctx) {
  const state=ctx.get('connection')?.state;
  return React.useSyncExternalStore(React.useCallback(notify=>state?.subscribe(notify) ?? (()=>{}),[state]),
    ()=>!state || state.getSnapshot()==='connected');
}

function CompareLauncher({ctx,api,rows,ready}) {
  const connected=useHostConnection(ctx);
  // Forget pending consent on disconnect, even if the session index stays cached.
  return <ComparePanel rows={rows} api={api} ready={ready && connected}/>;
}

function DelegatedTasks({ctx,api,rows,ready}) {
  const state=useStore(api.tasks);
  const connected=useHostConnection(ctx);
  React.useEffect(()=>{api.tasks.refresh()},[api]);
  return <>
    <AgentInbox api={api} rows={rows} ready={ready} runs={state.runs} team={state.ready&&state.team}/>
    <Delegation {...state} rows={rows} api={api} ready={ready&&state.ready&&connected}
      start={api.tasks.start} cancel={api.tasks.cancel}/>
  </>;
}

function ObserveAgents({ctx,api}) {
  const {rows,ready}=useIndex(ctx);
  const state=useStore(api.tasks);
  const transport=ctx.get('connection')?.state;
  React.useEffect(()=>{if(ready)return api.tasks.connect(transport)},[api,ready,transport]);
  return <AgentAlerts api={api} rows={rows} ready={ready&&state.ready} runs={state.runs}/>;
}

// A calm explanation for each empty filter. A search always gets its own.
const quiet = {
  all:['No sessions yet','Start a conversation to see its activity here.'],
  waiting:['Nothing needs you','Questions, approvals and plans appear here when an agent asks.'],
  active:['Nothing is running','Agents appear here while they work.'],
  review:['Nothing to review','Completed and failed turns collect here.'],
  recent:['No recent sessions','Idle conversations appear here.'],
};

function Agents({ctx,api,canCreate}) {
  const index=useIndex(ctx,api.profiles);
  // The first workspace snapshot supplies the archive flags. Later reconnects
  // keep that baseline even while the workspace transport is loading.
  const pending=index.spaces.phase==='pending';
  const failed=pending&&index.spaces.state==='error';
  // Keep drafts in the current tab. Retry without login parameters or a referrer.
  const reload=failed&&typeof window!=='undefined'&&!('dshDesktop' in window)&&!window.__DSH_TRANSPORT__&&
    /^https?:$/.test(window.location?.protocol)&&window.location.origin+window.location.pathname;
  const rows=pending?[]:index.rows, sources=pending?rows:index.sources;
  // Missing archive flags block session selection. Existing runs still
  // need cancellation and approval controls when their host is connected.
  const ready=index.ready&&!pending;
  const [query,setQuery]=React.useState(''), [filter,setFilter]=React.useState('all');
  const [now,setNow]=React.useState(Date.now);
  const timeFormats={}; // Pick up the current locale and time zone on each render.
  React.useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),60000);return()=>clearInterval(id)},[]);
  const groups=[
    ['waiting','Needs you',rows.filter(r=>r.pending)],
    ['active','Running',rows.filter(r=>r.state==='running')],
    ['review','Review',rows.filter(r=>r.state==='complete'||r.state==='failed')],
    ['recent','Recent',rows.filter(r=>r.state==='idle'||r.state==='unknown')],
  ];
  const visible = groups.filter(([id])=>filter==='all'||id===filter).map(([id,name,items])=>[id,name,
    !query.trim()?items:items.filter(row=>matches([row.title,row.project?.title,row.parent,states[row.state]].join(' '),query))]);
  const count=visible.reduce((n,[,,items])=>n+items.length,0);
  const waiting=groups[0][2].length, running=groups[1][2].length;
  const side=!!(api.tasks&&canCreate);
  const [emptyTitle,emptyHint]=query.trim() ? ['No matching sessions','Try another title, project or status.'] : quiet[rows.length?filter:'all'];
  return <main className="oc-agents" aria-label="Agents">
    <div className="oc-board">
      <header className="oc-board-heading">
        <div className="oc-board-title">
          <h1>Agents</h1>
          {ready&&<p>{waiting ? waiting+(waiting===1?' session needs you':' sessions need you')+(running?' · '+running+' running':'')
            : running ? running+' running · Nothing is waiting on you' : 'Nothing is waiting on you'}</p>}
        </div>
        <div className="oc-bar">
          <button type="button" onClick={api.back}><Icon name="back" size={15}/> Back to chat</button>
          <button type="button" className="oc-launch" onClick={api.create} disabled={!index.ready||!canCreate}><Icon name="plus" size={15}/> New session</button>
        </div>
        <div className="oc-board-tools" role="group" aria-label="Developer views">
          {api.teams&&api.tasks&&canCreate&&<TeamLauncher ctx={ctx} rows={sources} api={api} ready={index.ready}/>}
          {api.compare&&canCreate&&<CompareLauncher ctx={ctx} rows={rows} api={api} ready={index.ready}/>}
          {api.review&&<ReviewPanel rows={rows}/>}
          {api.checks&&<ProjectChecks rows={rows}/>}
          {api.performance&&<PerformancePanel/>}
        </div>
      </header>
      <div className="oc-board-grid" data-side={side}>
        {side&&<aside className="oc-board-side" aria-label="Inbox and delegated tasks">
          <DelegatedTasks ctx={ctx} api={api} rows={sources} ready={index.ready}/>
        </aside>}
        <section className="oc-board-list" aria-label="Sessions">
          <div className="oc-list-head">
            <div className="oc-filters oc-segments" role="group" aria-label="Filter by activity">
              {[['all','All',rows],...groups].map(([id,name,items])=><button type="button" key={id} aria-pressed={filter===id}
                data-filter={id} data-empty={!items.length} onClick={()=>setFilter(id)}>{name}<span>{items.length}</span></button>)}
            </div>
            <label className="oc-find"><Icon name="search" size={15}/><input type="search" aria-label="Filter agents" placeholder={filter==='all'?'Search all agents and projects':'Find a project or agent'} value={query} onChange={e=>setQuery(e.target.value)}/></label>
          </div>
          {failed?<p className="oc-board-state">
            <span role="alert">Couldn’t load projects.</span>{' '}
            {reload&&<a href={reload} target="_blank" rel="noopener noreferrer">Reload in a new tab</a>}
          </p>:!ready&&<p className="oc-board-state" role="status">{pending?'Loading projects…':'Waiting for the host to reconnect…'}</p>}
          {ready&&!count&&<div className="oc-empty">
            <Icon name={query.trim()?'search':rows.length&&filter==='waiting'?'check':'agents'} size={20}/>
            <strong>{emptyTitle}</strong><p>{emptyHint}</p>
            {rows.length ? <button type="button" onClick={()=>{setFilter('all');setQuery('')}}>Show all sessions</button>
              : canCreate&&<button type="button" onClick={api.create}><Icon name="plus" size={15}/>Start a session</button>}
          </div>}
          {visible.filter(([,,items])=>items.length).map(([id,name,items],index,groups)=>
          <AgentGroup key={id} scope={filter+':'+query} ready={ready} name={name} items={items} last={index===groups.length-1}>
            {(row,timeFormats,onFocus)=><SessionRow ctx={ctx} row={row} key={row.id} className="oc-agent" data-pending={row.pending} onFocus={onFocus} disabled={!row.canOpen} onClick={()=>api.open(row)}
              aria-label={(row.pending?'Respond to ':'Open ')+row.title+' · '+(row.project?.title??'Other')+' · '+states[row.state]}>
              <span className="oc-badge" data-state={row.state}><Icon name={row.parent?'branch':'agents'} size={16}/></span>
              <span className="oc-main"><strong>{row.title}</strong>
                <small><Icon name="folder" size={12}/>{row.project?.title??'Other'}{row.parent&&<span> / {row.parent}</span>}</small>
              </span>
              <Status row={row}/>
              <span className="oc-time">{timeLabel(row.updated,now,timeFormats)}</span>
              <span className="oc-next" data-action={row.canOpen?(row.pending?'respond':id==='review'?'review':'open'):'none'}>
                {row.canOpen?(row.pending?'Respond':id==='review'?'Review':'Open'):'Unavailable'}<Icon name="right" size={13}/></span>
            </SessionRow>}
          </AgentGroup>)}
        </section>
      </div>
    </div>
  </main>;
}

const apple = /Mac|iP(?:hone|ad|od)/.test(globalThis.navigator?.platform ?? '');
const shortcut = apple ? '⌘K' : 'Ctrl K';

// Match the typed letter on Latin layouts such as Dvorak. Other scripts have
// no K of their own, so use its physical key there.
function isQuickSwitch(event) {
  if(event.isComposing || event.altKey || event.shiftKey || event.ctrlKey===event.metaKey) return false;
  return /^[a-z]$/i.test(event.key) ? event.key.toLowerCase()==='k' : event.code==='KeyK';
}

function Palette({ctx,api,canCreate}) {
  const [visible,setVisible]=React.useState(false);
  React.useEffect(()=>{
    const show=()=>setVisible(true);
    api.events.addEventListener('show',show);
    return ()=>api.events.removeEventListener('show',show);
  },[api]);
  return visible?<QuickSwitch ctx={ctx} api={api} canCreate={canCreate} dismiss={()=>setVisible(false)}/>:null;
}

function QuickSwitch({ctx,api,canCreate,dismiss}) {
  const {rows,spaces,ready}=useIndex(ctx);
  const dialog=React.useRef(null), input=React.useRef(null);
  const [query,setQuery]=React.useState(''),[index,setIndex]=React.useState(0);
  const id=React.useId();
  const failed=spaces.phase==='pending' && spaces.state==='error';
  const page=globalThis.window;
  // Keep unsent drafts and attachments in this tab. Never copy sign-in parameters.
  const retry=failed && page && !('dshDesktop' in page) && !page.__DSH_TRANSPORT__ && /^https?:$/.test(page.location?.protocol)
    ? page.location.origin+page.location.pathname : null;
  React.useLayoutEffect(()=>{
    dialog.current.showModal();
    input.current.focus();
  },[]);
  const commands=React.useMemo(()=>quickSwitchCommands({rows,spaces,ready,canCreate,query,api}),
    [rows,spaces,ready,canCreate,query,api]);
  const content=React.useMemo(()=>commands.map(item=><>
    <Icon name={item.icon}/><span>{item.title}</span>{item.row&&showActivity(item.row)&&<Status row={item.row} compact/>}<small>{item.hint}</small>
  </>),[commands]);
  const sections=React.useMemo(()=>{
    const result=[];
    commands.forEach(({row,hint},i)=>{
      const name=row?(row.pinned?'Pinned':'Sessions'):hint==='Project'?'Projects':'Actions';
      if(result.at(-1)?.name===name) result.at(-1).items.push(i);
      else result.push({name,items:[i]});
    });
    return result;
  },[commands]);
  const selected=Math.min(index,commands.length-1);
  React.useEffect(()=>{dialog.current.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})},[selected,query]);
  function choose(item) {if(item){dialog.current.close();item.run()}}
  function key(e) {
    if(e.isComposing||e.nativeEvent?.isComposing||!commands.length)return;
    if(e.key==='Enter') { e.preventDefault();choose(commands[selected]); }
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();setIndex((selected+(e.key==='ArrowDown'?1:-1)+commands.length)%commands.length);
    }
  }
  // Repeating the shortcut closes the palette instead of reaching the browser.
  function toggle(e) {
    if(!isQuickSwitch(e.nativeEvent))return;
    e.preventDefault();
    if(!e.repeat)dialog.current.close();
  }
  return <dialog className="oc-palette" ref={dialog} aria-label="Quick switch" closedby="any" onClose={dismiss} onKeyDown={toggle}>
    <div className="oc-prompt"><Icon name="search" size={18}/>
      <input type="text" ref={input} role="combobox" aria-label="Search projects and sessions" placeholder="Search projects and sessions…"
        aria-describedby={failed?id+'-error':undefined}
        aria-autocomplete="list" aria-expanded={commands.length>0} aria-controls={id} aria-activedescendant={selected>=0?id+selected:undefined}
        autoComplete="off" spellCheck={false}
        value={query} onKeyDown={key} onChange={event=>{setQuery(event.target.value);setIndex(0)}}/>
      <form method="dialog"><button aria-label="Close quick switch">Esc</button></form>
    </div>
    <div role="listbox" id={id} aria-label="Quick switch results" className="oc-options">
      {sections.map(({name,items})=><div key={name} role="group" aria-label={name}>
        <div className="oc-options-label" aria-hidden="true">{name}</div>
        {items.map(i=><div key={i} role="option" id={id+i} aria-selected={i===selected} onClick={()=>choose(commands[i])}
          onPointerMove={e=>{if(i!==selected&&(e.movementX||e.movementY))setIndex(i)}}>
          {content[i]}
        </div>)}
      </div>)}
    </div>
    {failed?<p>
      <span id={id+'-error'} role="alert">Couldn’t load projects.</span>
      {retry&&<> <a href={retry} target="_blank" rel="noopener noreferrer">Reload in a new tab</a></>}
    </p>:!commands.length ? <p role="status">No matching projects or sessions</p>
      : spaces.phase==='pending'&&<p role="status">Loading projects…</p>}
    <footer className="oc-palette-keys" aria-hidden="true">
      <span><kbd><Icon name="updown" size={12}/></kbd>Move</span>
      <span><kbd><Icon name="enter" size={12}/></kbd>Open</span>
      <span><kbd>{shortcut}</kbd>Close</span>
    </footer>
  </dialog>;
}

function QuickAccess({ctx,api,wide}) {
  const [section,setSection]=React.useState('');
  const {rows}=useIndex(ctx);
  const pins=rows.filter(r=>r.pinned&&!r.parent);
  const recent=rows.filter(r=>!r.parent).slice(0,12);
  const selected=section==='Pinned'?pins:recent;
  const waiting=rows.filter(r=>r.pending).length;
  return <div className="oc-quick" data-wide={wide}>
    <button type="button" className="oc-switch" onClick={api.palette} aria-label="Quick switch" title={'Quick switch ('+(apple?'⌘K':'Ctrl+K')+')'} aria-keyshortcuts="Control+k Meta+k">
      <Icon name="command"/>{wide&&<>Quick switch<kbd>{shortcut}</kbd></>}
    </button>
    {wide&&<div className="oc-links">{['Pinned','Recent'].map(item=><button type="button" key={item} aria-expanded={section===item}
      onClick={()=>setSection(section===item?'':item)}><Icon name={item==='Pinned'?'pin':'chat'} size={14}/>{item}</button>)}</div>}
    {wide&&section&&<div className="oc-shortlist">
      {!selected.length&&<small>{section==='Pinned'?'Pin a session from its menu.':'No recent conversations.'}</small>}
      {selected.map(row=><button type="button" key={row.id} disabled={!row.canOpen} onClick={()=>api.open(row)}><span className="oc-main"><strong>{row.title}</strong><small>{row.project?.title??'Other'}</small></span><Status row={row} compact/></button>)}
    </div>}
    {waiting>0&&wide&&<button type="button" className="oc-attention" onClick={api.board}>{waiting} {waiting===1?'session needs':'sessions need'} input <Icon name="right"/></button>}
  </div>;
}

function ToolButtons({right,sessionId}) {
  function open(kind,event){
    const target=right.commandTarget(event.currentTarget);
    if(target?.sessionId===sessionId)right.openTabFromTarget(kind,target);
  }
  return <div className="oc-tools">
    {['files','terminal'].map(kind=><button key={kind} type="button" title={kind==='files'?'Workspace files':'New terminal'}
      aria-label={kind==='files'?'Workspace files':'New terminal'} onClick={event=>open(kind,event)}>
      <Icon name={kind==='files'?'folder':'terminal'} size={18}/>
    </button>)}
  </div>;
}

function ConnectionStatus({ctx}) {
  const list=useStore(ctx.sessions.list);
  return <RemoteConnection ctx={ctx} ready={list.phase==='ready'}/>;
}

function remoteControls(ctx) {
  if (!document.querySelector('meta[name="orbit-remote"][content="on"]') || 'dshDesktop' in window) return;
  ctx.effect(()=>mountInstallPrompt());
  ctx.inject(['connection'],scope=>scope.slots.inject('shell.overlay',()=>scope.slots.register({
    name:'shell.overlay',id:'orbit.connection',
  },()=> <ConnectionStatus ctx={scope}/>)));
  ctx.slots.inject('settings.general.group.updates.item',()=>ctx.slots.register({
    name:'settings.general.group.updates.item',id:'orbit.server',order:102,
  },()=> <>
    <RemotePanel/>
    <section className="oc-release">
      <div className="oc-release-row">
        <h3>Devices and installation</h3>
        <button type="button" onClick={()=>ctx.get('settingsNavigation')?.open({section:'remote-connection'})}>
          Manage devices
        </button>
      </div>
      <InstallApp/>
    </section>
  </>));
  ctx.inject(['remote:deviceHub'],scope=>scope.slots.inject('settings.remoteConnection.extensions',
    ()=>scope.slots.register({name:'settings.remoteConnection.extensions',id:'orbit.previous',order:10},
      ()=> <PreviousDevices ctx={scope}/>)));
}

// Share the host's own session navigation and slot lifecycle. No separate
// connection, history reader, approval handler, or durable UI store.
export function register(ctx,navigation,Browser) {
  remoteControls(ctx);
  const branches=registerBranches(ctx,navigation);
  const panel='orbit-agents';
  const events=new EventTarget();
  const api={
    branches,
    events,
    tasks:document.querySelector('meta[name="orbit-agents"][content="on"]') ? agentBoard() : undefined,
    teams:!!document.querySelector('meta[name="orbit-teams"][content="on"]'),
    compare:!!document.querySelector('meta[name="orbit-compare"][content="on"]'),
    profiles:!!document.querySelector('meta[name="orbit-profiles"][content="on"]'),
    performance:!!document.querySelector('meta[name="orbit-performance"][content="on"]'),
    review:!!document.querySelector('meta[name="orbit-review"][content="on"]'),
    checks:!!document.querySelector('meta[name="orbit-test-setup"][content="on"]'),
    palette:()=>events.dispatchEvent(new Event('show')),
    board:()=>ctx.layout.selectPanel(panel),
    back:()=>ctx.layout.selectPanel(null),
    create:()=>navigation.startSession(),
    createIn:workspaceId=>navigation.startSession(workspaceId),
    open:row=>{
      if(ctx.sessions.list.getSnapshot().phase!=='ready'||!row.canOpen)return;
      navigation.openSession(row.address);
    },
  };
  registerThreadDetails(ctx,api);
  registerStudio(ctx,api,navigation);
  ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:panel},({useRemoteAccess})=> <Agents ctx={ctx} api={api} canCreate={useRemoteAccess("session/create")}/>));
  ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({
    name:'sidebar.panellist',id:panel,order:-10,label:()=>'Agents',
  },()=> <Icon name="agents" size={18}/>));
  ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'orbit.palette'},({useRemoteAccess})=> <Palette ctx={ctx} api={api} canCreate={useRemoteAccess("session/create")}/>));
  if(api.tasks) ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'orbit.alerts'},
    ({useRemoteAccess})=>useRemoteAccess('session/create')?<ObserveAgents ctx={ctx} api={api}/>:null));
  ctx.inject(['sidebarRight'],scope=>scope.slots.inject('conversation.session.header.utilities',()=>scope.slots.register({
    name:'conversation.session.header.utilities',id:'orbit.tools',order:-20,
    inject:sessionId=>({sessionId}),
  },props=><ToolButtons right={scope.sidebarRight} sessionId={props.sessionId}/>)));
  ctx.effect(()=>ctx.contextMenus.register({
    id:'orbit.views',target:'sessionHeader',order:10,
    resolve:({orbitViews=[],orbitSelect})=>orbitViews.map(view=>({
      id:view.id,label:view.label,run:()=>orbitSelect(view.id),
    })),
  }));
  // The upstream web shortcut catalog rejects primary+K. Listen on this
  // app's page only, after its own handlers, leaving Ctrl+Alt+K intact.
  // Native panels and the sidebar drawer share it. Dialogs, menus and
  // terminals keep the key because they can hold unsaved input.
  ctx.effect(()=>{
    const modal='dialog, [aria-modal="true"]:not([data-shortcut-modal="sidebar"])';
    function quickSwitch(event){
      if(event.defaultPrevented || event.repeat || !isQuickSwitch(event)) return;
      const target=event.target;
      if(target?.closest?.('.xterm, [data-shortcut-region="terminal"], [data-shortcut-modal="shortcut-edit"], [role="menu"], '+modal) ||
          document.querySelector('dialog[open], [aria-modal="true"]:not([data-shortcut-modal="sidebar"])'))return;
      // Mac text fields use Control+K to delete to the end of the line.
      if(apple && event.ctrlKey && (target?.isContentEditable || target?.matches?.('input, textarea')))return;
      event.preventDefault();
      api.palette();
    }
    window.addEventListener('keydown',quickSwitch);
    return ()=>window.removeEventListener('keydown',quickSwitch);
  });
  return function OrbitBrowser(props){
    return <><QuickAccess ctx={ctx} api={api} wide={props.wide}/><Browser {...props}/></>;
  };
}
