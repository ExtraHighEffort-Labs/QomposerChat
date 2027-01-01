import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { project } from './harness.js';

// Extend the pinned native Session panel. Its docking probe, composer
// clearance, section order, job output and stop controls stay upstream.
export function mountThreadDetails(pkg, source, include) {
  if (pkg !== 'session-panel') return source;
  function edit(before, after) {
    const at = source.indexOf(before);
    if (at < 0 || source.indexOf(before, at + before.length) !== -1)
      throw Error('Expected a unique thread details anchor: '+before.slice(0, 80));
    source = source.slice(0, at)+after+source.slice(at + before.length);
  }
  const code = buildSync({
    absWorkingDir:project, entryPoints:[join(project, 'src/ui/thread-details-panel.jsx')], write:false,
    bundle:true, format:'iife', globalName:'OrbitThreadDetails', platform:'browser', target:'es2022',
    jsxFactory:'React.createElement', jsxFragment:'React.Fragment', legalComments:'none',
  }).outputFiles[0].text;
  include('scripts/thread-details.js', readFileSync(join(project, 'scripts/thread-details.js'), 'utf8').replaceAll('\r\n', '\n'));
  include('ui/thread-details-panel.jsx', code);

  // The saved pin and a header press that hides the pinned panel are separate
  // choices. Unpinned, or without room to dock, the panel floats on request.
  const store = '(0,_deepseek_ai_dsh_client_store.createSnapshotStore)';
  edit('function presentationOf(fits,visibility,sessionId){if(fits)return visibility.pinned?`docked`:`hidden`;',
    'const OrbitThreadDetails=((React)=>{'+code+'\nreturn OrbitThreadDetails;})(react);'+
    'function presentationOf(fits,visibility,sessionId){if(fits&&visibility.pinned)return`docked`;');
  edit('overlay='+store+'(null);', 'overlay='+store+'(null);closed='+store+'(false,{persist:{name:`orbit.sessionPanel.closed`}});');
  edit('current={pinned:this.pinned.getSnapshot()!==false,overlay:null};', 'current={pinned:false,keep:void 0,overlay:null};');
  edit('getSnapshot:()=>{const pinned=this.pinned.getSnapshot()!==false;const overlay=this.overlay.getSnapshot();if(pinned!==this.current.pinned||overlay!==this.current.overlay)this.current={pinned,overlay};return this.current}',
    'getSnapshot:()=>{const keep=this.pinned.getSnapshot()!==false;const pinned=keep&&this.closed.getSnapshot()!==true;const overlay=this.overlay.getSnapshot();if(pinned!==this.current.pinned||keep!==this.current.keep||overlay!==this.current.overlay)this.current={pinned,keep,overlay};return this.current}');
  edit('const offOverlay=this.overlay.subscribe(listener);return()=>{offPinned();offOverlay()}',
    'const offOverlay=this.overlay.subscribe(listener);const offClosed=this.closed.subscribe(listener);return()=>{offPinned();offOverlay();offClosed()}');
  edit('if(dockable){this.pinned.set(!this.visibility.getSnapshot().pinned);this.setOverlay(null);return}this.setOverlay(this.overlay.getSnapshot()===sessionId?null:sessionId)}',
    'if(this.overlay.getSnapshot()===sessionId){this.setOverlay(null);return}const{keep,pinned}=this.visibility.getSnapshot();if(dockable&&keep){this.closed.set(pinned);this.setOverlay(null);return}this.setOverlay(sessionId)}'+
    'hide(sessionId){if(this.overlay.getSnapshot()===sessionId)this.setOverlay(null);else this.closed.set(true)}'+
    'setPinned(sessionId,next){this.closed.set(false);if(next){this.pinned.set(true);if(this.room.getSnapshot().get(sessionId))this.setOverlay(null)}else{this.setOverlay(sessionId);this.pinned.set(false)}}');
  edit('if(this.room.getSnapshot().get(sessionId)!==false)this.closeOverlay(sessionId)',
    'const room=this.room.getSnapshot().get(sessionId);if(room===void 0||room&&this.visibility.getSnapshot().pinned)this.closeOverlay(sessionId)');
  edit('closeOverlay:sessionId=>{state.closeOverlay(sessionId)},moveSection:',
    'closeOverlay:sessionId=>{state.closeOverlay(sessionId)},pinPanel:(sessionId,next)=>{state.setPinned(sessionId,next)},hidePanel:sessionId=>{state.hide(sessionId)},moveSection:');

  edit('createProbeRef,closeOverlay,moveSection,renderSlot,useContextMenu,useMediaQuery,t})',
    'createProbeRef,closeOverlay,pinPanel,hidePanel,moveSection,renderSlot,useContextMenu,useMediaQuery,t})');
  edit('const sections=useSections(entries=>entries);',
    'const orbitSections=useSections(entries=>entries);const sections=OrbitThreadDetails.useVisible(orbitSections);'+
    'const orbitKeep=useVisibility(visibility=>visibility.keep);const orbitMenu=OrbitThreadDetails.useMenu();');
  // Keep the native panel's state and scoped hooks. On wide screens only
  // its aside moves into the workspace's third track. The probe stays with
  // the conversation, and overlays still use the original anchor.
  edit('const attachProbe=(0,react.useCallback)(element=>{inside.current=element;probeRef(element)}',
    'const [qcTrack,qcSetTrack]=(0,react.useState)(null);'+
    'const attachProbe=(0,react.useCallback)(element=>{inside.current=element;probeRef(element);'+
    'if(element)qcSetTrack(element.closest(".qc-direct")?.querySelector(":scope > .qc-thread-track")??null)}');
  edit('owner!==void 0&&(0,react_jsx_runtime.jsx)(`aside`,{id:panelElementId(sessionId)',
    'owner!==void 0&&(node=>qcTrack&&owner.presentation==="docked"?require("react-dom").createPortal(node,qcTrack):node)('+
    '(0,react_jsx_runtime.jsx)(`aside`,{id:panelElementId(sessionId)');
  edit('children:sections.map(section=>{',
    'onContextMenu:orbitMenu.context,children:[react.createElement(OrbitThreadDetails.Header,{key:`orbit.header`,menu:orbitMenu,'+
    'sections:orbitSections,pinned:orbitKeep,fits,pin:next=>{pinPanel(sessionId,next)},close:()=>{hidePanel(sessionId)}}),sections.map(section=>{');
  edit(',section.id)})})]})}const GLOW_SPEED_PX_PER_SECOND', ',section.id)})]}))]})}const GLOW_SPEED_PX_PER_SECOND');

  edit('"panel.name":`Session panel`', '"panel.name":`Thread details`');
  edit('`Show session panel`', '`Show thread details`');
  edit('`Hide session panel`', '`Hide thread details`');
  edit('`Switch to the Chat view to show the session panel`', '`Switch to the Chat view to show thread details`');
  return source;
}
