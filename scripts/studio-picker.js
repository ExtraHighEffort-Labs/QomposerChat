import { buildSync } from 'esbuild';
import { join } from 'node:path';
import { project } from './harness.js';

const jsx = '(0,react_jsx_runtime.jsx)(';
const jsxs = '(0,react_jsx_runtime.jsxs)(';
const css = 'ModelSelect_module_css_default.';

// The host component keeps its catalog, selection, effort, focus and toast
// logic. Only the model pane's grouping and markup change. The trigger does not.
export function mountStudioPicker(pkg, source, include) {
  if (pkg !== 'model-selection') return source;
  function edit(before, after) {
    const at = source.indexOf(before);
    if (at < 0 || source.indexOf(before, at + before.length) !== -1)
      throw Error('Expected a unique model picker anchor: ' + before.slice(0, 80));
    source = source.slice(0, at) + after + source.slice(at + before.length);
  }
  const code = buildSync({
    absWorkingDir: project, entryPoints: [join(project, 'src/ui/studio-picker.jsx')], write: false,
    bundle: true, format: 'iife', globalName: 'OrbitPicker', platform: 'browser', target: 'es2022',
    jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment', legalComments: 'none',
  }).outputFiles[0].text;
  include('ui/studio-picker.jsx', code);

  edit('function ModelSelect({locked,', 'const OrbitPicker=((React)=>{' + code + '\nreturn OrbitPicker;})(require("react"));function ModelSelect({locked,');
  edit('substring:[model.description]', 'substring:[model.description,group.name,model.badge&&resolveText(model.badge.text)]');
  edit('const visibleModels=(0,react.useMemo)(()=>filteredGroups.flatMap(',
    'const orbitFamilies=(0,react.useMemo)(()=>OrbitPicker.arrange(filteredGroups,resolveText),[filteredGroups]);' +
    'const visibleModels=(0,react.useMemo)(()=>orbitFamilies?OrbitPicker.order(orbitFamilies):filteredGroups.flatMap(');
  edit('className:clsx(' + css + 'menu,', 'className:clsx(' + css + 'menu,"qc-picker",pane.kind===`model`&&"qc-picker-models",');
  edit('children:[showSearch&&' + jsxs + '`div`,{className:' + css + 'searchRow,children:[',
    'children:[' + jsx + 'OrbitPicker.Header,{groups}),showSearch&&' + jsxs + '`div`,{className:' + css + 'searchRow,children:[' +
    jsx + 'OrbitPicker.SearchIcon,{}),');
  edit('"aria-label":t(`search.placeholder`)', '"aria-label":OrbitPicker.searchLabel');
  edit('placeholder:t(`search.placeholder`),value:query,readOnly:busy', 'placeholder:OrbitPicker.searchLabel,value:query,readOnly:busy');
  edit('children:filteredGroups.map(group=>{return',
    'children:orbitFamilies?OrbitPicker.rows({families:orbitFamilies,id,state,busy,active:activeModelIndex,searching:showSearch,choose,' +
    'setRef:(index,node)=>{itemRefs.current[index]=node},' +
    'highlight:(index,pointer)=>{if(pointer&&!showSearch)itemRefs.current[index]?.focus();else setHighlightedIndex(index)},' +
    'label:(provider,model,selected,fallback)=>renderSlot(`conversation.input.model.label`,{provider,model,placement:`option`,selected},{fallback}),' +
    'Dot:_deepseek_ai_dsh_client_ui_primitives_client.StateDot}):filteredGroups.map(group=>{return');
  return source;
}
