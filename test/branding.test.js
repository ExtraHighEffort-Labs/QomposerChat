import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { execFileSync } from 'node:child_process';
import { project,runtime } from '../scripts/harness.js';
import { simplifyChat } from '../scripts/chat.js';
import { chatStyle } from '../scripts/chat-style.js';
import { doctorIdentity } from '../scripts/report.js';

const pkg='node_modules/@deepseek-ai/';
const web=pkg+'dsh-web-frontend/dist/';
const read=file=>readFileSync(join(runtime,file),'utf8');
// Public names, not lowercase upstream package IDs or API namespaces.
const legacy=/DeepSeek\s+Harness|\b(?:HARNESS|Harness|Orbit)\b(?!-)|OrbitPlanet|orbit-planet/;

test('web chat starts compact and keeps explicit display choices',async()=>{
  const chat=pkg+'dsh-client-ui-chat/lib/';
  const {Config,DEFAULT_TRANSCRIPT_VIEW_MODE}=await import(pathToFileURL(join(runtime,chat,'index.js')));
  const display=values=>{
    const config=Config(values);
    return [config.transcriptView.get()??DEFAULT_TRANSCRIPT_VIEW_MODE,config.foldedReplies.get(),
      config.performanceUsage.get(),config.collapseTiming.get()];
  };
  assert.deepEqual(display({}),['compact','final','compact','completion']);
  for(const mode of ['standard','detailed','verbose']) {
    assert.deepEqual(display({transcriptView:mode,foldedReplies:'all',performanceUsage:'detailed',collapseTiming:'next-input'}),
      [mode,'all','detailed','next-input']);
  }
  const client=read(chat+'client.js');
  for(const name of ['DEFAULT_TRANSCRIPT_VIEW_MODE','DEFAULT_PERFORMANCE_USAGE'])
    assert(client.includes(name+'=`compact`'));
  assert(client.includes('DEFAULT_FOLDED_REPLIES=`final`'));
  assert(client.includes('section.foldedReplies??DEFAULT_FOLDED_REPLIES'));
  assert(client.includes('saved??this.defaultMode'));
  assert(client.includes('Working · {duration}'));
  assert(client.includes('role:`status`,"aria-live":`polite`'));
  assert(!client.includes('RunningWhaleTail'));
  assert.throws(()=>simplifyChat(chat+'client.js',client),/Unexpected chat bundle/);
});

test('the sidebar remembers its state and the composer keeps its workspace and stop controls',()=>{
  const layout=read(pkg+'dsh-client-ui-layout/lib/client.js');
  const helpers=['savedWidth','clampWidth','restoreWidths'].map(name=>{
    const source=layout.match(new RegExp('function '+name+'\\([^)]*\\)\\{.*?\\}(?=function |const |var )'));
    assert(source,'missing '+name);
    return source[0];
  });
  const restore=new Script(helpers.join('\n')+'\nrestoreWidths').runInNewContext();
  assert.equal(restore().sidebar,0);
  assert.equal(restore({sidebar:0}).sidebar,0);
  assert.equal(restore({sidebar:320}).sidebar,320);
  assert.equal(restore({sidebar:999}).sidebar,420);
  assert.equal(restore({sidebar:0,rightbar:440}).rightbar,440);
  const composer=read(pkg+'dsh-client-ui-conversation/lib/client.js');
  for(const text of ['What are we building?','Ask a question or describe a change','Message QomposerChat','Choose a workspace to start',
    'conversation.input.permission','conversation.input.model','input.stop'])
    assert(composer.includes(text),text);
  assert(!composer.includes('t(`hero.preview`)'));
  const onboarding=read(pkg+'dsh-client-ui-settings-models/lib/client.js');
  assert(onboarding.includes('QomposerChat is in preview. Features and plugin APIs may change.'));
  assert(onboarding.includes('welcomeContinue:`Continue`'));
});

