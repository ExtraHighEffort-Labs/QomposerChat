#!/usr/bin/env node
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { run } from '../bench/harness.js';
import { harness, runtime, version } from './harness.js';
import { doctorIdentity, latestReport } from './report.js';
import { evidenceGuidance } from '../src/intelligence/search.js';
import { contextMarker } from '../src/intelligence/first.js';
import { allOff, configured, demoEnabled } from '../src/features.js';
import { measureHygiene } from '../bench/hygiene.js';
import { editProbe } from '../bench/edit-probe.js';
import { recoveryProbe } from '../bench/recovery.js';
import { verificationProbe } from '../bench/verification.js';
import { continuityProbe } from '../bench/continuity.js';
import { agentConcurrency } from '../src/agent-host.js';
import { extensionStatus } from '../src/profile-extension.js';

const features = configured(process.env, true);
const reviewEnabled=!!(features.DSH_PRO_CHECKPOINTS && features.DSH_PRO_REVIEW);
const review={enabled:reviewEnabled,demo:demoEnabled(features),fixes:reviewEnabled && !!features.DSH_PRO_REVIEW_FIX,
  projectTests:!!(features.DSH_PRO_VERIFY && features.DSH_PRO_TEST_SETUP)};
const delegation = {enabled:!!features.DSH_PRO_AGENTS,webOnly:true,
  teams:!!(features.DSH_PRO_AGENTS && features.DSH_PRO_TEAMS),
  compare:!!(features.DSH_PRO_AGENTS && features.DSH_PRO_TEAMS && features.DSH_PRO_COMPARE),
  profiles:!!(features.DSH_PRO_AGENTS && features.DSH_PRO_PROFILES),
  roleExtensions:features.DSH_PRO_AGENTS && features.DSH_PRO_PROFILES ? extensionStatus() : 'off',
  concurrency:features.DSH_PRO_AGENTS ? agentConcurrency(process.env.DSH_PRO_AGENT_CONCURRENCY) : undefined};
