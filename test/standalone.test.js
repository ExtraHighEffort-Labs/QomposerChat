import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { standaloneHome } from '../bin/qomposerchat.mjs';
import { pinnedNode } from '../scripts/package-release.js';
import { environment, scratch } from '../bench/harness.js';
import { project, runtime } from '../scripts/harness.js';

const local = process.platform === 'win32';
const sha = data => createHash('sha256').update(data).digest('hex');
const installer = join(project,'install.ps1');
const tag = 'v0.1.2';
const name = 'qomposerchat-'+tag+'-win-x64';
const sys = process.env.SystemRoot;
const script = file => readFileSync(join(project, file));

test('standalone home is separate, respects both overrides, and expands ~ before launching',()=>{
  const profile=resolve('user'), cwd=resolve('project');
  const choose=env=>standaloneHome(env,profile,cwd);
  assert.equal(choose({}),join(profile,'.qomposerchat'));
  assert.equal(choose({DSH_HOME:'own',QOMPOSERCHAT_HOME:'  '}),join(cwd,'own'));
  assert.equal(choose({DSH_HOME:'stock',QOMPOSERCHAT_HOME:'~/dedicated'}),join(profile,'dedicated'));
  assert.equal(choose({DSH_HOME:profile}),profile);
});

test('portable node rejects untrusted files and linked paths before execution',{skip:!local},()=>{
  const base=scratch(), source=join(base,'bin'), alias=join(base,'alias');
  try {
    mkdirSync(source);
    writeFileSync(join(source,'node.exe'),'not the approved executable');
    assert.throws(()=>pinnedNode(source),/pinned/);
    symlinkSync(source,alias,'junction');
    assert.throws(()=>pinnedNode(alias),/without links/);
  } finally { rmSync(base,{recursive:true,force:true}); }
});

test('the offline build resolves the compiler, parser and native binding below dsh-base',{skip:!local},()=>{
  const dir=join(runtime,'node_modules/@deepseek-ai/dsh-base');
  const req=createRequire(join(dir,'intelligence/worker.js'));
  for (const dependency of ['typescript','@ast-grep/napi','@ast-grep/napi-win32-x64-msvc']) {
    assert(req.resolve(dependency).startsWith(join(dir,'node_modules')+'\\'));
  }
  const {parse,Lang}=req('@ast-grep/napi');
  assert.equal(parse(Lang.TypeScript,'let ready = true').root().kind(),'program');
  assert.equal(req('typescript').version,'5.9.3');
});

