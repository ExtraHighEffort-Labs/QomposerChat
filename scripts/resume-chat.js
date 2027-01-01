// Applied inside the two client factories already pinned by brand-inputs.json.
// Keep the native navigation state machine, blank-session negotiation, view
// preferences and editor. Only replace the persistence boundary in remote mode.
export function mountResumeChat(file, source, include, bundle) {
  const pkg = file.match(/\/dsh-client-ui-(workspace|conversation)\/lib\/client\.js$/)?.[1];
  if (!pkg) return source;
  function edit(before, after) {
    const at = source.indexOf(before);
    if (at < 0 || source.indexOf(before, at + before.length) !== -1)
      throw Error('Expected one ' + pkg + ' resume anchor: ' + before);
    source = source.slice(0, at) + after + source.slice(at + before.length);
  }

  if (pkg === 'workspace') {
    const service = 'var UiWorkspaceService=class extends';
    edit(service, bundle('resume-chat.js', 'OrbitResume', include) + service);
    edit('selection=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({},{persist:{name:`dsh.sessions.current`}})',
      'selection=(0,_deepseek_ai_dsh_client_store.createSnapshotStore)({},OrbitResume.scope()?void 0:{persist:{name:`dsh.sessions.current`}})');
    edit('const stop=this.watchNavigation();',
      'this.orbitResume=OrbitResume.createResume(ctx);const stop=this.watchNavigation();');
    edit('const saved=this.selection.getSnapshot();',
      'const saved=this.orbitResume?this.orbitResume.restore():this.selection.getSnapshot();');
    // An explicit asynchronous project switch can start before either list
    // arrives. Do not let startup cancel it by calling beginNavigation again.
    edit('async openWorkspaceSession(workspaceId,beforeOpen,reuse){',
      'async openWorkspaceSession(workspaceId,beforeOpen,reuse){if(this.orbitResume)this.orbitNavigated=true;');
    edit('if(initial!==`waiting`||this.restorationNavigation?.aborted===true)',
      'if(this.orbitNavigated||initial!==`waiting`||this.restorationNavigation?.aborted===true)');
    // Recheck the saved blank after its asynchronous host negotiation.
    edit('if(sessionId!==void 0&&!navigation.aborted)this.replaceMain(sessionId,navigation,`preserve`)',
      'if(sessionId!==void 0&&!navigation.aborted&&(!this.orbitResume||sessionId!==saved.sessionId||this.orbitResume.restore().sessionId===sessionId))this.replaceMain(sessionId,navigation,`preserve`)');
    edit('this.mainReference=reference;this.recentViews.show(reference.sessionId)',
      'this.mainReference=reference;this.orbitResume?.select(reference.sessionId);this.recentViews.show(reference.sessionId)');
    edit('this.selection.set({});this.recentViews.show(void 0)',
      'this.selection.set({});this.orbitResume?.select();this.recentViews.show(void 0)');
  } else {
    // Keep rich and excluded drafts in their original in-memory editor.
    // Native attachment-loss notices still refer to actual attachments only.
    edit('const needed=draftNeedsHold(shell.snapshot,binding.session.getSnapshot());',
      'const needed=draftNeedsHold(shell.snapshot,binding.session.getSnapshot())||(!binding.session.getSnapshot().removed&&this.rootCtx.get(`uiWorkspace`)?.orbitResume?.keep(shell)===true);');
    edit('filter(id=>(sessions.retainInfo(id).getSnapshot().retainedBy.draft??0)>0)',
      'filter(id=>(sessions.retainInfo(id).getSnapshot().retainedBy.draft??0)>0&&(!this.rootCtx.get(`uiWorkspace`)?.orbitResume||this.shell(id).snapshot.attachmentIds.length>0))');
    edit('const conversationStore=createConversationStore();',
      'const conversationStore=createConversationStore(workspaceNavigation?.orbitResume);');
    edit('function createConversationStore(){','function createConversationStore(orbitResume){');
    edit('setDraft:(d,text)=>{d.draft=text}', 'setDraft:(d,text)=>{if(!orbitResume)d.draft=text}');
    edit('shell.setDraft(readConversationDraft(binding.sessionId));',
      'const resume=this.rootCtx.get(`uiWorkspace`)?.orbitResume;if(resume)resume.bind(binding,shell);else shell.setDraft(readConversationDraft(binding.sessionId));');
  }
  return source;
}
