import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { project } from './harness.js';
import { simplifyChat } from './chat.js';
import { patchMarkdown } from './stream-markdown.js';
import { chatStyle } from './chat-style.js';
import { mountWorkbench } from './workbench.js';
import { prepareInstall } from './install-app.js';
import { patchSessionList } from './session-list.js';
import { releaseLabel } from '../src/release-version.js';

const web = 'node_modules/@deepseek-ai/dsh-web-frontend/dist/';
const local = file => readFileSync(join(project,file),'utf8').replaceAll('\r\n','\n');
const title = 'QomposerChat';

function section(text,start,end,source) {
  const a=text.indexOf(start), b=text.indexOf(end,a+start.length);
  if (a<0 || b<0 || text.indexOf(start,a+start.length)!==-1) throw Error('Unexpected client bundle around '+start);
  return text.slice(0,a)+source+text.slice(b);
}

// Only pinned distribution files are rewritten. Never transform identifiers
// used for package resolution, model selection, profile paths or environment.
function render(file,text,icon,components,chat) {
  if (file.endsWith('dsh-client-ui-primitives/lib/client.js')) {
    text=patchMarkdown(text);
    text=section(text,'const FISH_LOGO_VIEWBOX=','function ReadOnlyArtwork(',
      'const orbitReact=require("react");'+components);
  } else if (file.endsWith('dsh-client-ui-brand-official/lib/client.js')) {
    // Keep the loader contract and sidebar slots. The old canvas and sprite
    // registration must not render behind the new home screen.
    text=section(text,'var breach_atlas_default=', 'function OfficialBrandMark(', '');
    text=section(text,'ctx.slots.inject(`conversation.hero.frame`','ctx.slots.inject(`sidebar.brand.mark`','');
    const meta=text.indexOf('},meta:()=>');
    if (meta<0) throw Error('Missing brand module metadata');
    text=text.slice(0,meta)+'},meta:()=>({stylesheets:{}})});\n';
  } else if (file.endsWith('dsh-client-ui-conversation/lib/client.js')) {
    text=section(text,'const HERO_SWIM_UP_PATH=', 'function ConversationSessionView(',
      'const orbitReact=require("react");'+chat);
    text=text.replace(/"hero\.headline":`([^`]*)`/g,(_,heading)=>
      '"hero.headline":`'+(heading==='Into the Unknown'?'What are we building?':'QomposerChat')+'`');
  } else if (file.endsWith('dsh-client-remote-connection/lib/index.js')) {
    const mark=icon.replace('role="img" aria-label="QomposerChat"','aria-hidden="true"').replace('width="64" height="64"','width="32" height="32"');
    const wordmark='<div class="wordmark">'+mark+'<span>Qomposer<span>Chat</span></span></div>';
    text=text.replace('<title>${title}</title>','<title>${title} — QomposerChat</title>')
      .replace('document.title = t.authenticationTitle;', 'try { sessionStorage.removeItem("orbit.resume.v1"); } catch {} document.title = t.authenticationTitle + " — QomposerChat";')
      .replace('aria-labelledby="title">${content}', 'aria-labelledby="title">'+wordmark+'${content}')
      .replace('<div class="wordmark">${loginLocales.en.productName}</div>',wordmark)
      .replace('.wordmark{','.wordmark span span{font-weight:400}.wordmark{display:flex;gap:9px;align-items:center;')
      .replace('font-weight:500;letter-spacing:.08em','font-weight:620;letter-spacing:-.04em')
      .replace('light-dark(#fafafa,#171717)','light-dark(#f8f5ee,#141716)')
      .replace('light-dark(#fff,#232324)','light-dark(#fefdfb,#202523)')
      .replace('light-dark(#fafafa,#1b1b1c)','light-dark(#f8f5ee,#141716)')
      .replaceAll('light-dark(#0f1115,#f9fafb)','light-dark(#162622,#f4f0e6)')
      .replace('light-dark(#fff,#222);background:light-dark(#222,#eee)','light-dark(#faf7ef,#11241f);background:light-dark(#193732,#d9efe6)')
      .replace('light-dark(#222,#eee)','light-dark(#162622,#f4f0e6)')
      .replace('light-dark(#4176e6,#7aaaff)','light-dark(#196148,#67c5a5)')
      .replace('light-dark(#3c3c3d,#d4d4d4)','light-dark(#264d46,#bfeeda)');
  } else if (file.startsWith('lib/bin-')) {
    text=text.replace('program.name("dsh")','program.name("qomposerchat")')
      .replace('dsh: boot a ','Launch a ').replace(/\bdsh (?=web|rescue|headless|tui|plugin|--profile)/g,'qomposerchat ');
  } else if (file.endsWith('dsh-api-session-controller/lib/client.js')) {
    text=patchSessionList(text);
  }
  if (file.endsWith('dsh-skill-badge/lib/index.js')) {
    text=text.replaceAll('dsh-badge','qomposerchat-badge')
      .replace(/description: "Add the official [^"]+"/,'description: "Add the QomposerChat badge to a document when the user requests attribution."');
  }
  if (file.includes('/locale/') || file.endsWith('/client.js') || file.startsWith(web) || file.startsWith('lib/plugin-')) {
    text=text.replace(/\bDSH\b/g,title).replace(/\bdsh web\b/g,'qomposerchat web');
    if (file.includes('badge')) text=text.replace(/\bdsh\b/g,title);
  }
  if (/dsh-(?:web|sdk)-app\/lib\//.test(file)) text=text.replace(/\bdsh (?=web\b|--profile)/g,'qomposerchat ');
  return text.replace(/DeepSeek\s+Harness(?: Pro)?/g,title).replace(/\b(?:HARNESS|Harness)\b/g,title);
}

export async function brandRuntime(stock,output,include) {
  const pins=JSON.parse(local('scripts/brand-inputs.json'));
  const icon=local('assets/icon.svg').trim();
  const drawing=icon.slice(icon.indexOf('>')+1,icon.lastIndexOf('</svg>'))
    .replaceAll('stroke-width','strokeWidth').replaceAll('stroke-opacity','strokeOpacity')
    .replaceAll('stroke-linecap','strokeLinecap').replaceAll('stroke-linejoin','strokeLinejoin');
  const components=transformSync(local('src/brand.jsx').replace('{/* Q_MARK */}',drawing),
    {loader:'jsx',jsxFactory:'orbitReact.createElement',legalComments:'none'}).code;
  const chat=transformSync(local('src/chat.jsx'),
    {loader:'jsx',jsxFactory:'orbitReact.createElement',legalComments:'none'}).code;
  include('src/chat.jsx',chat);
  include('scripts/brand.js',local('scripts/brand.js'));
  include('scripts/chat.js',local('scripts/chat.js'));
  include('scripts/stream-markdown.js',local('scripts/stream-markdown.js'));
  include('scripts/chat-style.js',local('scripts/chat-style.js'));
  include('scripts/workbench.js',local('scripts/workbench.js'));
  include('scripts/studio-picker.js',local('scripts/studio-picker.js'));
  include('scripts/install-app.js',local('scripts/install-app.js'));
  include('scripts/session-list.js',local('scripts/session-list.js'));
  include('scripts/resume-chat.js',local('scripts/resume-chat.js'));
  include('scripts/brand-inputs.json',pins);
  include('icon',icon);
  include('components',components);
  const clients = [];
  const page = web+'index.html';
  const settings = 'node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js';
  let html, general;
  for (const [file,hash] of Object.entries(pins)) {
    if (!/^(?:lib|node_modules\/@deepseek-ai)\//.test(file) || file.includes('..') || file.includes('\\')) throw Error('Invalid brand target');
    const original=readFileSync(join(stock.root,file),'utf8').replaceAll('\r\n','\n');
    if (createHash('sha256').update(original).digest('hex')!==hash) throw Error('Unrecognized upstream branding input '+file);
    const path=output(file);
    // Preserve the locally patched serializer instead of restoring stock.
    const input=file.endsWith('dsh-llm-deepseek/lib/index.js') ? readFileSync(path,'utf8') : original;
    const result=prepareInstall(file,mountWorkbench(file,render(file,simplifyChat(file,input),icon,components,chat),include));
    if (file.endsWith('/lib/client.js')) clients.push(result);
    if (file===page) html=result;
    else if (file===settings) general=result;
    else writeFileSync(path,result);
  }
  const css = chatStyle(['src/chat.css','src/ui/workspace.css','src/ui/delegation.css','src/ui/agent-inbox.css',
    'src/ui/install-app.css','src/ui/remote-connection.css','src/ui/remote-panel.css','src/ui/performance-panel.css',
    'src/ui/review-panel.css','src/ui/demo-panel.css','src/ui/project-checks.css','src/ui/team-panel.css','src/ui/team-form.css',
    'src/ui/compare-panel.css','src/ui/compare-form.css','src/ui/branches.css',
    'src/ui/profile-panel.css','src/ui/profile-import.css','src/ui/profile-run.css','src/ui/studio.css',
    'src/ui/session-actions.css','src/ui/group-dock.css','src/ui/studio-picker.css','src/ui/thread-details.css',
    'src/ui/editorial-chat.css','src/ui/editorial-board.css',
    'src/ui/editorial-rail.css','src/ui/studio-dock.css','src/ui/group-controls.css','src/ui/editorial-dialogs.css','src/ui/editorial-shell.css',
    'src/ui/editorial.css']
    .map(local).join('\n'),clients)
    .replace('url(qc-figtree)', 'url("data:font/woff2;base64,'+readFileSync(join(project,'assets/figtree.woff2')).toString('base64')+'")')
    .replace('url(orbit-icon)', 'url("data:image/svg+xml;base64,'+Buffer.from(icon).toString('base64')+'")');
  const fontLicense=local('assets/figtree-OFL.txt')+'\n'+local('assets/lab-logos-LICENSE.txt');
  if (fontLicense.includes('-->')) throw Error('Invalid font license');
  include('figtree-license',fontLicense);
  const style = transformSync(css,{loader:'css',minifyWhitespace:true,logLevel:'silent'});
  if (style.warnings.length || /<\/style/i.test(style.code)) throw Error('Invalid QomposerChat styles');
  include('src/chat.css',css);
  include('web-style',style.code);
  const versionRow = 'const version=`0.4.0-rc.1`;const state=snapshot.state';
  if (html?.split('</head>').length!==2 || general?.split(versionRow).length!==2)
    throw Error('Unexpected web page or version label');
  writeFileSync(output(page),html.replace('</head>',()=>'<!-- '+fontLicense+' -->\n<style id="orbit-chat">'+style.code+'</style>\n  </head>'));
  for (const name of ['favicon.svg','favicon-dark.svg']) writeFileSync(output(web+name),icon);
  const sharp=createRequire(join(stock.root,'package.json'))('sharp');
  const badge=local('assets/badge.svg');
  const instructions=local('assets/badge.md');
  include('badge',badge);
  include('badge-instructions',instructions);
  const badgePlugin='node_modules/@deepseek-ai/dsh-skill-badge/';
  const preview='node_modules/@deepseek-ai/dsh-experimental-badge-skill-bundle/docs/';
  const pngBadge=await sharp(Buffer.from(badge),{density:432}).png().toBuffer();
  writeFileSync(output(badgePlugin+'icon.svg'),icon);
  // Older documents can still refer to the previous bundled filenames.
  // Refresh them too when rebuilding a standalone copy in place.
  for (const name of ['dsh-badge','orbit-code-badge','qomposerchat-badge']) {
    writeFileSync(output(badgePlugin+'assets/'+name+'.md'),instructions);
    writeFileSync(output(badgePlugin+'assets/'+name+'.png'),pngBadge);
  }
  writeFileSync(output(preview+'preview.svg'),badge);
  writeFileSync(output(preview+'DETAIL.md'),'![QomposerChat badge](preview.svg)\n');
  // Let the OS supply the outer mask. Replace the SVG tile and its hairline
  // with a full-bleed field in the same color, including the maskable inset.
  const tile=/<rect\b[^>]* fill="(#[\da-f]{6})"\/>\s*<rect\b[^>]* fill="none"[^>]*\/>/i.exec(icon);
  if (!tile) throw Error('Expected an icon tile and outline');
  const background=tile[1], installMark=Buffer.from(icon.replace(tile[0],''));
  for (const [file,size] of [['apple-touch-icon.png',180],['icon-192.png',192],['icon-512.png',512],['icon-maskable-512.png',512]]) {
    const padding=file.includes('maskable') ? 64 : 0;
    const png=await sharp(installMark,{density:768}).resize(size-2*padding)
      .extend({top:padding,bottom:padding,left:padding,right:padding,background})
      .flatten({background}).png().toBuffer();
    writeFileSync(output(web+file),png);
  }
  // Stamp the human-facing label once the remaining profile inputs are hashed.
  return (buildId,appVersion) => writeFileSync(output(settings), general.replace(versionRow,
    versionRow.replace('0.4.0-rc.1',title+' '+releaseLabel(buildId,appVersion))));
}
