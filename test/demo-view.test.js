import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { transformSync } from 'esbuild';
import { parseReviewRequest } from '../src/review-route.js';
import { reviewTurn } from '../src/ui/review-view.js';

const script=new Script(transformSync(readFileSync(new URL('../src/ui/demo-panel.jsx',import.meta.url),'utf8'),
  {loader:'jsx',format:'cjs'}).code);
const revision='3'.repeat(64),pin={sessionId:'chat',turn:1,revision};
const saved={configuration:'4'.repeat(64),settings:{mode:'static',target:'index.html',
  routes:['/'],viewports:['desktop'],timeoutMs:15000},ready:true,stale:false,evidence:null};

test('the review only exposes UI evidence for enabled individual revisions',()=>{
  const data={...pin,files:[],added:0,removed:0};
  assert.equal(reviewTurn('chat',1,data).demo,false);
  assert.equal(reviewTurn('chat',1,{...data,demo:true}).demo,true);
  assert.equal(reviewTurn('chat',0,{...data,demo:true,turn:0}).demo,false);
});

test('rendered controls never auto-capture, recheck before expansion and discard stale screenshots', async()=>{
  const module={},hooks=[],calls=[];
  let i, effects, nodes, result=saved, shown=0;
  const window=new EventTarget(),document=new EventTarget();
  const dialog={showModal(){shown++}};
  const React={
    Fragment:'fragment', useId:()=>String(i++), useCallback:fn=>fn,
    useState(value){
      const pos=i++;
      if (!(pos in hooks))hooks[pos]=value;
      return [hooks[pos],next=>{hooks[pos]=typeof next==='function'?next(hooks[pos]):next;}];
    },
    useRef:value=>hooks[i++]??={current:value},
    useEffect(fn,deps){
      const pos=i++,old=hooks[pos];
      // request has a stable real React identity for a given review pin.
      if (!old || deps.some((d,k)=>typeof d!=='function' && d!==old.deps[k])){
        effects.push(()=>{old?.cleanup?.();hooks[pos]={deps,cleanup:fn()};});
      }
    },
    createElement(type,props,...children){
      if(typeof type==='function')return type(props);
      if(type==='dialog')props.ref.current=dialog;
      const node={type,...props,children:children.flat()};
      nodes.push(node);return node;
    },
  };
  script.runInNewContext({module,window,document,React,AbortController,setTimeout,clearTimeout,
    setInterval:()=>1,clearInterval:()=>{},require:name=>{
      assert.equal(name,'./review-api.js');
      return {reviewRequest:async body=>{
        calls.push(parseReviewRequest(JSON.stringify(body)));
        return result;
      }};
    }});
  function render(){
    i=0;effects=[];nodes=[];
    module.exports.DemoPanel({view:pin,busy:false});
    for (const fn of effects)fn();
  }
  const button=name=>nodes.find(n=>n.type==='button' && n.children.includes(name));
  render();
  assert.equal(calls.length,0);
  nodes.find(n=>n.type==='details').onToggle({currentTarget:{open:true}});
  render();await setImmediate();render();
  assert.deepEqual(calls.map(r=>r.action),['demoInspect']);
  const row={viewport:'desktop',route:0,png:'fixture',status:200,consoleErrors:['log'],pageErrors:['message']};
  const evidence={id:'a',revision,at:new Date().toISOString(),rows:[row],exercised:[0],skipped:[],durationMs:100};
  result={...saved,evidence};
  await button('Verify UI').onClick();render();
  assert.deepEqual(calls.at(-1),{...pin,action:'demoCapture',configuration:saved.configuration});
  assert.ok(button('Re-capture'));
  assert.ok(nodes.some(n=>n.type==='img' && n.src==='data:image/png;base64,fixture'));
  const expand=()=>nodes.find(n=>n['aria-label']==='Expand Desktop · /');
  result={...saved,evidence:{...evidence,rows:undefined}};
  await expand().onClick();render();
  assert.equal(shown,1);
  result={...saved,stale:true,evidence:null};
  await expand().onClick();render();
  assert.equal(shown,1);
  assert.ok(!nodes.some(n=>n.type==='img'));
  assert.ok(nodes.some(n=>n.children.includes('Outdated — re-verify after edits')));
  assert.equal(calls.filter(x=>x.action==='demoCapture').length,1);
});
