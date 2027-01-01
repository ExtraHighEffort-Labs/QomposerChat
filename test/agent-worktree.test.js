import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { checkAgentWorktree, createAgentWorktree } from '../src/agent-worktree.js';

const id = '12ac'.repeat(8);
const windows = process.platform === 'win32';
const read = file => readFileSync(file,'utf8');

function fixture(t) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()),'orbit-wt-'));
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const root = join(dir,'source project');
  const pool = join(dir,'test pool');
  for (const path of [root,pool]) mkdirSync(path,{mode:0o700});
  const git = (cwd,...args) => execFileSync('git',['-c','user.name=Fixture',
    '-c','user.email=test@example.invalid','-c','commit.gpgsign=false',
    '-c','core.hooksPath=' + join(dir,'no-hooks'),...args],{
    cwd,windowsHide:true,encoding:'utf8',timeout:10000,env:{
      SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,HOME:dir,USERPROFILE:dir,
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(dir,'no-global'),GIT_TERMINAL_PROMPT:'0',
      GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_ATTR_NOSYSTEM:'1'
    }
  }).trimEnd();
  git(root,'init','-q','-b','main');
  const file = join(root,'hello.txt');
  writeFileSync(file,'committed\n');
  git(root,'add','hello.txt');
  git(root,'commit','-qm','fixture');
  return {dir,root,pool,git,file,options:{root,pool,id}};
}

test('local allocation pins HEAD, isolates edits and never reuses a checkout',async t => {
  const {root,pool,git,file,options} = fixture(t);
  const head = git(root,'rev-parse','HEAD');
  const result = await createAgentWorktree(options);
  const {tree,base,branch} = result;
  assert.deepEqual(result,{tree:join(pool,'orbit-' + id),base:head,branch:'orbit/' + id});
  assert.equal(realpathSync.native(tree),tree);
  assert.equal(git(tree,'branch','--show-current'),branch);
  assert.equal(git(tree,'status','--porcelain'),'');
  assert.equal(read(join(tree,'hello.txt')),'committed\n');
  writeFileSync(join(tree,'hello.txt'),'agent edit');
  assert.equal(await checkAgentWorktree({...options,...result}),true);
  assert.equal(read(file),'committed\n');
  assert.equal(git(root,'branch','--show-current'),'main');
  assert.equal(git(root,'status','--porcelain'),'');
  await assert.rejects(createAgentWorktree(options));
  const next = await createAgentWorktree({...options,id:'b'.repeat(32)});
  assert.notEqual(next.tree,tree);
  assert.equal(next.base,base);
  assert.equal(read(join(tree,'hello.txt')),'agent edit');
});

test('rejects untracked, modified, staged and hidden changes before allocation',async t => {
  const {root,git,pool,file,options} = fixture(t);
  const extra = join(root,'new.txt');
  writeFileSync(extra,'extra');
  await assert.rejects(createAgentWorktree(options),/source changes/);
  rmSync(extra);
  writeFileSync(file,'modified');
  await assert.rejects(createAgentWorktree(options),/source changes/);
  git(root,'add','hello.txt');
  await assert.rejects(createAgentWorktree(options),/source changes/);
  git(root,'update-index','--assume-unchanged','hello.txt');
  await assert.rejects(createAgentWorktree(options),/index/);
  git(root,'update-index','--no-assume-unchanged','hello.txt');
  git(root,'update-index','--skip-worktree','hello.txt');
  await assert.rejects(createAgentWorktree(options),/index/);
  assert.deepEqual(readdirSync(pool),[]);
  assert.equal(git(root,'branch','--list','orbit/*'),'');
});

test('rejects committed links and submodules even when removed from the index',async t => {
  for (const [mode,object] of [['120000','HEAD:hello.txt'],['160000','HEAD']]) {
    const {root,git,pool,options} = fixture(t);
    const hash = git(root,'rev-parse',object);
    git(root,'update-index','--add','--cacheinfo',mode + ',' + hash + ',linked');
    git(root,'commit','-qm','linked fixture');
    git(root,'update-index','--force-remove','linked');
    await assert.rejects(createAgentWorktree(options),/links or submodules/);
    assert.deepEqual(readdirSync(pool),[]);
  }
});