const [action, ...args] = process.argv.slice(2);
const releaseDir = process.env.DSH_PRO_RELEASE_DIR;
const managed = !!(features.DSH_PRO_REMOTE && releaseDir);
const dsh = action==='web' && managed ? undefined : harness(runtime);
const mode = process.env.DSH_PRO_MODE ?? 'off';
const search = process.env.DSH_PRO_SEARCH ?? 'off';
const guidance = process.env.DSH_PRO_GUIDANCE ?? 'off';
const context = process.env.DSH_PRO_CONTEXT ?? 'off';
if (!['off','first'].includes(context)) throw Error('Unknown DSH_PRO_CONTEXT');
if (!['off','shadow','auto','tools','hybrid'].includes(mode)) throw Error('Unknown DSH_PRO_MODE');
if (!['off','smart','expression'].includes(search)) throw Error('Unknown DSH_PRO_SEARCH');
if (!['off','evidence'].includes(guidance)) throw Error('Unknown DSH_PRO_GUIDANCE');
if (action === 'stage-update') {
  if (process.env.DSH_PRO_OFFLINE!=='1' || !managed || args.length)
    throw Error('stage-update requires DSH_PRO_OFFLINE=1, DSH_PRO_REMOTE=on and DSH_PRO_RELEASE_DIR, without arguments');
  const {releaseStore}=await import('./releases.js');
  const store=await releaseStore(releaseDir,{create:true});
  console.log(JSON.stringify(await store.stage(runtime)));
} else if (action==='web' && managed) {
  const {serveManaged}=await import('./managed-web.js');
  process.exitCode=await serveManaged(releaseDir,args);
} else if (action === 'memory') {
  const {resolveDshHome} = await import(pathToFileURL(dsh.resolve('@deepseek-ai/dsh-home-paths')));
  const {memoryCommand} = await import('../src/memory-commands.js');
  try { console.log(await memoryCommand(args,{home:resolveDshHome(),root:process.cwd()})); }
  catch (error) { console.error(error.message); process.exitCode=1; }
} else if (action === 'checkpoints') {
  const {resolveDshHome} = await import(pathToFileURL(dsh.resolve('@deepseek-ai/dsh-home-paths')));
  const { checkpoints } = await import('./checkpoints.js');
  try { await checkpoints(args, {home:resolveDshHome(),root:process.cwd()}); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (action === '--doctor') {
  // A real request intercepted locally, never an authenticated provider call.
  const acp = process.env.DSH_BENCH_ACP;
  const probeSearch = search === 'expression' ? search : 'smart';
  const probe = await run({ pro: true, mode: 'hybrid', search:probeSearch, guidance, context, trace: true, acp, features:{...allOff,...features},
    prompt: 'Which file calls estimateWindow?',
    files: { 'clock.ts': 'export function estimateWindow() { return 90217; }',
      'use.ts': 'import {estimateWindow as check} from "./clock";\nexport const n = check();' },
    beforeReply: index => index===0 ? delay(500) : undefined,
    steps: [[['grep',{pattern:'estimateWindow'}]],[['understand_symbol', {symbol:'estimateWindow'}],['explore_codebase',{query:'estimate window'}]]],
  });
  const report = latestReport(join(probe.dir,'home'));
  const initial = probe.requests[0];
  const tools = initial.tools.filter(t => ['explore_codebase','understand_symbol'].includes(t.name)).map(t => t.name);
  const body = probe.requests[2].messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
  const firstContext = initial.messages.flatMap(m=>m.content).filter(b=>b.text?.startsWith(contextMarker) &&
    b.text.includes('Definition clock.ts:1') && /use\.ts:2:\d+  check\(\)/.test(b.text)).length===1;
  const map = firstContext || initial.messages.some(m => m.content.some(b => b.text?.includes('clock.ts:1 estimateWindow')));
  const callers = body.some(b => !b.is_error && b.content[0].text.includes('callers — use.ts:2'));
  const intelligentSearch = report.search.serialized===1 && body.some(b => !b.is_error && b.content[0].text.includes('use.ts:2 via check'));
  const expression = report.search.serializedExpressions===1 && body.some(b =>
    !b.is_error && b.content[0].text.endsWith('use.ts:2 via check()'));
  const lookup = body.some(b => !b.is_error && b.content[0].text.includes('clock.ts:1 estimateWindow'));
  const expectedGuidance = probeSearch === 'expression' && guidance === 'evidence';
  const guidedRequests = probe.requests.filter(r => r.system?.includes(evidenceGuidance)).length;
  const active = probe.requests.every(r => (r.system ?? '').split(evidenceGuidance).length === 1 + Number(expectedGuidance)) &&
    tools.length === 2 && map && callers && lookup && intelligentSearch && report.mapsInRequests === 1 &&
    firstContext === (context === 'first') && report.first.serialized === Number(firstContext) &&
    expression === (probeSearch === 'expression');
  assert.deepEqual(report.runtime.features,features,'Runtime switches differ from CLI');
  const hygieneProbe = await measureHygiene(acp,true);
  const editCheck = await editProbe(acp);
  const recovery = await recoveryProbe(acp);
  // The synthetic probe owns its rules and exercises both opt-ins. Do not
  // execute a command or inspect a checkpoint from the operator's workspace.
  const {summary:verification} = await verificationProbe(acp);
  const continuity = await continuityProbe(acp);
  const { adaptiveProbe } = await import('../bench/adaptive-runtime.js');
  const adaptive = await adaptiveProbe({acp});
  const {demoProbe}=await import('./demo-probe.js');
  const demo=await demoProbe(runtime);
  console.log(JSON.stringify({ product:'QomposerChat', ...doctorIdentity(report.runtime), runtime, version, features, delegation, review,
    adaptive:{enabled:!!features.DSH_PRO_ADAPTIVE,
      escalate:!!(features.DSH_PRO_ADAPTIVE && features.DSH_PRO_ESCALATE),performance:!!features.DSH_PRO_PERFORMANCE},
    remote:{enabled:!!features.DSH_PRO_REMOTE,managed,webOnly:true}, configuredMode: mode, configuredSearch: search, configuredGuidance: guidance,
    configuredTrace: process.env.DSH_PRO_TRACE === '1', configuredContext:context,
    isolatedProbe: { client: acp ? 'ACP v2' : 'SDK', mode:'hybrid', build: report.runtime.buildId,
      tools, map, firstContext, callers, lookup, intelligentSearch, probeSearch, expression, guidedRequests, active,
      hygieneProbe, editCheck, recovery, verification, continuity, adaptive, demo, toolHistory: report.toolHistory, stats: report.lastIndex, report: report.file } }, null, 2));
  assert(active, 'The isolated hybrid turn did not deliver the complete probe. Inspect the report.');
} else if (action === '--report') {
  const {resolveDshHome} = await import(pathToFileURL(dsh.resolve('@deepseek-ai/dsh-home-paths')));
  try { console.log(JSON.stringify(latestReport(resolveDshHome(), args[0]), null, 2)); }
  catch (error) {
    console.error(error.code === 'ENOENT' ? 'No reports. Enable DSH_PRO_TRACE=1 with an active mode for one session.' : error.message);
    process.exitCode = 1;
  }
} else {
  // The installed entry exports its launcher. Keep the server in this
  // process so the owner of the CLI also owns its shutdown and stdio.
  const {runCli} = await import(pathToFileURL(dsh.bin));
  await runCli();
}