test('chat styles bind to pinned client classes and Settings shows the actual private build',async()=>{
  assert.throws(()=>chatStyle('.InputBar__missing {}',[]),/Unknown web selector/);
  const html=read(web+'index.html');
  const style=html.match(/<style id="orbit-chat">([\s\S]+?)<\/style>/)?.[1];
  assert(style);
  assert(!/\.[A-Za-z0-9]+__/.test(style));
  for(const name of ['orbit-welcome','qc-hero-mark','_composerHero','_userStack','_panelRow','_primary'])
    assert(style.includes(name),name);
  for (const color of ['#f8f5ee','#141716','#193732','#d9efe6','#202523','#fefdfb','#efebe1','#1a1e1c'])
    assert(style.includes(color),color);
  assert.doesNotMatch(style, /#(?:5946cd|5a49ca|979bff|101631)\b/i);
  const {buildId,appVersion}=await import(pathToFileURL(join(runtime,pkg,'dsh-base/intelligence/version.js')));
  assert.match(buildId,/^[a-f0-9]{16}$/);
  assert.equal(appVersion,JSON.parse(readFileSync(join(project,'package.json'),'utf8')).version);
  assert(read(pkg+'dsh-client-ui-settings-general/lib/client.js').includes(`QomposerChat v${appVersion} (build ${buildId})`));
});

test('doctor identifies the probed build, including old runtimes with no product version',()=>{
  const buildId='1234567890abcdef';
  assert.deepEqual(doctorIdentity({buildId,appVersion:'1.2.3-rc.1',features:{}}),{buildId,appVersion:'1.2.3-rc.1'});
  assert.deepEqual(doctorIdentity({buildId}),{buildId,appVersion:null});
  assert.throws(()=>doctorIdentity({buildId,appVersion:'bad'}));
  assert.throws(()=>doctorIdentity({appVersion:'0.1.1'}));
});

test('the CLI, pinned client modules and built-in presets use the QomposerChat name',()=>{
  const files=JSON.parse(readFileSync(join(project,'scripts/brand-inputs.json'),'utf8'));
  for (const file of Object.keys(files)) {
    const text=read(file);
    assert(!legacy.test(text),file);
    if (file.endsWith('/client.js')) new Script(text,{filename:file});
    if (file.endsWith('.json')) JSON.parse(text);
  }
  const manifest=JSON.parse(readFileSync(join(project,'package.json'),'utf8'));
  const lock=JSON.parse(readFileSync(join(project,'package-lock.json'),'utf8'));
  assert.equal(manifest.name,'qomposerchat');
  assert.equal(lock.packages[''].name,manifest.name);
  assert.equal(lock.version,manifest.version);
  assert.equal(lock.packages[''].version,manifest.version);
  assert.deepEqual(lock.packages[''].bin,manifest.bin);
  for (const name of ['qomposerchat','orbit-code']) {
    const cli=execFileSync(process.execPath,[join(project,manifest.bin[name]),'--help'],{encoding:'utf8',windowsHide:true});
    assert.match(cli,/Usage: qomposerchat /);
    assert.match(cli,/QomposerChat/);
    assert.doesNotMatch(cli,legacy);
    assert.doesNotMatch(cli,/orbit-code/);
  }
});

test('the Warm Ivory mark is shared by the rail, React header, sign-in page and badge',()=>{
  const icon=readFileSync(join(project,'assets/icon.svg'),'utf8').replaceAll('\r\n','\n').trim();
  assert.match(icon,/fill="#faf6ec"/);
  assert.match(icon,/stroke="#e09a24".*stroke-linecap="round"/);
  assert.match(icon,/stroke="#193732".*stroke-linejoin="round"/);
  assert(read(web+'index.html').includes(Buffer.from(icon).toString('base64')));
  const source=read(pkg+'dsh-client-ui-primitives/lib/client.js');
  const component=source.slice(source.indexOf('const FISH_LOGO_VIEWBOX'),source.indexOf('function ReadOnlyArtwork('));
  const mark=new Script(component+'\nFishLogo({size:24})').runInNewContext({
    orbitReact:{createElement:(tag,props,...children)=>({tag,props,children})},
  });
  assert.equal(mark.props['aria-hidden'],'true');
  assert.equal(mark.props.viewBox,'0 0 30 30');
  const [tile,rim,arc,bubble,dot]=mark.children.map(child=>child.props);
  assert.equal(tile.fill,'#faf6ec');
  assert.equal(rim.strokeOpacity,'0.18');
  assert.equal(arc.strokeLinecap,'round');
  assert.equal(bubble.strokeLinejoin,'round');
  assert.equal(bubble.strokeWidth,'2.55');
  assert.equal(dot.fill,'#e09a24');
  assert.doesNotMatch(component,/stroke-(?:width|opacity|linecap|linejoin)/);
  const badge=read(pkg+'dsh-experimental-badge-skill-bundle/docs/preview.svg');
  const signin=read(pkg+'dsh-client-remote-connection/lib/index.js');
  for(const element of icon.match(/<(?:path|circle) [^>]+\/>/g)){
    assert(badge.includes(element));
    assert(signin.includes(element));
  }
});

test('install icons use opaque ivory through the edges and the maskable inset',async()=>{
  const sharp=createRequire(join(runtime,'package.json'))('sharp');
  for(const file of ['apple-touch-icon.png','icon-192.png','icon-512.png','icon-maskable-512.png']){
    const {data,info}=await sharp(join(runtime,web,file)).raw().toBuffer({resolveWithObject:true});
    assert.equal(info.channels,3,file);
    const size=info.width, pad=file.includes('maskable') ? 64 : 0;
    const position=value=>pad+Math.floor(value*(size-2*pad)/30);
    const pixel=(x,y)=>data.readUIntBE(3*(position(y)*size+position(x)),3);
    assert.equal(pixel(6.85,14.5),0x193732,file+' bubble');
    assert.equal(pixel(20.1,21.1),0xe09a24,file+' dot');
    const edge=position(3);
    for(let y=0;y<size;y++) for(let x=0;x<size;x++){
      if(Math.min(x,y,size-1-x,size-1-y)<edge && data.readUIntBE(3*(y*size+x),3)!==0xfaf6ec)
        assert.fail(file+' has an unexpected border at '+x+','+y);
    }
  }
});

test('install metadata, sidebar, home, sign-in and runtime title use the new identity',()=>{
  const client=name=>read(pkg+'dsh-client-'+name+'/lib/client.js');
  const manifest=JSON.parse(read(web+'manifest.webmanifest'));
  assert.equal(manifest.name,'QomposerChat');
  assert.equal(manifest.short_name,manifest.name);
  assert.equal(manifest.theme_color,'#193732');
  assert.match(read(web+'index.html'),/apple-mobile-web-app-title" content="QomposerChat"/);
  assert.match(read(web+'index.html'),/<title>QomposerChat<\/title>/);
  const entry=read(web+'index.html').match(/src="\.\/(assets\/index-[\w-]+\.js)"/)[1];
  assert.match(read(web+entry),/\.wordmark,"QomposerChat"/);
  for (const file of ['favicon.svg','favicon-dark.svg']) {
    assert.equal(read(web+file),readFileSync(join(project,'assets/icon.svg'),'utf8').replaceAll('\r\n','\n').trim());
    assert.match(read(web+file),/aria-label="QomposerChat"/);
    assert.match(read(web+file),/#e09a24/);
  }
  for (const {src,sizes} of [...manifest.icons,{src:'apple-touch-icon.png',sizes:'180x180'}]) {
    const png=readFileSync(join(runtime,web,src));
    assert.equal(png.toString('ascii',1,4),'PNG');
    assert.equal(png.readUInt32BE(16)+'x'+png.readUInt32BE(20),sizes);
  }
  assert.match(client('ui-layout'),/productTitle=`QomposerChat`/);
  assert.match(client('ui-primitives'),/QomposerChat/);
  assert.match(client('ui-conversation'),/qc-hero-mark/);
  assert.match(client('ui-conversation'),/hero\.headline":`What are we building\?`/);
  assert.doesNotMatch(client('ui-conversation'),/HERO_SWIM/);
  assert.doesNotMatch(client('ui-brand-official'),/PixelWhale|breach-atlas/);
  assert.match(client('ui-brand-official'),/sidebar\.brand\.name/);
  const signin=read(pkg+'dsh-client-remote-connection/lib/index.js');
  assert.equal(signin.split('</svg><span>Qomposer<span>Chat</span></span>').length-1,2);
  assert.match(signin,/authenticationTitle \+ " — QomposerChat"/);
  const assets=pkg+'dsh-skill-badge/assets/';
  const badge=readFileSync(join(runtime,assets,'qomposerchat-badge.png'));
  assert.equal(badge.toString('ascii',1,4),'PNG');
  for (const name of ['dsh-badge','orbit-code-badge','qomposerchat-badge']) {
    assert.match(read(assets+name+'.md'),/Powered by QomposerChat/);
    assert.deepEqual(readFileSync(join(runtime,assets,name+'.png')),badge);
  }
  assert.match(read(pkg+'dsh-skill-badge/lib/index.js'),/name: "qomposerchat-badge"/);
});
