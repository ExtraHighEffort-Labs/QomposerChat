// Called only for SHA-256 checked distribution files. The web host and the
// browser both supply defaults. Never write settings or override saved choices.
export function simplifyChat(file, source) {
  function replace(before, after) {
    const i = source.indexOf(before);
    if (i < 0 || source.indexOf(before, i + before.length) !== -1)
      throw Error('Unexpected chat bundle in ' + file + ' near ' + before.slice(0, 48));
    source = source.slice(0, i) + after + source.slice(i + before.length);
  }

  if (file.endsWith('/dsh-client-ui-layout/lib/client.js')) {
    // Restore saved widths, including a deliberately closed sidebar. The
    // native toggle still expands to 280px and mobile keeps its drawer.
    replace('sidebar===void 0||sidebar<=0?280:', 'sidebar===void 0||sidebar<=0?0:');
    // In Studio, use the frame's temporary expansion flag even on wide
    // screens. Both the shortcut and the buttons can open history without
    // replacing the chat's saved width when entering or leaving the room.
    replace('setSidebar:(d,px)=>{',
      'setStudioRoom:(d,active)=>{d.layoutInfo.studioRoom=active;d.layoutInfo.narrowExpanded=false},setSidebar:(d,px)=>{');
    replace('toggleSidebar(){this.panels.toggleSidebar()}',
      'setStudioRoom(active){this.panels.setStudioRoom(active)}toggleSidebar(){this.panels.toggleSidebar()}');
    replace('if(d.layoutInfo.viewportWidth<1024)d.layoutInfo.narrowExpanded=!',
      'if(d.layoutInfo.studioRoom||d.layoutInfo.viewportWidth<1024)d.layoutInfo.narrowExpanded=!');
    replace('const sidebarCollapsed=!sidebarOccupied||(narrow?',
      'const sidebarCollapsed=!sidebarOccupied||(layoutInfo.studioRoom||narrow?');
    // Keep the layout solver, drag handles and visible rail in agreement.
    replace('const SIDEBAR_COLLAPSED=56;', 'const SIDEBAR_COLLAPSED=68;');
    replace('collapsedWidth=56,', 'collapsedWidth=SIDEBAR_COLLAPSED,');
    replace('drawer||darwin||windowsTitlebar?0:56;', 'drawer||darwin||windowsTitlebar?0:SIDEBAR_COLLAPSED;');
  } else if (file.endsWith('/dsh-client-ui-session-panel/lib/client.js')) {
    // Keep the panel available from the header. A saved pin still wins.
    replace('createSnapshotStore)(true,{persist:{name:PINNED_STORAGE_KEY}})',
      'createSnapshotStore)(false,{persist:{name:PINNED_STORAGE_KEY}})');
  } else if (file.endsWith('/dsh-client-ui-conversation/lib/client.js')) {
    replace('children:renderSlot(`conversation.header.leading`,{})',
      'children:orbitReact.createElement(OrbitLeading,{blank},renderSlot(`conversation.header.leading`,{studioSession:sessionId,blank}))');
    replace('jsx)(HeroShell,{t,renderSlot,headline:props.headline,',
      'jsx)(HeroShell,{t,renderSlot,studioSession:sessionId,pickWorkspace:toggleWorkspacePicker,headline:props.headline,');
    replace('?renderSlot(`conversation.composer.dock`,{}):null',
      '?orbitReact.createElement(OrbitUsage,null,renderSlot(`conversation.composer.dock`,{})):null');
    replace('Describe what you want to build, / commands, @ files or sessions', 'Ask a question or describe a change');
    replace('Message or run a task, / commands, @ files or sessions', 'Message QomposerChat');
  } else if (file.endsWith('/dsh-client-ui-settings-models/lib/client.js')) {
    // Keep the preview acknowledgement and account setup flow unchanged.
    const notice = source.match(/welcomeBody:`DeepSeek Harness is still in preview,[^`]*`/);
    if (!notice) throw Error('Missing preview notice in ' + file);
    replace(notice[0], 'welcomeBody:`QomposerChat is in preview. Features and plugin APIs may change.`');
  } else if (file.endsWith('/dsh-client-ui-chat/lib/index.js')) {
    replace('DEFAULT_TRANSCRIPT_VIEW_MODE = "detailed"', 'DEFAULT_TRANSCRIPT_VIEW_MODE = "compact"');
    replace('DEFAULT_PERFORMANCE_USAGE = "detailed"', 'DEFAULT_PERFORMANCE_USAGE = "compact"');
    replace('z.union([...FOLDED_REPLIES]).default("all")', 'z.union([...FOLDED_REPLIES]).default("final")');
  } else if (file.endsWith('/dsh-client-ui-chat/lib/client.js')) {
    replace('DEFAULT_TRANSCRIPT_VIEW_MODE=`detailed`', 'DEFAULT_TRANSCRIPT_VIEW_MODE=`compact`');
    replace('DEFAULT_PERFORMANCE_USAGE=`detailed`', 'DEFAULT_PERFORMANCE_USAGE=`compact`');
    replace('DEFAULT_FOLDED_REPLIES=`all`', 'DEFAULT_FOLDED_REPLIES=`final`');
    // The upstream bundler inlined the old default in four places.
    for (const prefix of ['Schema.union([...FOLDED_REPLIES]).default(', 'foldedReplies=',
      'foldedReplies=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)(', 'section.foldedReplies??']) {
      replace(prefix + '`all`', prefix + 'DEFAULT_FOLDED_REPLIES');
    }

    // Keep the live region, pause/stop behavior, and elapsed clock intact.
    replace('`Deep diving`', '`Working`');
    replace('`Deep diving for {duration} ···`', '`Working · {duration}`');
    const start = source.indexOf('const REST_PATH=');
    const end = source.indexOf('const RunningStatus=', start);
    if (start < 0 || end <= start || !source.slice(start, end).includes('function RunningWhaleTail('))
      throw Error('Unexpected activity indicator in ' + file);
    source = source.slice(0, start) + source.slice(end);
    replace('(0,react_jsx_runtime.jsxs)(`span`,{className:ChatView_module_css_default.runningContent,children:[(0,react_jsx_runtime.jsx)(RunningWhaleTail,{}),(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.TextShimmer,{active:!holding,className:ChatView_module_css_default.runningText,children:label})]})',
      '(0,react_jsx_runtime.jsx)(`span`,{className:ChatView_module_css_default.runningContent,children:label})');
  }
  return source;
}
