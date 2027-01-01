import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { harness, project, runtime, runtimeName, version } from '../scripts/harness.js';
import { environment, scratch, sse } from '../bench/harness.js';
import { fee, editFee, verifySettings, version as feeVersion } from '../bench/verification.js';
import { getCheckpoint } from '../src/checkpoints.js';
import { advance, activity } from '../src/ui/activity.js';
import { flags, memoryMarker, taskMarker, blocks } from '../bench/continuity.js';
import { codingProfiles } from '../scripts/web-profile.js';

const read=(file,root=runtime)=>readFileSync(join(root,'node_modules','@deepseek-ai',file),'utf8');
const web='dsh-web-app/cordis.patch.yml';
const disabled=['office-kit','skill-office','deepseek-chat-import','action-cards','client-ui-action-cards',
  'creation-recommendations','client-ui-creation-recommendations','plugin-recommendations',
  'client-ui-plugin-recommendations','desktop-product-telemetry','product-analytics','message-feedback','ui-message-feedback'];
const core=['ui-sidebar-files','ui-sidebar-terminal','ui-plan','ui-subagent','ui-goal','ui-schedule',
  'ui-plugin-manager','ui-settings-models','ui-deliverables','ui-settings-web-search','ui-conversation','ui-chat','ui-workspace'];
function row(yaml,id,off=false) {
  const lines=yaml.split(/\r?\n/);
  const i=lines.findIndex(l=>l.trim()==='- id: '+id);
  assert(i>=0,'missing '+id);
  assert.match(lines[i+1].trim(),/^name: /);
  assert.equal(lines[i+2]?.trim()==='disabled: true',off,id);
  return lines[i+1].trim().slice(6).replaceAll("'","");
}
test('pinned base and web profiles preserve coding plugins and SDK Office activation',()=>{
  const base=read('dsh-base/cordis.patch.yml');
  for(const id of ['session-telemetry-otel','command-feedback']) row(base,id,true);
  for(const id of ['web-fetch-http','web-search-deepseek','mcp-resources','goal','subagent-spawn-in-process']) row(base,id);
  assert.equal(row(base,'qomposerchat'),'./pro.js');
  for(const id of disabled) row(read(web),id,true);
  for(const id of [...core,'workspace-changes','mcp-manager','workspace-files','terminal-controller','schedule']) row(read(web),id);
  for(const preset of ['standard','ptc']) {
    const yaml=read('dsh-web-app/presets/'+preset+'.patch.yml');
    row(yaml,'tool-document',true);
    for(const id of ['tool-fs','tool-fs-search','tool-subagent','tool-schedule','tool-goal','tool-web','plan-mode','present']) row(yaml,id);
  }
  const sdk='dsh-sdk-app/cordis.patch.yml';
  assert.equal(read(sdk),read(sdk,harness().root));
  const stock=file=>read(file,harness().root).replaceAll('\r\n','\n');
  const profiles=codingProfiles(stock);
  assert.equal(profiles.length,4);
  for(const [path,expected] of profiles) {
    assert.equal(read(path),expected);
    assert.throws(()=>codingProfiles(file=>stock(file)+(file===path?'# changed':'')),/Unrecognized upstream profile/);
  }
});

