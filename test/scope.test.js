import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, runtime } from '../scripts/harness.js';
import { scratch } from '../bench/harness.js';

test('scope lifecycle excludes child, remote, profiled and unrelated agents and disposes parent registrations', async t => {
  const previous = Object.fromEntries(['DSH_HOME','DSH_PRO_MODE','DSH_PRO_TRACE','DSH_PRO_SEARCH','DSH_PRO_GUIDANCE']
    .map(key=>[key,process.env[key]]));
  t.after(()=>{
    for(const [key,value] of Object.entries(previous)) {
      if (value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  });
  Object.assign(process.env,{DSH_HOME:scratch(),DSH_PRO_MODE:'tools',DSH_PRO_TRACE:'0',
    DSH_PRO_SEARCH:'expression',DSH_PRO_GUIDANCE:'evidence'});
  const {installIntelligence} = await import(pathToFileURL(join(runtime,'node_modules/@deepseek-ai/dsh-base/intelligence/plugin.js')));
  const {default:Sandbox} = await import(pathToFileURL(harness(runtime).resolve('@deepseek-ai/dsh-fs-sandbox')));
  const callbacks = {}, available = new Set(), services = new Map(), guards = [], disposers = [];
  let section, disabled;
  installIntelligence({
    systemPrompt:{getSectionOrder:()=>1500,section:s=>{section=s;}},
    fs:Object.create(Sandbox.prototype),
    tools:{get:name=>name!==disabled && ['read','grep'].includes(name),guard:fn=>guards.push(fn)},
    workingDirectory:{host:s=>s.remote},
    provide:(name,service)=>services.set(name,service),
    get:name=>services.get(name),
    on:(event,fn)=>{
      const earlier=callbacks[event];
      callbacks[event]=args=>{earlier?.(args);fn(args);};
    },
    effect:fn=>{disposers.push(fn());},
  });
  function create(id,provider,header={},remote) {
    const agent = {id,session:{id,header,remote},model:{current:()=>({provider})},
      ctx:{tools:{register:tool=>{available.add(tool.name);return ()=>available.delete(tool.name);}}}};
    callbacks['agent/created']({agent});
    return agent;
  }
  const prompt=agent=>section.text({agent});
  assert.equal(prompt(), '');
  assert.equal(prompt(create('child','deepseek-account',{parentSession:'parent'})), '');
  assert.equal(prompt(create('remote','deepseek-official',{},'remote')), '');
  assert.equal(prompt(create('unrelated','fixture')), '');
  services.set('orbitAgents',{isProfile:agent=>agent.id==='profiled'});
  const profiled=create('profiled','deepseek-account');
  assert.equal(prompt(profiled),'');
  assert.equal(available.size,0);
  callbacks['agent/disposed']({agent:profiled});
  const parent = create('parent','deepseek-account');
  // The resume guard is always installed to discard an interrupted fix
  // after opt-out. It must leave ordinary calls and registrations alone.
  assert.equal(services.has('orbitReview'),false);
  assert.equal(typeof services.get('orbitReviewFollowup').runTurn,'function');
  assert.ok(guards.length && guards.every(guard=>guard({agent:parent,name:'read'})===undefined));
  assert.match(prompt(parent),/Static callers/);
  for (disabled of ['read','grep']) assert.equal(prompt(parent),'');
  disabled=undefined;
  parent.session.remote='host';
  assert.equal(prompt(parent),'');
  parent.session.remote=undefined;
  const current=parent.model.current;
  parent.model.current=()=>({provider:'fixture'});
  assert.equal(prompt(parent),'');
  parent.model.current=current;
  assert.deepEqual([...available].sort(),['explore_codebase','understand_symbol']);
  callbacks['agent/disposed']({agent:parent});
  assert.equal(prompt(parent),'');
  assert.equal(available.size,0);
  create('new-parent','deepseek-official');
  assert.equal(available.size,2);
  for (const dispose of disposers.reverse()) await dispose?.();
  assert.equal(available.size,0);
});
