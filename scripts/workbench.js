import { buildSync } from 'esbuild';
import { join } from 'node:path';
import { project } from './harness.js';
import { mountResumeChat } from './resume-chat.js';
import { mountStudioPicker } from './studio-picker.js';
import { mountThreadDetails } from './thread-details.js';

// These fragments execute inside the original module factory: use the host's
// React instance and Cordis services, never a second renderer or connection.
function bundle(entry, globalName, include) {
  const result=buildSync({
    absWorkingDir:project, entryPoints:[join(project,'src/ui',entry)], write:false,
    bundle:true,format:'iife',globalName,platform:'browser',target:'es2022',
    jsxFactory:'React.createElement',jsxFragment:'React.Fragment',legalComments:'none',
  }).outputFiles[0].text;
  include('ui/'+entry,result);
  return 'const '+globalName+'=((React)=>{'+result+'\nreturn '+globalName+';})(require("react"));';
}

export function mountWorkbench(file,source,include) {
  const pkg=file.endsWith('/dsh-cua/lib/client.js') ? 'cua' : file.match(/\/dsh-client-ui-([^/]+)\/lib\/client\.js$/)?.[1];
  if(!pkg)return source;
  function unique(text) {
    const at=source.indexOf(text);
    if(at<0||source.indexOf(text,at+text.length)!==-1)
      throw Error('Expected a unique '+pkg+' anchor: '+text.slice(0,80));
    return at;
  }
  function edit(before,after){
    const i=unique(before);
    source=source.slice(0,i)+after+source.slice(i+before.length);
  }
  function section(start,end,replacement) {
    const i=unique(start),j=source.indexOf(end,i+start.length);
    if(j<0)throw Error('Missing '+pkg+' section end: '+end);
    source=source.slice(0,i)+replacement+source.slice(j);
  }

  if(pkg==='layout'){
    // Keep the existing panel element alive inside the same navigation
    // shell. Unknown extension panels retain their original layout.
    edit('"main":{kind:`keyed`,scope:`root`},',
      '"main":{kind:`keyed`,scope:`root`},"qc.secondary":{kind:`single`,scope:`root`},');
    edit('const panelId=usePanelInfo(info=>info.activePanelId);return',
      'const panelId=usePanelInfo(info=>info.activePanelId);const panel=renderSlot(`main`,{},{entryKey:panelId??`conversation`});return');
    edit('children:renderSlot(`main`,{},{entryKey:panelId??`conversation`})',
      'children:[`plugins`,`schedules`,`orbit-agents`].includes(panelId)?renderSlot(`qc.secondary`,{panel,panelId},{fallback:panel}):panel');
  }
  if(pkg==='permission-presets'){
    // An explicitly addressed project member can open this same session
    // control. The catalog, permission command and risk dialog stay native.
    edit('ctx.slots.inject(`conversation.input.permission`,()=>ctx.slots.register({name:`conversation.input.permission`,locale:PERMISSION_ACCESS_NS,inject:sessionId=>({hooks:{permissionCatalog:catalog.store},select:preset=>submit(sessionId,preset)})},PermissionSelect));',
      'for(const name of [`conversation.input.permission`,`qc.group.permission`])'+
      'ctx.slots.inject(name,()=>ctx.slots.register({name,locale:PERMISSION_ACCESS_NS,inject:sessionId=>({hooks:{permissionCatalog:catalog.store},select:preset=>submit(sessionId,preset)})},PermissionSelect));');
    edit('function PermissionSelect({locked,select,usePermissionCatalog,useProjection,t})',
      'function PermissionSelect({locked,select,usePermissionCatalog,useProjection,t,groupClose})');
    edit('const[open,setOpen]=(0,react.useState)(false);const[confirmation,setConfirmation]=(0,react.useState)(null);',
      'const[open,setOpen]=(0,react.useState)(!!groupClose);const[confirmation,setConfirmation]=(0,react.useState)(null);');
    edit('if(selection===void 0||catalog===null)return null;const currentValue=pick',
      '(0,react.useEffect)(()=>{if(groupClose&&!open&&confirmation===null&&pick===null)groupClose(!selection||!catalog)},[groupClose,open,confirmation,pick,selection,catalog]);'+
      'if(selection===void 0||catalog===null)return null;const currentValue=pick');
  }
  if(pkg==='cua'){
    // Only the action-row observer. The permission controller has its own
    // Windows setup fallback and must always be able to query the host.
    section('ctx.inject([`remote:pluginInventory`],scope=>{let current=true;',
      'ctx.slots.inject(`tool.call.toolview`,',
      bundle('cua-platform.js','OrbitCua',include)+
      'const face={hooks:{cuaHost:OrbitCua.observePlatform(ctx,host,readNativePlatforms)}};');
  }
  if(pkg==='session-status'){
    // Unread is cleared on focus. Keep the last observed turn outcome
    // separate, without exposing another session's transcript.
    edit('completionFailed:unread&&record.failed',
      'completionFailed:unread&&record.failed,orbitLast:record?.completedTurn>0?(record.failed?"failed":"complete"):void 0');
    edit('candidate.completionFailed!==status.completionFailed',
      'candidate.completionFailed!==status.completionFailed||candidate.orbitLast!==status.orbitLast');
  }
  if(pkg==='workspace'){
    // An explicitly named desk is a real chat even before its first turn.
    // Never recycle it as the next provisional blank in New chat.
    edit('summary.blank&&summary.cwd===start',
      'summary.blank&&!(summary.title&&document.querySelector(\'meta[name="orbit-group"]\'))&&summary.cwd===start');
    const anchor='function apply(ctx,config){const sessions=';
    edit(anchor,bundle('workspace.jsx','OrbitWorkbench',include)+anchor);
    edit('const browserInjected=()=>({','const OrbitBrowser=OrbitWorkbench.register(ctx,uiWorkspace,WorkspaceBrowser);const browserInjected=()=>({');
    edit('locale:NS},WorkspaceBrowser))','locale:NS},OrbitBrowser))');
  }
  if(pkg==='conversation'){
    // Give Studio a real sibling above the transcript. The same native
    // content slot owns the editor, focus, attachments and approval controls
    // at every size, including while the expanded room conceals it.
    edit('name:`main.conversation`,children:{"conversation.header":',
      'name:`main.conversation`,children:{"qc.thread":{kind:`single`,scope:`root`},"conversation.header":');
    edit('return(0,react_jsx_runtime.jsxs)(`div`,{className:ConversationRoot_module_css_default.root,"data-phase":phase,children:[renderSlot(`conversation.header`,{}),renderFactorySlot(`conversation.content`,',
      'const header=renderSlot(`conversation.header`,{}),body=renderFactorySlot(`conversation.content`,');
    edit('{slots:CONTENT_SLOTS})]})}function ConversationRoot(props)',
      '{slots:CONTENT_SLOTS});const thread=dock=>orbitReact.createElement("div",{className:ConversationRoot_module_css_default.root,"data-phase":phase},header,dock,body);'+
      'return renderSlot(`qc.thread`,{studioSession:sessionId,hero,thread},{fallback:thread(null)})}function ConversationRoot(props)');
    edit('const hero=sessionId===void 0||shellPhase===`blank`',
      'const namedDesk=useSessions(s=>!!(sessionId&&s.byId[sessionId]?.title))&&!!document.querySelector(\'meta[name="orbit-group"]\');'+
      'const hero=sessionId===void 0||!namedDesk&&shellPhase===`blank`');
    edit('renderSlot(`conversation.header`,{})','renderSlot(`conversation.header`,{namedDesk})');
    edit('function ConversationHeader({sessionId,useSession,','function ConversationHeader({sessionId,namedDesk,useSession,');
    edit('||session.blank&&conversationPhase(session,conversation)===`blank`',
      '||!namedDesk&&session.blank&&conversationPhase(session,conversation)===`blank`');
    edit('function ConversationSessionHeader({sessionId,hideChrome,','function ConversationSessionHeader({sessionId,hideChrome,useWorkspaces,');
    // Preserve the native view selection and developer-tool eligibility.
    // The existing session menu owns secondary views instead of a second menu.
    section('const unpinned=useEntryPins(ids=>ids);const hasEntryActions=',
      'return(0,react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment,{children:[(0,react_jsx_runtime.jsxs)(`div`,{className:ConversationRoot_module_css_default.titleRow',
      'const projectTitle=useWorkspaces(w=>w.items.find(p=>p.sessionIds.includes(sessionId))?.title);');
    edit('kind:`sessionHeader`,value:{sessionId}', 'kind:`sessionHeader`,value:{sessionId,orbitViews:tabs.filter(tab=>tab.id!==active?.id),orbitSelect:selectView}');
    edit('className:ConversationRoot_module_css_default.titleCluster,children:[',
      'className:ConversationRoot_module_css_default.titleCluster,children:[projectTitle&&orbitReact.createElement("span",{className:"oc-project",title:projectTitle},projectTitle),');
    section('showTabs&&(0,react_jsx_runtime.jsxs)(`div`,{ref:tabRow', 'function ConversationSession(props)',
      '!hideChrome&&active&&active.id!==FIXED_VIEW_ID&&orbitReact.createElement("button",{type:"button",className:"oc-back",onClick:()=>selectView(FIXED_VIEW_ID)},"← Chat")]})}');
    edit('function ContextMeter({useProjection,t,Portal})','function ContextMeter({useProjection,t,Portal,stats})');
    edit('if(context===null)return null;const percent=context.percent;',
      'if(context===null)return stats?orbitReact.createElement(OrbitUsage,null,stats):null;const percent=context.percent;');
    edit('})]},row.key))})]})})]})}function observeControlRow',
      '})]},row.key))}),stats&&orbitReact.createElement("div",{className:"orbit-readings"},stats)]})})]})}function observeControlRow');
    section('"data-composer-dock":true,children:[','var TodoPanel_module_css_default=',
      '"data-composer-dock":true,children:[activity?null:orbitReact.createElement(ContextMeter,{useProjection,t,Portal,stats:variant===`composer`&&input!==void 0&&sessionId!==void 0?renderSlot(`conversation.composer.dock`,{}):null})]})]})});');
  }
  if(pkg==='chat'){
    const anchor='function updateProcessState(state,event){let current=state;';
    edit(anchor,bundle('turn.jsx','OrbitTurn',include)+anchor+
      'const orbit=OrbitTurn.advance(state.orbit,event);if(orbit!==state.orbit)current={...state,orbit};');
    edit('const counts={messageCount:answer','const counts={orbit:state.orbit,messageCount:answer');
    for(const next of ['latestStep','turn.steps.at(-1)']){
      const guard='current.data.subagentCount===state.subagentCount&&turn.status!==`closed`&&'+next;
      edit(guard,'current.data.orbit===state.orbit&&'+guard);
    }
    edit('sameTurnProcessSpec(previous.value,spec))return previous',
      'previous.value.orbit===spec.orbit&&sameTurnProcessSpec(previous.value,spec))return previous');
    const label='(0,react_jsx_runtime.jsxs)(`span`,{className:TurnProcessNodeView_module_css_default.label,children:[label,';
    edit(label,'!stopped&&reason!==`error`&&node.data.orbit?(0,react_jsx_runtime.jsx)(OrbitTurn.Summary,{state:node.data.orbit,elapsed:duration,fallback:label}):'+label);
    edit('function RunningStatus({startTime,paused,holding=false,t})','function RunningStatus({startTime,paused,holding=false,t,activity})');
    edit('runningContent,children:label','runningContent,children:paused?"Reconnecting…":label.replace(t(`chat.deepDiving`),activity)');
    edit('const latestTurnOpen=useChatNode(', 'const orbitLive=OrbitTurn.live(useChatNode,latestTurnAnchor);const latestTurnOpen=useChatNode(');
    edit('RunningStatus,{startTime:runningStartTime,','RunningStatus,{activity:orbitLive,startTime:runningStartTime,');
    edit('function GroupMembers({members,...props}){return members.map(',
      'function GroupMembers({members,...props}){return OrbitTurn.group(members,props.nodeStore,');
  }
  if(pkg==='model-selection'){
    edit('children:currentChoice===void 0?modelLabel:renderModelLabel(currentChoice.group.provider,currentChoice.model,`trigger`,true)',
      'title:triggerDescription,children:currentChoice===void 0?modelLabel:renderModelLabel(currentChoice.group.provider,{...currentChoice.model,name:OrbitModel.compactModel(currentChoice.model.name)},`trigger`,true)');
    edit('function ModelSelect({',bundle('composer-model.js','OrbitModel',include)+'function ModelSelect({');
    edit('triggerCaption,children:effortLabel','triggerCaption,children:"· "+effortLabel');
  }
  source=mountStudioPicker(pkg,source,include);
  source=mountThreadDetails(pkg,source,include);
  return mountResumeChat(file,source,include,bundle);
}