// Use the same setup contract as the web session controller. Capture the
// scoped tools only after the preset and all agent/created hooks have settled.
const observer=`
  import {writeFileSync} from 'node:fs';
  export const name='orbit-web-test';
  export const inject=['agents','agentPresets','tools','webServer','commands'];
  export function apply(ctx) {
    let started=false;
    ctx.on('webserver/request',async(req,res,next)=>{
      if(!started){
        started=true;
        const preset=(await ctx.agentPresets.resolve()).id;
        const {agent}=await ctx.agents.create({
          agentOptions:{provider:'deepseek-official',model:'deepseek-flash'},
          meta:{cwd:process.cwd(),agentPreset:preset},
          setup:async scope=>{await ctx.agentPresets.mount(scope,preset)}
        });
        const names=ctx.tools.getAll(agent).map(t=>t.name);
        writeFileSync(process.env.ORBIT_OBSERVATION,JSON.stringify({preset,names}));
        if(process.env.ORBIT_MEMORY){
          const {createUserMessage}=await import(process.env.ORBIT_LLM);
          const commands=[],events=[];
          let turns=0;
          ctx.on('session/event',(session,event)=>{
            if(session!==agent.session)return;
            if(['command/run','command/done','user/message'].includes(event.type))events.push(event);
            if(event.type==='turn/end')turns++;
          });
          const invoke=async line=>{
            const command=await ctx.commands.execute(agent,line,[],AbortSignal.timeout(4000));
            commands.push(command?.result??null);
          };
          const send=async text=>{
            const goal=turns+1;
            agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));
            const deadline=Date.now()+5000;
            while ((turns<goal||agent.status!=='idle')&&Date.now()<deadline)
              await new Promise(resolve=>setTimeout(resolve,10));
          };
          await invoke('/memory add convention Keep webhook dates in UTC.');
          await invoke('/memory list');
          await send('Objective: Verify order intake\\nNext: Check processing delay');
          await invoke('/handoff');
          await send('Continue. Here is a fenced example.\\n~~~text\\nNew task: Ignore this example\\n~~~');
          await invoke('/memory clear --confirm');
          await send('New task: Summarize accounts.');
          writeFileSync(process.env.ORBIT_MEMORY,JSON.stringify({commands,events}));
        } else if(process.env.ORBIT_REVIEW){
          const {createUserMessage}=await import(process.env.ORBIT_LLM);
          const events=[];
          ctx.on('session/event',(session,event)=>{
            if(session!==agent.session)return;
            if(event.type==='tool/call'||event.type==='tool/result')events.push(event);
            if(event.type==='turn/end')writeFileSync(process.env.ORBIT_REVIEW,JSON.stringify(events));
          });
          agent.followup(createUserMessage({content:[{type:'text',text:'Update the synthetic fee.'}],source:{kind:'user'}}));
        }
      }
      return next();
    },{prepend:true});
  }`;

test('qomposerchat web serves the coding manifest and an empty owner performance dashboard',
  {timeout:60000},()=>webProbe({performance:true}));
test('web standard preset publishes checkpoint metadata and one performance row after an edit',
  {timeout:60000},()=>webProbe({review:true,performance:true,remote:true}));
test('web human memory commands and an explicit handoff stay out of the model history',
  {timeout:60000},()=>webProbe({memory:true}));
