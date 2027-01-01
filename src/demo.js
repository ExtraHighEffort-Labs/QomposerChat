import { reviewHistoryMark } from './checkpoints.js';
import { loadDemos, publishDemo } from './demo-store.js';
import { checkStatic, demoSettings, fail, readAsset } from './demo-target.js';
import { captureDemo, verifyRows } from './demo-runner.js';

export function demoTrace(status,rows=[],durationMs=0,stale=false) {
  return {status,stale,durationMs,viewports:new Set(rows.map(row=>row.viewport)).size,
    screenshots:rows.filter(row=>row.png).length,skipped:rows.filter(row=>row.skipped).length,
    errors:rows.reduce((n,row)=>n+row.consoleErrors.length+row.pageErrors.length+row.failed+row.blocked,0)};
}

function present(record,settings,load) {
  const {id,at,revision,durationMs}=record;
  const rows=verifyRows(settings,record.rows);
  const exercised=[],skipped=[];
  rows.forEach((row,index)=>(row.png?exercised:skipped).push(index));
  return {id,at,revision,durationMs,exercised,skipped,...(load?{rows}:{})};
}

// Manifest paths never cross the review API. Recheck native access and the
// exact bytes of all served assets, including previously missing resources.
async function checkAssets(root,manifest,access) {
  if (!manifest.length) return ()=>true;
  const allowed=await access(manifest.map(entry=>entry.file));
  return ()=>{
    if (!allowed()) return false;
    try { return manifest.every(({file,version})=>readAsset(root,file).version===version); }
    catch { return false; }
  };
}

export async function reviewDemo(request,{scope,access,readable,attached,quiet,signal,log},capture=captureDemo) {
  const {action,revision}=request;
  const started=performance.now();
  const mark=reviewHistoryMark(scope);
  const current=()=>!signal.aborted && readable() && attached() && reviewHistoryMark(scope)===mark;
  const permitted=()=>current() && quiet();
  try {
    const saved=await loadDemos(scope);
    if (!readable()) fail('forbidden');
    const {settings,configuration,record}=saved;
    if (action==='demoInspect') {
      let stale=!current() || !!record && (record.revision!==revision || record.mark!==mark);
      if (record && !stale) {
        const assets=await checkAssets(scope.root,record.manifest,access);
        stale=!assets() || !current();
      }
      if (!readable() || !saved.current()) fail('conflict');
      return {settings,configuration,stale,ready:current() && quiet(),
        evidence:!record || stale ? null : present(record,settings,request.load)};
    }
    if (configuration!==request.configuration || !saved.current()) fail('conflict');
    if (!current()) fail('stale');
    if (!quiet()) fail('busy');
    if (action==='demoSave') {
      const next=demoSettings(request);
      await checkStatic(scope.root,next,access);
      const updated=await publishDemo(scope,configuration,{settings:next},permitted);
      return {configuration:updated.configuration,settings:updated.settings,stale:false,ready:true,evidence:null};
    }
    if (action!=='demoCapture' || settings.mode==='off') fail();
    await checkStatic(scope.root,settings,access);
    if (!permitted() || !saved.current()) fail('stale');
    const result=await capture({scope,settings,access,signal});
    const assets=await checkAssets(scope.root,result.manifest,access);
    const confirm=await access([]);
    const guard=()=>permitted() && assets() && confirm();
    if (!guard()) fail('stale');
    const bundle={...result,revision,mark,at:new Date().toISOString()};
    const updated=await publishDemo(scope,configuration,{bundle},guard);
    if (!guard()) fail('stale');
    const evidence=present(updated.record,settings,true);
    log(demoTrace(evidence.skipped.length?'partial':'captured',result.rows,result.durationMs));
    return {configuration,settings,evidence,stale:false,ready:true};
  } catch (error) {
    const code=['invalid','busy','forbidden','stale','timeout','limit','conflict'].includes(error.code)?
      error.code:'unavailable';
    if (action==='demoCapture') log(demoTrace(code,[],Math.round(performance.now()-started),code==='stale'));
    fail(code);
  }
}
