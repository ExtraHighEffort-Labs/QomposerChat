// Run after package:win. The app gets a private profile and Windows tools
// only. No executable, fixture or runtime code is resolved through this repo.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { environment, base } from './harness.js';
import { project } from '../scripts/harness.js';

const assertOutside = dir => {
  const path = relative(project,dir);
  assert(isAbsolute(path) || path.startsWith('..\\'), 'Choose a scratch folder outside the checkout');
};
assert.equal(process.platform,'win32');
assert.equal(process.env.DSH_PRO_OFFLINE,'1');
const app = JSON.parse(readFileSync(join(project,'package.json'),'utf8')).version;
const assets = join(project,'dist/release/v'+app);
const zip = join(assets,'qomposerchat-v'+app+'-win-x64.zip');
assert(existsSync(zip),'Run package:win first');
const sys = join(process.env.SystemRoot,'System32');
const windowsPS = join(sys,'WindowsPowerShell/v1.0/powershell.exe');
// Resolve the optional test shell before stripping the child process PATH.
const shell = process.argv.includes('--ps7') ? spawnSync(join(sys,'where.exe'),['pwsh.exe'],
  {encoding:'utf8',windowsHide:true}).stdout.trim().split(/\r?\n/)[0] : windowsPS;
assert(shell && isAbsolute(shell),'The requested PowerShell host is missing');
const scratch = resolve(base);
assertOutside(scratch);
mkdirSync(scratch,{recursive:true});
const root = mkdtempSync(join(scratch,'w-'));
const cwd = join(root, 'project');
const dir = join(root, 'QC App');
const data = join(root, 'data');
const command = join(dir,'bin/qomposerchat.cmd');
const profile = environment(root,'http://127.0.0.1:9');
const env = {...profile, PATH: [sys,dirname(sys),dirname(windowsPS)].join(';'),
  npm_config_offline:'true',npm_config_registry:profile.DEEPSEEK_BASE_URL,PNPM_DISABLE_SELF_UPDATE_CHECK:'1',
  DSH_PRO_OFFLINE:'1',QOMPOSERCHAT_HOME:data,DSH_PRO_REMOTE:'on'};