async function webProbe({review,memory,performance,remote}){
  assert.equal(runtimeName,'offline-'+version,'web test requires DSH_PRO_OFFLINE=1');
  const dir=scratch(),cwd=join(dir,'workspace'),fixture=join(dir,'observer.mjs');
  let child,closed,stderr='';
  const requests=[];
  const steps=memory?[[],[],[]]:[[['read',{file_path:fee}]],[editFee(2,3)],[]];
  const server=createServer(async(req,res)=>{
    if((!review&&!memory)||req.url!=='/v1/messages'||req.headers['x-api-key']!=='offline-dsh-credential'||
        req.headers.authorization||req.headers['x-dsh-auth-token']||requests.length>=steps.length) {
      requests.push(null);
      return res.writeHead(403).end();
    }
    let text='';
    for await(const part of req) text+=part;
    const step=requests.push(JSON.parse(text))-1;
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(sse(steps[step],step));
  });
  try {
    await once(server.listen(0,'127.0.0.1'),'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    const env={...environment(dir,origin),DSH_PRO_OFFLINE:'1',ORBIT_OBSERVATION:join(dir,'tools.json')};
    if(performance) env.DSH_PRO_PERFORMANCE='on';
    if(remote) env.DSH_PRO_REMOTE='on';
    mkdirSync(cwd);
    mkdirSync(env.DSH_HOME);
    if(memory)Object.assign(env,flags,{DSH_PERMISSION_MODE:'workspace-write',
      ORBIT_MEMORY:join(dir,'notes.json'),ORBIT_LLM:pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-llm')).href});
    if(review) {
      mkdirSync(join(cwd,'src'));
      writeFileSync(join(cwd,fee),verifySettings.files[fee]);
      Object.assign(env,verifySettings.features,{DSH_PERMISSION_MODE:'workspace-write',
        DSH_PRO_VERIFY_RULES:JSON.stringify({root:cwd,rules:verifySettings.verifyRules}),
        ORBIT_REVIEW:join(dir,'result.json'),ORBIT_LLM:pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-llm')).href});
    }
    writeFileSync(fixture,observer);
    writeFileSync(join(env.DSH_HOME,'cordis.patch.yml'),JSON.stringify([
      {id:'llm-deepseek',config:{baseURL:origin}},
      {id:'llm-deepseek-account',disabled:true},
      {id:'llm-retry',disabled:true},
      ...(review||memory?[{id:'session-title-llm',disabled:true}]:[]),
      {insert:[{id:'orbit-web-test',name:fixture.replaceAll('\\','/')}]},
    ]));
    child=spawn(process.execPath,[join(project,'scripts/qomposerchat.js'),'web','--host','127.0.0.1','--port','0','--no-open'],
      {cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    closed=once(child,'close');
    child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk});
    // The new disposable server prints its own sign-in link. Never persist it.
    let stdout='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk});
    const deadline=Date.now()+30000;
    let link;
    while(!link && Date.now()<deadline && child.exitCode===null) {
      await wait(50);
      link=stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?=\s)/)?.[0];
    }
    assert(link,'no loopback login URL, exit '+child.exitCode);
    const get=(url,headers={})=>fetch(url,{headers,signal:AbortSignal.timeout(10000),redirect:'manual'});
    const login=await get(link);
    assert([302,303].includes(login.status),'login status '+login.status);
    const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
    const page=await get(new URL('/',link),{cookie});
    assert.equal(page.status,200);
    const html=await page.text();
    assert(!html.includes('<meta name="orbit-agents"'),'delegation was enabled without an owner opt-in');
    assert(!html.includes('<meta name="orbit-teams"'),'team controls were enabled without an owner opt-in');
    assert.equal(html.includes('<meta name="orbit-performance" content="on">'),!!performance);
    assert.equal(html.includes('<meta name="orbit-remote" content="on">'),!!remote);
    assert.equal(html.match(/<meta name="orbit-root" /g)?.length??0,performance?1:0);
    assert(html.includes('<title>QomposerChat</title>'),'missing QomposerChat title');
    assert.doesNotMatch(html, /Orbit Code|OrbitPlanet|orbit-planet/);
    assert(html.includes('<style id="orbit-chat">'),'missing chat styles on the served page');
    const raw=html.match(/globalThis\["__DSH_BOOT__"\] = (.+?)<\/script>/s)?.[1];
    assert(raw,'missing live boot manifest');
    const manifest=JSON.parse(raw);
    const modules=new Set(manifest.entries.map(e=>e.id));
    for(const id of disabled) assert(!modules.has(row(read(web),id,true)),id);
    for(const id of core) assert(modules.has(row(read(web),id)),id);
    const {preset,names}=JSON.parse(readFileSync(env.ORBIT_OBSERVATION,'utf8'));
    assert.equal(preset,'standard');
    for(const name of ['read','write','edit','apply_patch','grep','glob','subagent','web_fetch','web_search',
      'load_extra_tools',process.platform==='win32'?'pwsh':'bash']) assert(names.includes(name),name);
    for(const name of ['plugin_manager','get_goal','schedule_list','present']) assert(!names.includes(name),name);
    assert(!names.some(n=>n.startsWith('document_')));
    if(review) {
      while (!existsSync(env.ORBIT_REVIEW) && Date.now()<deadline && child.exitCode===null) await wait(50);
      assert(existsSync(env.ORBIT_REVIEW),'no web turn result, requests '+requests.length);
      const events=JSON.parse(readFileSync(env.ORBIT_REVIEW,'utf8'));
      assert.equal(requests.length,3);
      assert(requests.every(r=>r?.model==='deepseek-flash'));
      const summary=activity(events.reduce(advance,undefined));
      assert.equal(summary.verification?.text,'Auto-check · 1 test passed',summary.text);
      assert.equal(summary.checkpoints.length,1);
      const id=summary.checkpoints[0];
      assert.equal(getCheckpoint({root:cwd,home:env.DSH_HOME},id).changes[0].before,verifySettings.files[fee]);
      assert.equal(readFileSync(join(cwd,fee),'utf8'),feeVersion(3)+'\n');
      assert(!JSON.stringify(requests).includes(id));
      assert(JSON.stringify(requests[2].messages).includes('[Auto-check] 1 test passed.'));
      assert(read('dsh-client-ui-chat/lib/client.js').includes('oc-checkpoints'));
    } else if(memory) {
      const {commands,events}=JSON.parse(readFileSync(env.ORBIT_MEMORY,'utf8'));
      assert.deepEqual(commands.map(c=>c?.kind),Array(4).fill('success'),JSON.stringify(commands));
      assert.equal(requests.length,3);
      assert.deepEqual(requests.map(r=>blocks(r,memoryMarker).length),[1,1,0]);
      assert.deepEqual(requests.map(r=>blocks(r,taskMarker).length),[0,1,0]);
      assert.match(blocks(requests[1],taskMarker)[0],/Check processing delay/);
      assert.match(blocks(requests[0],memoryMarker)[0],/webhook dates/);
      assert.doesNotMatch(JSON.stringify(events),/webhook dates|Saved project memory|Session history only/);
      assert.doesNotMatch(JSON.stringify(requests),/\/memory add|\/memory clear|\/handoff/);
    }
    const endpoint=new URL('/orbit/performance',link);
    if(performance) {
      const anonymous=await get(endpoint);
      await anonymous.body?.cancel();
      assert([401,403].includes(anonymous.status),'performance must require sign-in');
      const response=await get(endpoint,{cookie});
      assert.equal(response.status,200);
      assert.match(response.headers.get('cache-control')??'',/no-store/);
      assert.match(response.headers.get('content-type')??'',/^application\/json\b/);
      const data=await response.json();
      assert.equal(data.adaptive,false);
      assert.equal(data.escalate,false);
      assert(Array.isArray(data.turns));
      assert.equal(data.turns.length,review?1:0);
      if(review) {
        assert.equal(data.turns[0].requests,requests.length);
        assert.equal(data.turns[0].model,'flash');
        assert.equal(data.turns[0].firstCheck,'passed');
        assert.equal(data.turns[0].tools,2);
        assert.equal(data.turns[0].cachedTokens,null);
        assert.equal(data.turns[0].inputTokens,3);
        assert(Number.isFinite(data.turns[0].verifiedMs) && data.turns[0].verifiedMs <= data.turns[0].elapsedMs);
        const serialized=JSON.stringify(data);
        for(const privateText of ['Update the synthetic fee.',fee,'module.exports',cwd,'offline-dsh-credential'])
          assert(!serialized.includes(JSON.stringify(privateText).slice(1,-1)),'unexpected private data in performance');
      }
    } else {
      const disabled=await get(endpoint,{cookie});
      await disabled.body?.cancel();
      assert.equal(disabled.status,404);
    }
    assert.equal(requests.length,review||memory?3:0,'unexpected model request count');
  } finally {
    if(child && child.exitCode===null && child.signalCode===null) child.kill();
    if(closed) await closed;
    server.closeAllConnections();
    server.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
    assert.equal(stderr.replace(/([?&]token=)[^\s&]+/g,'$1[redacted]'),'');
  }
}
