import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { roleExtension } from '../examples/role-extension.mjs';
import { sse } from '../bench/harness.js';
import { delegate, withProfileWeb } from '../bench/profile-web.js';

const files={'message.txt':'Visible message\n','protected.txt':'Waterfall denial\n','guarded.txt':'Guard denial\n',
  '.orbit/roles.json':JSON.stringify({version:1,roles:[{name:'Role',instructions:'Check this.',preset:'read'}]})};
const read=file_path=>['read',{file_path}];
const send=(res,index,calls)=>res.writeHead(200,{'Content-Type':'text/event-stream'}).end(sse(calls,index));

test('a read-only profile neither activates automatic navigation nor logs paths, even when both are enabled',
  {timeout:60000},async()=>{
    const paths={'decl.ts':'export function estimateWindow(){return 90217}\n',
      'hidden-caller.ts':"import {estimateWindow} from './decl'; estimateWindow();\n"};
    await withProfileWeb(paths,{navigationTrace:true,respond(body,res,index){
      assert.deepEqual(body.tools.map(t=>t.name),['read']);
      assert(!JSON.stringify(body).includes('hidden-caller.ts'));
      send(res,index,index===0?[read('decl.ts')]:[]);
    }},async web=>{
      const state=await web.postProfiles();
      const job=delegate(state,'builtin-reader','8'.repeat(32),{task:'Which file calls estimateWindow? Inspect decl.ts.'});
      await web.postProfiles(job);
      assert.equal((await web.terminal(job.id)).status,'completed');
      const trace=web.traces().find(rows=>rows.some(r=>r.event==='profile'));
      assert(trace?.length);
      assert(trace.every(row=>['loaded','input','usage','profile','delegation'].includes(row.event)));
      assert.doesNotMatch(JSON.stringify(trace),/decl\.ts|hidden-caller|estimateWindow|90217/);
      assert.equal(web.attempts(),2);
    });
  });

test('read-only source retains per-file guards, rejects writer grants and never allocates a checkout',
  {timeout:90000},async()=>{
    const requests=[];
    await withProfileWeb(files,{readOnly:true,parentPolicy:true,respond(body,res,index){
      requests.push(body);
      send(res,index,index===0?[read('protected.txt'),read('guarded.txt'),read('message.txt')]:[]);
    }},async web=>{
      const post=web.postProfiles;
      const initial=await post();
      assert.equal(initial.sources.length,1);
      assert.equal(initial.sources[0].writable,false);
      assert.deepEqual([...initial.sources[0].tools].sort(),['glob','grep','read']);
      const preview={action:'preview',kind:'project',sourceId:web.sourceId};
      assert.deepEqual(await post(preview,409),{error:'permission_denied'});
      const id='e'.repeat(32);
      assert.deepEqual(await post(delegate(initial,'builtin-implementer',id,{files:['message.txt']}),409),
        {error:'permission_denied'});
      assert.equal(web.attempts(),0);
      await post(delegate(initial,'builtin-reader',id));
      const run=await web.terminal(id);
      assert.equal(run.status,'completed',run.code);
      assert.equal(run.requests,2);
      assert.equal(run.branch,undefined);
      assert.equal(requests.length,2);
      assert.deepEqual(requests[0].tools.map(t=>t.name),['read']);
      const results=requests[1].messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
      assert.deepEqual(results.map(b=>!!b.is_error),[true,true,false]);
      assert.doesNotMatch(JSON.stringify(requests),/Guard denial|Waterfall denial/);
      assert.match(JSON.stringify(results),/Visible message/);
      assert.deepEqual(readdirSync(web.pool),[]);
      const {initial:history}=await web.restart();
      const restored=history.runs.find(r=>r.id===id);
      assert.equal(restored.preset,'read');
      assert(!restored.branch);
      assert.equal(web.attempts(),2);
    });
  });

test('disabling a preset revokes both the pending model continuation and the queued run',
  {timeout:90000},async()=>{
    let response;
    await withProfileWeb(files,{concurrency:1,respond(body,res,index){
      assert.equal(index,0);
      response=res;
    }},async web=>{
      const post=web.postProfiles;
      const initial=await post();
      const first='a'.repeat(32),queued='b'.repeat(32);
      await post(delegate(initial,'builtin-reader',first));
      const until=Date.now()+15000;
      while(!response && Date.now()<until) await wait(35);
      assert(response,'first request did not start');
      await post(delegate(initial,'builtin-reader',queued));
      assert.equal((await web.agents()).runs.find(r=>r.id===queued).status,'queued');
      await post({action:'preset',revision:initial.revision,preset:'read',enabled:false});
      const before=await web.terminal(first),after=await web.terminal(queued);
      assert.equal(before.status,'cancelled');
      assert.equal(after.status,'cancelled');
      const drained=Date.now()+7000;
      while((!response.destroyed || !web.events().some(row=>row.reason)) && Date.now()<drained) await wait(30);
      assert(response.destroyed,'held provider stream was not aborted');
      assert.equal(after.requests,0);
      assert.equal(web.attempts(),1);
      assert.equal(web.events().filter(r=>r.reason).length,1);
      assert.deepEqual(readdirSync(web.pool),[]);
    });
  });

test('a Team edit-only role rejects missing assigned files before the first model attempt',
  {timeout:60000},()=>withProfileWeb(files,{teams:true},async web=>{
    const snapshot=await web.postProfiles();
    const plan={id:'a'.repeat(32),sourceId:web.sourceId,title:'Check existence',minutes:3,requestLimit:12,concurrency:1,
      tasks:[
        {id:'t1',role:'implementer',title:'Change',brief:'Edit the target.',files:['missing.js'],gate:'completion',check:null,dependsOn:[]},
        {id:'t2',role:'reviewer',title:'Review',brief:'Verify edits.',files:[],gate:'approval',check:null,dependsOn:['t1']},
      ]};
    const profiles={revision:snapshot.revision,sourceRevision:snapshot.sources[0].revision,
      bindings:[{taskId:'t1',roleId:'builtin-implementer'}]};
    await web.post({action:'start',plan,profiles});
    const deadline=Date.now()+25000;
    let state;
    do {
      state=await web.post();
      if (!state.busy) break;
      await wait(55);
    } while(Date.now()<deadline);
    assert.equal(state.teams[0].status,'failed');
    assert.equal(state.teams[0].code,'permission_denied');
    assert.equal(web.attempts(),0);
    web.unchanged();
  }));

test('only a launcher-approved extension imports through the real web host and copies start disabled',
  {timeout:90000},async()=>{
    const bytes=roleExtension(),digest=createHash('sha256').update(bytes).digest('hex');
    for(const approved of ['0'.repeat(64),digest]){
      await withProfileWeb(files,{extension:{approved,bytes}},async web=>{
        const post=web.postProfiles;
        const initial=await post();
        const preview={action:'preview',kind:'extension'};
        if(approved===digest){
          const {preview:pack}=await post(preview);
          assert.equal(pack.digest,digest);
          assert.equal(pack.roles.length,1);
          const state=await post({action:'import',kind:'extension',revision:initial.revision,index:0,digest});
          const imported=state.roles.find(r=>r.origin==='extension');
          assert.equal(imported.enabled,false);
          assert.equal(imported.name,pack.roles[0].name);
          assert.equal(imported.instructions,pack.roles[0].instructions);
        }else{
          assert.deepEqual(await post(preview,409),{error:'untrusted'});
          assert.equal((await post()).revision,initial.revision);
        }
        assert.equal(web.attempts(),0);
        assert.deepEqual(readdirSync(web.pool),[]);
      });
    }
  });