function setup(t) {
  const base=scratch();
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const install=join(base,'app folder');
  const env={...environment(base,'http://127.0.0.1:9'),DSH_PRO_OFFLINE:'1',QOMPOSERCHAT_HOME:join(base,'data')};
  const run=(...args)=>spawnSync(join(sys,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned',...args],
    {cwd:base,env,windowsHide:true,encoding:'utf8',timeout:30000});
  const apply=(...args)=>run('-File',installer,'-InstallDir',install,'-NoPathModify','-FromLocal',base,...args);
  const {zipSync}=createRequire(join(runtime,'package.json'))('fflate');
  const fixture=(files,bad=false)=>{
    const bytes=zipSync(Object.fromEntries(Object.entries(files).map(([path,data])=>[path,Buffer.from(data)])));
    writeFileSync(join(base,name+'.zip'),bytes);
    writeFileSync(join(base,'SHA256SUMS.txt'),(bad?'0'.repeat(64):sha(bytes))+'  '+name+'.zip\n');
  };
  return {base,install,env,run,apply,fixture};
}

test('Windows installer rejects unsigned changes, traversal, duplicate destinations and wrong manifests',
  {skip:!local,timeout:90000},t=>{
    const {base,install,apply,fixture}=setup(t);
    function rejected(pattern) {
      const result=apply();
      assert.notEqual(result.status,0);
      assert.match(result.stderr,pattern);
      assert(!existsSync(install));
      assert(!existsSync(join(base,'escaped')));
    }
    fixture({[name+'/manifest.json']:'{}'},true);
    rejected(/SHA-256 mismatch/);
    for (const file of [name+'/../escaped','/escaped',name+'/C:/escaped',name+'/a\\..\\escaped',name+'/Manifest.json']) {
      fixture({[name+'/manifest.json']:'{}',[file]:'hello'});
      rejected(/Unsafe or duplicate/);
    }
    fixture({[name+'/manifest.json']:JSON.stringify({appVersion:'0.1.3',buildId:'1'.repeat(16),
      platform:'win32',arch:'x64',upstreamVersion:'0.4.0-rc.1',nodeVersion:'24.24.0'})});
    rejected(/Incompatible release manifest/);
    mkdirSync(install);
    writeFileSync(join(install,'important.txt'),'keep');
    assert.notEqual(apply().status,0);
    assert.deepEqual(readdirSync(install),['important.txt']);
  });

test('lifecycle protects the prior pointer, foreign homes and user PATH',{skip:!local},t=>{
  const {base,install,env,run}=setup(t);
  const pointer=join(install,'current.json');
  mkdirSync(join(install,'bin'),{recursive:true});
  mkdirSync(env.QOMPOSERCHAT_HOME);
  writeFileSync(join(env.QOMPOSERCHAT_HOME,'note'),'keep');
  const state=JSON.stringify({product:'QomposerChat',root:install,current:tag,previous:null,pathAdded:false});
  writeFileSync(pointer,state);
  const manage=(...args)=>run('-File',installer,'-InstallDir',install,'-NoPathModify',...args);
  for (const args of [['-Action','Update','-FromLocal',base],['-Action','Rollback'],['-Action','Uninstall','-PurgeData']]) {
    assert.notEqual(manage(...args).status,0);
    assert.equal(readFileSync(pointer,'utf8'),state);
    assert.equal(readFileSync(join(env.QOMPOSERCHAT_HOME,'note'),'utf8'),'keep');
  }
  const functions=script('install.ps1').toString().replace(/\r?\nInvoke-QcInstaller\s*$/,'');
  writeFileSync(join(base,'functions.ps1'),functions);
  const paths=run('-Command',String.raw`
    . .\functions.ps1
    $p='C:\Tools;C:\App Folder\BIN\;%SystemRoot%'
    if ((Get-QcPathChange $p 'C:\App Folder\bin' $false) -cne $p) { throw 'duplicate PATH' }
    if ((Get-QcPathChange $p 'C:\App Folder\bin' $true) -cne 'C:\Tools;%SystemRoot%') { throw 'other entries changed' }
    if ((Get-QcPathChange '' 'C:\App Folder\bin' $false) -cne 'C:\App Folder\bin') { throw 'empty PATH' }
  `);
  assert.equal(paths.status,0,paths.stderr);
});

function installedFixture(t) {
  const {base,install,env}=setup(t);
  const release=join(install,'releases',tag);
  for (const file of ['bin/qomposerchat.cmd','bin/qomposerchat.ps1']) {
    mkdirSync(join(install,'bin'),{recursive:true});
    writeFileSync(join(install,file),script(file));
  }
  mkdirSync(join(release,'bin'),{recursive:true});
  mkdirSync(join(release,'node/pnpm'),{recursive:true});
  writeFileSync(join(release,'bin/install.ps1'),script('install.ps1'));
  for (const file of ['node/node.exe','node/pnpm/pnpm.exe','.archive-sha256']) writeFileSync(join(release,file),'fixture');
  writeFileSync(join(install,'current.json'),JSON.stringify({product:'QomposerChat',root:install,current:tag,previous:null,pathAdded:false}));
  mkdirSync(env.QOMPOSERCHAT_HOME);
  writeFileSync(join(env.QOMPOSERCHAT_HOME,'note'),'keep');
  const call=args=>spawnSync(env.ComSpec,['/d','/s','/c','""'+join(install,'bin/qomposerchat.cmd')+'" '+args+'"'],
    {cwd:base,env,encoding:'utf8',windowsHide:true,windowsVerbatimArguments:true,timeout:25000});
  return {base,install,env,call};
}

test('installed command can remove its own shims without deleting user data or changing PATH',{skip:!local},t=>{
  const {base,install,env,call}=installedFixture(t);
  const invalid=call('update --version v0.1.3 --from-local "' + base + '"');
  assert.notEqual(invalid.status,0,invalid.stdout+'\n'+invalid.stderr);
  assert.match(invalid.stderr,/SHA256SUMS/);
  const result=call('uninstall');
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
  assert(!existsSync(install));
  assert.equal(readFileSync(join(env.QOMPOSERCHAT_HOME,'note'),'utf8'),'keep');
});

test('purge requires a matching standalone home marker and leaves the other home intact',{skip:!local},t=>{
  const {env,call,install}=installedFixture(t);
  const marker=join(env.QOMPOSERCHAT_HOME,'.qomposerchat-home');
  mkdirSync(env.DSH_HOME);
  writeFileSync(join(env.DSH_HOME,'keep.txt'),'separate');
  writeFileSync(marker,env.DSH_HOME);
  assert.notEqual(call('uninstall --purge-data').status,0);
  assert(existsSync(install));
  writeFileSync(marker,env.QOMPOSERCHAT_HOME);
  const result=call('uninstall --purge-data');
  assert.equal(result.status,0,result.stderr);
  assert(!existsSync(install));
  assert(!existsSync(env.QOMPOSERCHAT_HOME));
  assert.equal(readFileSync(join(env.DSH_HOME,'keep.txt'),'utf8'),'separate');
});

test('the installer downloads only from Labs and ignores GitHub login state for latest and pinned releases',{skip:!local},t=>{
  const {base,run}=setup(t);
  const library=script('install.ps1').toString().replace(/\r?\nInvoke-QcInstaller\s*$/,'');
  const probe=library+String.raw`
    $script:seen = @()
    function Get-QcDownload([string]$Uri,[string]$File) {
        if ($args.Length -or !$Uri.StartsWith('https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/')) { throw 'Unexpected request' }
        $script:seen += $Uri
        if ($File.EndsWith('SHA256SUMS.txt')) {
            [IO.File]::WriteAllText($File,('a'*64)+'  qomposerchat-v0.1.2-win-x64.zip')
        }
    }
    $env:GITHUB_TOKEN=$env:GH_TOKEN=$null
    $selection = Get-QcBundle $PSScriptRoot
    if ($selection.Tag -ne 'v0.1.2' -or $seen.Count -ne 2 -or
        $seen[0] -notlike '*/releases/latest/download/SHA256SUMS.txt' -or
        $seen[1] -notlike '*/releases/download/v0.1.2/qomposerchat-v0.1.2-win-x64.zip') { throw 'Public selection failed' }
    $env:GITHUB_TOKEN='fixture-token'
    $Version='0.1.2'
    $selection=Get-QcBundle $PSScriptRoot
    if ($seen.Count -ne 4 -or $seen[2] -notlike '*/releases/download/v0.1.2/SHA256SUMS.txt' -or
        $seen[3] -notlike '*/releases/download/v0.1.2/qomposerchat-v0.1.2-win-x64.zip') { throw 'Pinned selection failed' }
    $env:GH_TOKEN='fixture-token'
    $Version=''
    $selection=Get-QcBundle $PSScriptRoot
    if ($seen.Count -ne 6 -or $seen[4] -notlike '*/releases/latest/download/SHA256SUMS.txt') { throw 'Unexpected latest selection' }
  `;
  writeFileSync(join(base,'downloads.ps1'),probe);
  const result=run('-File',join(base,'downloads.ps1'));
  assert.equal(result.status,0,result.stderr);
  assert(!result.stdout.includes('fixture-token'));
});