const opts = {cwd,env,windowsHide:true,encoding:'utf8',timeout:180000};
const read = file => readFileSync(file,'utf8');
function run(file,args,options={}) {
  const p=spawnSync(file,args,{...opts,...options});
  if (p.error) throw p.error;
  if (p.status!==0) throw Error('Process exited '+p.status+': '+(p.stderr||p.stdout).slice(0,900).replace(/https?:\S+/g,'[address]'));
  return p.stdout.trim();
}
function cmd(args) {
  for (const s of [command,...args]) assert(!/["%!\r\n]/.test(s));
  return ['/d','/s','/c','"'+[command,...args].map(s=>'"'+s+'"').join(' ')+'"'];
}
const cli = (...args)=>run(env.ComSpec,cmd(args),{windowsVerbatimArguments:true});
const current = ()=>JSON.parse(read(join(dir,'current.json')));
const active = ()=>join(dir,'releases',current().current);

async function web() {
  writeFileSync(join(data,'cordis.patch.yml'),JSON.stringify([
    {id:'llm-deepseek',config:{baseURL:env.DEEPSEEK_BASE_URL}},
    {id:'llm-deepseek-account',disabled:true},{id:'llm-retry',disabled:true},
    {id:'session-title-llm',disabled:true},
  ]));
  const child=spawn(env.ComSpec,cmd(['web','--port','0','--no-open']),
    {cwd,env,windowsHide:true,windowsVerbatimArguments:true,stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  let output='', errors='';
  child.stdout.setEncoding('utf8').on('data',s=>{output+=s;});
  child.stderr.setEncoding('utf8').on('data',s=>{errors+=s;});
  try {
    let url;
    const deadline=Date.now()+40000;
    while (!url && child.exitCode===null && Date.now()<deadline) {
      await delay(100);
      url=output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?=\s)/)?.[0];
    }
    assert(url,'Loopback web startup failed. '+errors.replace(/https?:\S+/g,'[address]').slice(0,300));
    const get=(path,headers)=>fetch(new URL(path,url),{headers,redirect:'manual',signal:AbortSignal.timeout(8000)});
    const login=await get(url);
    assert([302,303].includes(login.status));
    const cookie=login.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
    const home=await get('/',{cookie});
    const html=await home.text();
    assert.equal(home.status,200);
    assert(html.includes('<title>QomposerChat</title>'));
    const icon=read(join(project,'assets/icon.svg')).replaceAll('\r\n','\n').trim();
    assert(html.includes(Buffer.from(icon).toString('base64')),'Wrong app icon');
    const stamp=JSON.parse(read(join(active(),'manifest.json')));
    assert(html.includes('name="orbit-version" content="'+app+'"'));
    assert(html.includes('name="orbit-build" content="'+stamp.buildId+'"'));
    assert(html.includes('__DSH_BOOT__')&&html.includes('orbit-chat'));
    assert(existsSync(join(data,'profiles','web')),'No web profile created');
    assert(!errors,'Unexpected web stderr');
    console.log('Web: HTTP 200 on loopback, Warm Ivory SVG, authenticated boot manifest, app version and build verified');
  } finally {
    // Only the fresh cmd.exe job and its descendants belong to this smoke test.
    if (child.exitCode===null && child.pid)
      spawnSync(join(sys,'taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:10000});
    await closed;
  }
}

// Build a second real tree under a synthetic version. Only fixture preparation
// uses Python. The installer and the installed CLI never need it.
function upgradeFixture() {
  const update=join(root,'update');
  mkdirSync(update);
  const v=app.split('.');
  v[2]=String(Number(v[2])+1);
  const next=v.join('.');
  const archive=join(update,'qomposerchat-v'+next+'-win-x64.zip');
  run('python.exe',['-I','-c',[
    'import sys,zipfile',
    'src,dst,old,new,build=sys.argv[1:]',
    'with zipfile.ZipFile(src) as files, zipfile.ZipFile(dst,"w",zipfile.ZIP_DEFLATED,compresslevel=1) as out:',
    ' for path in files.namelist():',
    '  data=files.read(path)',
    '  if path.endswith("/runtime/node_modules/@deepseek-ai/dsh-base/intelligence/version.js") or path.split("/",1)[1]=="manifest.json":',
    '   data=data.replace(old.encode(),new.encode()).replace(build.encode(),b"1234567890abcdef")',
    '  out.writestr(path.replace("v"+old+"-win-x64/","v"+new+"-win-x64/",1),data)',
  ].join('\n'),zip,archive,app,next,JSON.parse(read(join(active(),'manifest.json'))).buildId],{env:process.env});
  writeFileSync(join(update,'SHA256SUMS.txt'),createHash('sha256').update(readFileSync(archive)).digest('hex')+
    '  qomposerchat-v'+next+'-win-x64.zip\n');
  console.log(cli('update','--from-local',update,'--version','v'+next));
  assert.equal(current().previous,'v'+app);
  assert.equal(current().current,'v'+next);
  assert.equal(cli('--version'),'QomposerChat v'+next+' (build 1234567890abcdef)');
  console.log(cli('rollback'));
  assert.equal(current().current,'v'+app);
  assert.equal(current().previous,'v'+next);
}

try {
  mkdirSync(cwd);
  assert.equal(spawnSync(join(sys,'where.exe'),['node.exe'],opts).status,1);
  assert.equal(spawnSync(join(sys,'where.exe'),['pnpm.exe'],opts).status,1);
  assert(!existsSync(join(root,'node_modules')));
  const boot=run(shell,['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',
    join(assets,'install.ps1'),'-FromLocal',assets,'-InstallDir',dir,'-NoPathModify']);
  console.log(boot.split('\n')[0]);
  assert.equal(current().pathAdded,false);
  const initial=cli('--version');
  console.log(initial);
  assert(initial.startsWith('QomposerChat v'+app+' (build '));
  const psCli=['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',join(dir,'bin/qomposerchat.ps1')];
  assert.equal(run(shell,[...psCli,'--version']),initial);
  assert.match(cli('--help'),/qomposerchat <command>/);
  assert.match(cli('plugin','--help'),/--profile/);
  assert.match(cli('--profile','headless','--help'),/headless/i);
  assert.equal(cli('memory','list'),'No saved project memory.');
  assert.equal(cli('checkpoints','list'),'[]');
  const bundled=join(active(),'node/node.exe');
  const worker=join(active(),'runtime/node_modules/@deepseek-ai/dsh-base/intelligence/worker.js');
  const probe=run(bundled,['--no-global-search-paths','-e',
    'const req=require("node:module").createRequire(process.argv[1]);'+
    'const {parse,Lang}=req("@ast-grep/napi");console.log(req("typescript").version,parse(Lang.TypeScript,"let a=1").root().kind())',
    worker]);
  assert.equal(probe,'5.9.3 program');
  assert.equal(run(join(active(),'node/pnpm/pnpm.exe'),['--version']),'12.15.0');
  assert.match(cli('plugin','--profile','web','--version'),/\b12\.15\.0\b/);
  // Test the fallback only after proving Node sees our disposable profile.
  const defaultEnv={...env};
  delete defaultEnv.QOMPOSERCHAT_HOME;
  delete defaultEnv.DSH_HOME;
  assert.equal(run(bundled,['-p','require("node:os").homedir()'],{env:defaultEnv}),root);
  assert.equal(run(shell,[...psCli,'memory','list'],{env:defaultEnv}),'No saved project memory.');
  const fallback=join(root,'.qomposerchat');
  assert.equal(read(join(fallback,'.qomposerchat-home')),fallback);
  console.log('Both shims and the private default home verified in a synthetic user profile');
  console.log('Isolated CLI: no node or pnpm on PATH, compiler, native parser, plugin manager, headless, memory and checkpoints passed');
  await web();
  assert(!existsSync(join(root,'.dsh')) && !existsSync(env.DSH_HOME));
  writeFileSync(join(data,'preserve.txt'),'private fixture');
  if (!process.argv.includes('--install-only')) upgradeFixture();
  assert.equal(cli('--version'),initial);
  console.log(cli('uninstall'));
  assert(!existsSync(dir));
  assert.equal(read(join(data,'preserve.txt')),'private fixture');
  assert(existsSync(join(data,'profiles/web')));
  assert(!existsSync(join(root,'.dsh')) && !existsSync(env.DSH_HOME));
  assert(existsSync(join(fallback,'.qomposerchat-home')));
  assert(!existsSync(join(fallback,'profiles')));
  console.log('Both test homes preserved. No stock .dsh directory created.');
} finally {
  rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  assert(!existsSync(root));
}
