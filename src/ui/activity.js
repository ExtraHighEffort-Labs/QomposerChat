// Project only tool metadata and bounded counters from this turn. Keep the
// original output in its existing permission-aware tool card.
const investigate = new Set(['read','glob','grep']);
const changes = new Set(['write','edit','apply_patch','str_replace_editor']);
const shells = new Set(['pwsh','bash']);

function testCommand(command,shell) {
  if(typeof command!=='string'||command.length>2048)return false;
  // Accept PowerShell's leading call operator, never a chain or redirected output.
  if(shell==='pwsh')command=command.replace(/^[ \t]*&[ \t]+/,'');
  if(/[;&|$<>\r\n\x60(){}]/.test(command))return false;
  const words=command.match(/"[^"]*"(?=\s|$)|'[^']*'(?=\s|$)|\S+/g);
  if(!words)return false;
  const args=words.map(word=>word.replace(/^(["'])(.*)\1$/,'$2').replaceAll('\\','/'));
  const executable=()=>args[0]?.split('/').at(-1);
  if(/^python3?(?:\.exe)?$/i.test(executable())&&args[1]==='-I'&&
    /^c:\/tools\/agent-heavy\.py$/i.test(args[2])){
    args.splice(0,args[3]==='--bash'?4:3);
  }
  if(/^node(?:\.exe)?$/i.test(executable())){
    if(args[1]==='--test')return true;
    if(!/(?:^|\/)npm-cli\.js$/i.test(args[1]))return false;
    args.splice(0,2,'npm');
  }
  const [runner,action,script]=args;
  if(/^(?:npm(?:\.cmd)?|pnpm|yarn|bun)$/i.test(runner))
    return /^test(?::[\w.-]+)?$/i.test(action==='run'?script:action);
  if(/^(?:go|cargo|dotnet)$/i.test(runner))return action==='test';
  if(/^python3?$/i.test(runner))return action==='-m'&&script==='pytest';
  return /^(?:vitest|jest|pytest)$/i.test(runner==='npx'?action:runner);
}

function testOutcome(output,failed,exit) {
  const text=output.replace(/\x1b\[[0-9;]*m/g,'');
  let passed=0,failures=0,incomplete=false;
  const metrics=new Map();
  for(const line of text.split(/[\r\n]/)){
    const node=/^(?:#|ℹ)\s+(tests|pass|fail|cancelled)\s+(\d+)\s*$/.exec(line);
    if(node){
      const [,name,value]=node;
      if(metrics.has(name))incomplete=true;
      metrics.set(name,Number(value));
      if(name==='fail')failures ||= Number(value);
    }else if(/^\s*Tests:?\s+\d+|^=+\s+\d+|^test result:/i.test(line)){
      failures ||= Number(/\b(\d+)\s+failed\b/i.exec(line)?.[1]??0);
      if(passed)incomplete=true;
      passed=Number(/\b(\d+)\s+passed\b/i.exec(line)?.[1]??0);
      const total=/(?:,\s+(\d+) total|\((\d+)\))\s*$/.exec(line);
      if(/^\s*Tests/i.test(line)&&(!total||Number(total[1]??total[2])!==passed))incomplete=true;
    }
  }
  if(failures>0)return {status:'failed',count:failures};
  if(metrics.size){
    if(passed||metrics.get('fail')!==0||metrics.get('cancelled'))incomplete=true;
    passed=metrics.get('pass')??0;
    if(metrics.has('tests')&&metrics.get('tests')!==passed)incomplete=true;
  }
  // Windows may also print a language-mode warning alongside valid runner totals.
  if(/the command did not run|sandbox:.*(?:denied|blocked)|heavy job busy/i.test(text)||
    (!passed&&/constrained\s*language|in this language mode|sandbox.*(?:denied|blocked)|permission denied|access is denied/i.test(text)))
    return {status:'blocked'};
  if(failed||/^(?:Agent job peak .*, exit -?[1-9]|npm (?:ERR!|error\b)|not ok\b|FAIL\b|test result: FAILED\b|Test Suites: [1-9]\d* failed)/m.test(text))
    return {status:'failed'};
  if(incomplete||exit!==0||/\[output truncated|Full formatted result stored at:|\[timed out|\[still running after|omitted \d+ bytes/i.test(text))return {status:'unknown'};
  if(Number.isSafeInteger(passed)&&passed>0)return {status:'passed',count:passed};
  return {status:'unknown'};
}

const verificationStatuses=new Set(['passed','failed','blocked','unknown','skipped','timeout']);
function autoCheck({status,passed,failed}){
  if(!verificationStatuses.has(status))return;
  if(Number.isSafeInteger(failed)&&failed>0)status='failed';
  if(status==='passed'&&(!Number.isSafeInteger(passed)||passed<=0||failed!==0))status='unknown';
  const total=status==='failed'?failed:status==='passed'?passed:undefined;
  const detail=Number.isSafeInteger(total)&&total>0?' · '+count(total,'test')+' ':' ';
  const tone=status==='passed'?'passed':['failed','blocked','timeout'].includes(status)?'failed':'unknown';
  return {text:'Auto-check'+detail+(status==='timeout'?'timed out':status),tone};
}

export function advance(previous,event) {
  if (event.type!=='tool/call'&&event.type!=='tool/result')return previous;
  const {data}=event, result=data?.message;
  const rawId=data?.callId??result?.source?.callId;
  if(rawId==null)return previous;
  const id=String(rawId);
  const calls=previous?.calls??[];
  const index=calls.findIndex(c=>c.id===id);
  if(event.type==='tool/call'){
    if(index!==-1)return previous;
    if(calls.length>=256)return previous.overflow ? previous : {...previous,overflow:true};
    let args;
    if(typeof data.arguments==='string'&&data.arguments.length<=262144){
      try {args=JSON.parse(data.arguments)} catch { /* Unparseable arguments supply no detail. */ }
    }
    const name=data.name;
    const path=args?.file_path??args?.path;
    const file=(changes.has(name)||name==='read')&&typeof path==='string'&&path.length<=1024 ? path : null;
    return {...previous,calls:[...calls,{id,name,file,test:shells.has(name)&&testCommand(args?.command,name)}]};
  }
  if(index<0||!result||calls[index].done||event.surfaceOp&&event.surfaceOp!=='append')return previous;
  const call=calls[index];
  const text=shells.has(call.name)&&Array.isArray(result.content)
    ? result.content.filter(b=>b.type==='text').map(b=>b.text).join('\n') : '';
  // The upstream foreground shell omits the exit marker on a clean exit.
  const exit=Number(data.meta?.exitCode??0);
  const failed=!!(result.isError||data.error||(Number.isFinite(exit)&&exit!==0)||
    /\[(?:exit code: (?!0\])-?\d+\]|timed out|killed by signal:|stopped:)/.test(text));
  const settled={...call,done:true,failed};
  if(call.test)settled.outcome=text.length>32768 ? {status:failed?'failed':'unknown'} : testOutcome(text,failed,exit);
  const next=calls.slice();
  let verification=previous.verification;
  if(changes.has(call.name)&&!failed){
    if(typeof data.meta?.path==='string')settled.file=data.meta.path;
    const orbit=call.name!=='str_replace_editor'?data.meta?.orbit:undefined;
    if(call.name==='apply_patch'&&data.meta?.stopped===true)settled.partial=true;
    const checkpoint=orbit?.checkpoint;
    if(typeof checkpoint==='string'&&/^[a-z0-9-]{1,64}$/.test(checkpoint))settled.checkpoint=checkpoint;
    else if(orbit?.checkpointUnavailable===true)settled.noCheckpoint=true;
    verification=!settled.partial&&orbit?.verification?autoCheck(orbit.verification):undefined;
    // A test already in flight cannot certify this edit, even if its result arrives later.
    for(const [i,prior] of calls.entries()){
      if(prior.test&&!prior.stale)next[i]={...prior,stale:true};
    }
  }
  next[index]=settled;
  return {...previous,calls:next,verification};
}

const count=(n,word)=>n+' '+word+(n===1?'':'s');
export function activity(state) {
  const calls=state?.calls??[], done=calls.filter(c=>c.done&&!c.failed);
  const pending=calls.filter(c=>!c.done);
  const files=new Set(done.filter(c=>changes.has(c.name)&&c.file).map(c=>c.file));
  const reads=done.filter(c=>c.name==='read'), searches=done.filter(c=>c.name==='glob'||c.name==='grep');
  const tests=calls.filter(c=>c.test);
  const edits=done.filter(c=>changes.has(c.name));
  const verification=state?.verification;
  const checkpoints=[...new Set(edits.map(c=>c.checkpoint).filter(Boolean))];
  const labels=[];
  const error=calls.filter(c=>c.failed&&!c.test);
  if(state?.overflow)return {text:'Long run · expand for details',live:'Working'};
  if(files.size)labels.push(count(files.size,'file')+' edited');
  else if(done.some(c=>c.name==='apply_patch'&&!c.partial))labels.push('Patch applied');
  else if(!edits.length&&reads.length===1&&!searches.length)labels.push('Read '+(reads[0].file?.split(/[\\/]/).pop()||'a file'));
  else if(!edits.length&&reads.length+searches.length)labels.push([reads.length&&count(reads.length,'read'),searches.length&&
    (searches.length===1?'1 search':searches.length+' searches')].filter(Boolean).join(' · '));
  if(error.length)labels.push(count(error.length,'tool error'));
  if(done.some(c=>c.partial))labels.push('Patch stopped');
  if(done.some(c=>c.noCheckpoint))labels.push('Checkpoint unavailable');
  let check='',tone='';
  if(tests.length){
    const last=tests.at(-1).outcome;
    const earlierFailed=tests.slice(0,-1).some(t=>t.outcome?.status==='failed');
    if(!last){
      check='Test result unavailable'; tone='unknown';
    }else if(last.status==='blocked'){
      tone='failed';
      check='Test command blocked';
    }else if(last.status==='failed'){
      tone='failed';
      check=last.count?count(last.count,'test')+' failed':'Test command failed';
    }else if(last.status==='passed'){
      tone='passed';
      check=(tests.length>1?'Last run · ':'')+count(last.count,'test')+' passed';
    }else { check='Test result unavailable'; tone='unknown'; }
    if(tests.at(-1).stale){
      check='Edited after testing'; tone='unknown';
    }
    if(earlierFailed)labels.push('Earlier test failure');
  }else if(edits.length&&!verification)check='No tests observed';
  const current=pending.at(-1);
  const live=!current?'Working':current.test?'Running tests':current.name==='read'?'Reading files':
    investigate.has(current.name)?'Searching files':changes.has(current.name)?'Editing files':
    shells.has(current.name)?'Running command':current.name==='ask_user_question'?'Waiting for input':
    current.name==='subagent'?'Delegating':'Using a tool';
  return {text:labels.join(' · '),check,tone,live,verification,checkpoints};
}

// Return ranges in render order. A non-inspection action, failed call or
// different turn always terminates a group.
export function batches(rows) {
  const ranges=[];
  for(let index=0;index<rows.length;index++){
    const row=rows[index];
    if(!row||!investigate.has(row.name)||row.failed||row.turn==null)continue;
    const last=ranges.at(-1);
    if(last?.end===index&&last.turn===row.turn)last.end++;
    else ranges.push({start:index,end:index+1,turn:row.turn});
  }
  return ranges.filter(r=>r.end-r.start>1);
}
