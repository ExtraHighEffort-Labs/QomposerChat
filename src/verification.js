import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { projectCheckPlan } from './project-checks.js';
import { verificationPlan, verificationOutcome } from './verify-rules.js';
import { failureAdvice } from './failure-recovery.js';
import SandboxPwshExecutor from '@deepseek-ai/dsh-pwsh-sandbox';
import SandboxBashExecutor from '@deepseek-ai/dsh-bash-sandbox';

const shell = process.platform==='win32' ? 'pwsh' : 'bash';
const Executor = shell==='pwsh' ? SandboxPwshExecutor : SandboxBashExecutor;
const maxChecks = 6;

function permitted(ctx,agent,root) {
  const session=agent.session;
  const policy=ctx.get('sandboxPolicy')?.resolve({session});
  return ctx.get('shell') instanceof Executor && (policy?.mode==='workspace-write' || policy?.mode==='read-only') &&
    policy.workspaceRoot===root && !ctx.workingDirectory.host(session) &&
    realpathSync.native(ctx.workingDirectory.get(session))===root;
}

// This is another native invocation on the same step. No parent escalation,
// background request, new model tool, synthesized approval or shell fallback.
async function runCheck(ctx,exec,state,root,{command,timeoutMs},current) {
  const agent=exec.agent;
  const id='orbit-verify-'+randomUUID();
  const definition=ctx.tools.get(shell,agent);
  if (!definition || !exec.toolStep.declares(definition) || !permitted(ctx,agent,root) || (current && !current()))
    return {blocked:true};
  const deadline=AbortSignal.timeout(timeoutMs);
  const signal=AbortSignal.any([exec.signal,state.controller.signal,deadline]);
  const args={command,workdir:root,timeoutMs,description:'Verify the affected workspace files'};
  state.verifying={id,root,definition,valid:input=>!current || (current() &&
    input?.command===command && input.workdir===root && input.timeoutMs===timeoutMs)};
  try {
    const batch=await ctx.tools.execute({agent,signal,toolStep:exec.toolStep,
      calls:[{type:'tool-call',id,name:shell,arguments:JSON.stringify(args)}]});
    const result=batch.results[0]?.result;
    const value=result?.value;
    if (deadline.aborted) return {timedOut:true};
    if (!result || result.isError || value?.sandbox?.mode!=='read-only' || value.sandbox.denied || value.sandbox.runnerFailed ||
        !permitted(ctx,agent,root)) return {blocked:true};
    if (value.timedOut) return {timedOut:true};
    if (value.kind!=='foreground'||value.aborted||value.stopped||value.signal||value.cwd!==root ||
        !['full','partial'].includes(value.sandbox.enforcement)) return {};
    // Never recover hidden text from a replaced, redacted or spilled projection.
    if (result.content.length!==1 || result.content[0].type!=='text' ||
        result.content[0].text!==definition.output.render(args,value)[0]?.text) return {};
    return {text:result.content[0].text,exitCode:value.exitCode,timedOut:value.timedOut,
      truncated:value.stdout.truncated || value.stderr.truncated};
  } catch {
    return deadline.aborted ? {timedOut:true} : {blocked:true};
  } finally { delete state.verifying; }
}

function message(outcome,advice) {
  const n=outcome.status==='passed' ? outcome.passed : outcome.failed;
  const label={passed:'passed',failed:'failed',blocked:'blocked by the tool or environment',
    timeout:'timed out',unknown:'could not confirm test totals',skipped:'skipped at the turn limit'}[outcome.status];
  return '[Auto-check] '+(n ? n+(n===1?' test ':' tests '):'')+label+'.'+(advice?'\n'+advice:'');
}

export function installVerification(ctx,states,features) {
  const rules=process.env.DSH_PRO_VERIFY_RULES;
  // An explicitly configured launcher always owns verification, including
  // an empty, invalid or non-matching set of rules.
  const setup=rules===undefined && features.DSH_PRO_TEST_SETUP==='on';
  if (features.DSH_PRO_VERIFY!=='on' || (!rules && !setup)) return;
  const home=setup && resolveDshHome();
  ctx.provide('orbitVerification',{matches(exec) {
    const current=states.get(exec.agent)?.verifying;
    return !!current && exec.callId===current.id && exec.definition===current.definition;
  }});
  // Recheck after the native pre-execution and approval waterfalls. A policy
  // may tighten while a prompt is outstanding. Hosts never inherit this grant.
  ctx.tools.guard(exec=>{
    const current=states.get(exec.agent)?.verifying;
    if (current && exec.callId===current.id && (exec.host!==undefined || exec.parent!==undefined ||
        exec.definition!==current.definition || !permitted(ctx,exec.agent,current.root) || !current.valid(exec.arguments)))
      return 'Verification scope changed.';
  });
  return async (exec,state,root,files)=>{
    if (state.profiled) return;
    const turn=state.turn;
    const saved=setup && await projectCheckPlan({home,root},files);
    const plan=setup ? saved?.plan : verificationPlan(rules,root,files);
    if (!plan?.length || state.verifying || turn!==state.turn) return;
    if (state.verification?.turn!==state.turn) state.verification={turn:state.turn,count:0};
    const budget=state.verification;
    const start=performance.now();
    let outcome={status:'skipped'}, advice, ran=0, passed=0;
    if (budget.count+plan.length<=maxChecks) {
      for (const rule of plan) {
        if (exec.signal.aborted || state.controller.signal.aborted) return;
        budget.count++;
        ran++;
        const check=await runCheck(ctx,exec,state,root,rule,saved?.current);
        if (exec.signal.aborted || state.controller.signal.aborted || state.turn!==budget.turn) return;
        outcome=verificationOutcome(check);
        if (features.DSH_PRO_RECOVERY && outcome.status!=='unknown' &&
            (outcome.status!=='passed' || ran===plan.length)) {
          if (state.failureRecovery?.turn!==state.turn) state.failureRecovery={turn:state.turn};
          advice=failureAdvice(state.failureRecovery,{...check,command:rule.command,
            blocked:outcome.status==='blocked',exitCode:outcome.status==='passed'?0:check.exitCode||1});
        }
        if (outcome.status!=='passed') break;
        passed+=outcome.passed;
        outcome={status:'passed',passed,failed:0};
      }
    }
    state.log('verification',{...outcome,ran,advised:!!advice,ms:performance.now()-start});
    return {outcome,message:message(outcome,advice)};
  };
}