test('does not allocate on abort, non-local or noncanonical inputs, aliases or collisions',async t => {
  const {dir,root,pool,git,options} = fixture(t);
  const alias = join(dir,'alias');
  symlinkSync(root,alias,windows ? 'junction' : 'dir');
  for (const change of [{root:alias},{pool:alias},{root:root + sep + '.'},{root:dir},
    {pool:root},{pool:dir},{pool:join(root,'.git')},{pool:'relative'},{root:'ssh://example.invalid/x'},
    {root:'\\\\example.invalid\\share'},{id:'../project'},{id:id.toUpperCase()},{id:id + '0'},{id:[id]}]) {
    await assert.rejects(createAgentWorktree({...options,...change}));
  }
  await assert.rejects(createAgentWorktree({...options,signal:AbortSignal.abort()}),{name:'AbortError'});
  const controller = new AbortController();
  const pending = createAgentWorktree({...options,signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  git(root,'branch','orbit/' + id);
  await assert.rejects(createAgentWorktree(options));
  assert.deepEqual(readdirSync(pool),[]);
  const next = 'c'.repeat(32);
  const existing = join(pool,'orbit-' + next);
  mkdirSync(existing);
  await assert.rejects(createAgentWorktree({...options,id:next}));
  assert.deepEqual(readdirSync(existing),[]);
  assert.equal(git(root,'branch','--list','orbit/' + next),'');
});

test('ignores inherited Git selectors, global drivers and default repository hooks',async t => {
  const {dir,root,options} = fixture(t);
  const marker = join(dir,'ran');
  const command = 'echo unexpected > "' + marker.replaceAll('\\','/') + '"';
  const global = join(dir,'global');
  writeFileSync(global,'[core]\n\tfsmonitor = ' + command + '\n');
  for (const hook of ['post-checkout','reference-transaction','post-index-change']) {
    writeFileSync(join(root,'.git','hooks',hook),'#!/bin/sh\n' + command + '\n',{mode:0o755});
  }
  const injected = {GIT_DIR:dir,GIT_WORK_TREE:dir,GIT_INDEX_FILE:join(dir,'unused'),
    GIT_CONFIG_GLOBAL:global,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'core.fsmonitor',
    GIT_CONFIG_VALUE_0:command,GIT_TRACE:marker,GIT_EXEC_PATH:dir};
  const before = {...process.env};
  try {
    Object.assign(process.env,injected);
    const result = await createAgentWorktree(options);
    assert.equal(await checkAgentWorktree({...options,...result}),true);
  } finally {
    for (const key of Object.keys(injected)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
  assert(!existsSync(marker));
});

test('refuses unsafe local config and alternate object stores before invoking repository commands',async t => {
  const {root,pool,dir,options} = fixture(t);
  const marker = join(dir,'ran');
  const config = join(root,'.git','config');
  const original = read(config);
  const command = "echo unexpected > '" + marker.replaceAll('\\','/') + "'";
  for (const setting of ['[core]\nfsmonitor = ' + command,'[core]\nhooksPath = local',
    '[filter "demo"]\nprocess = ' + command,'[diff "demo"]\ntextconv = ' + command,
    '[merge "demo"]\ndriver = ' + command,'[include]\npath = config',
    '[includeIf "gitdir:**"]\npath = other','[remote "origin"]\npromisor = true',
    '[extensions]\nworktreeConfig = true','[core]\nworktree = ..']) {
    writeFileSync(config,original + '\n' + setting + '\n');
    await assert.rejects(createAgentWorktree(options),/configuration/);
  }
  writeFileSync(config,original);
  writeFileSync(join(root,'.git','objects','info','alternates'),dir + '\n');
  await assert.rejects(createAgentWorktree(options));
  assert(!existsSync(marker));
  assert.deepEqual(readdirSync(pool),[]);
});

test('rechecks repository, recorded base, branch, registration, config and directory identity',async t => {
  const {root,dir,options} = fixture(t);
  const other = fixture(t);
  const result = await createAgentWorktree(options);
  const {tree} = result;
  const check = changes => checkAgentWorktree({...options,...result,...changes});
  const admin = join(root,'.git','worktrees',basename(tree));
  assert.equal(await check(),true);
  for (const change of [{base:'0'.repeat(40)},{base:'HEAD'},{tree:root},{root:other.root},
    {pool:other.pool},{id:'a'.repeat(32)},{signal:AbortSignal.abort()}]) await assert.rejects(check(change));
  for (const [file,change] of [[join(admin,'HEAD'),'ref: refs/heads/main\n'],
    [join(admin,'gitdir'),join(root,'.git') + '\n'],[join(admin,'commondir'),'../../..\n'],
    [join(tree,'.git'),'gitdir: ' + join(other.root,'.git') + '\n'],[join(admin,'orbit-owner'),'{}'],
    [join(root,'.git','config'),'[core]\nfsmonitor = true\n']]) {
    // Git for Windows marks the checkout's .git file hidden.
    const original = join(dir,'saved');
    renameSync(file,original);
    writeFileSync(file,change);
    await assert.rejects(check());
    rmSync(file);
    renameSync(original,file);
  }
  assert.equal(await check(),true);
  const index = join(admin,'index');
  renameSync(index,join(dir,'saved-index'));
  await assert.rejects(check());
  renameSync(join(dir,'saved-index'),index);
  const moved = join(dir,'old');
  renameSync(tree,moved);
  mkdirSync(tree);
  writeFileSync(join(tree,'.git'),read(join(moved,'.git')));
  await assert.rejects(check());
});

test('source may advance independently, but the assigned branch must still point to the original commit',async t => {
  const {root,file,git,options} = fixture(t);
  const result = await createAgentWorktree(options);
  writeFileSync(file,'new source\n');
  git(root,'commit','-qam','new source');
  assert.equal(await checkAgentWorktree({...options,...result}),true);
  const next = git(root,'rev-parse','HEAD');
  git(root,'update-ref','refs/heads/' + result.branch,next);
  await assert.rejects(checkAgentWorktree({...options,...result}));
  await assert.rejects(checkAgentWorktree({...options,...result,base:next}));
});
