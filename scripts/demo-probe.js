import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

// Exercise the shipped modules on a disposable checkpoint. No browser,
// provider, project config or existing QomposerChat home is needed.
export async function demoProbe(runtime) {
  const load=name=>import(pathToFileURL(join(runtime,'node_modules','@deepseek-ai','dsh-base',name+'.js')));
  const {configured,demoEnabled}=await load('features');
  const {parseReviewRequest}=await load('review-route');
  const {checkTarget,getReviewTurn,saveCheckpoint}=await load('checkpoints');
  const {reviewDemo}=await load('demo');
  const flags={DSH_PRO_CHECKPOINTS:'on',DSH_PRO_REVIEW:'on',DSH_PRO_DEMO:'on'};
  assert(demoEnabled(configured(flags,true)));
  for (const key of Object.keys(flags)) assert(!demoEnabled(configured({...flags,[key]:'off'},true)));
  assert(!demoEnabled(configured({})));
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-demo-'));
  try {
    const scope={root:join(dir,'site'),home:join(dir,'home'),sessionId:'demo-check',turn:1};
    mkdirSync(scope.root);
    const file='index.html',after='<p>Fixture</p>';
    writeFileSync(join(scope.root,file),after);
    await saveCheckpoint({...scope,review:true,changes:[{file,before:null,after}]});
    const {changes,revision}=getReviewTurn(scope,1);
    const pin={revision,sessionId:scope.sessionId,turn:1};
    const inspect={action:'demoInspect',...pin,load:false};
    const context={scope,access:async()=>()=>true,readable:()=>true,quiet:()=>true,
      signal:new AbortController().signal,attached(){
        try {return checkTarget(scope.root,changes[0]).version===changes[0].afterVersion;}
        catch {return false;}
      }};
    const parse=req=>parseReviewRequest(JSON.stringify(req));
    const initial=await reviewDemo(parse(inspect),context);
    assert.equal(initial.settings.mode,'off');
    assert(!existsSync(join(scope.home,'pro','demos')));
    const save={...pin,action:'demoSave',configuration:initial.configuration,
      mode:'static',target:file,routes:['/'],viewports:['desktop'],timeoutMs:15000};
    for (const target of ['../index.html','file:///tmp/test','https://example.invalid/'])
      assert.throws(()=>parse({...save,target}),{code:'invalid'});
    assert.throws(()=>parseReviewRequest(JSON.stringify(inspect).replace('{','{"load":true,')),{code:'invalid'});
    await reviewDemo(parse(save),context);
    assert.equal((await reviewDemo(inspect,context)).stale,false);
    writeFileSync(join(scope.root,file),'<p>Changed</p>');
    assert.equal((await reviewDemo(inspect,context)).stale,true);
    return {validation:true,stale:true,disabled:true,browserLaunched:false};
  } finally {rmSync(dir,{recursive:true,force:true,maxRetries:4});}
}
