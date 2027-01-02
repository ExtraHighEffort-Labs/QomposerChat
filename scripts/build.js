import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync,
  realpathSync, readdirSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createRequire, enableCompileCache } from 'node:module';
import { build } from 'esbuild';
import { applyPatch } from 'diff';
import { harness, runtime, runtimeName, project, version } from './harness.js';
import { brandRuntime } from './brand.js';
import { codingProfiles } from './web-profile.js';
import { outlineMux } from './outline-mux.js';
import { isAppVersion } from '../src/release-version.js';

const stock = harness();
const packages = join('node_modules', '@deepseek-ai');
const base = join(packages, 'dsh-base');
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const manifest = JSON.parse(read(join(project,'package.json')));
const appVersion = manifest.version;
if (!isAppVersion(appVersion)) throw Error('Invalid QomposerChat package version');
const resolveStock = path => join(stock.root, path);
const profiles = codingProfiles(file=>read(resolveStock(join(packages,file))));

function prepare(pkg, name, helper, hash, patch = name) {
  const dir = join(packages, pkg);
  const file = join(dir, 'src', name + '.ts');
  const original = read(resolveStock(file));
  if (JSON.parse(read(resolveStock(join(dir, 'package.json')))).version !== version ||
      createHash('sha256').update(original).digest('hex') !== hash) {
    throw new Error('Unrecognized upstream source in ' + file + '. Review the native changes before rebuilding.');
  }
  const patched = applyPatch(original, read(join(project, 'patches', patch + '.patch')));
  if (!patched) throw new Error('Native patch no longer applies to ' + file);
  return { dir, file, helper, patched };
}

const patches = [
  prepare('dsh-workspace', 'entity', null,
    'a966d316763d73956185782d84a96dd7adfb4c06523216b8d026c61c688d3ac1','workspace-accounts'),
  prepare('dsh-workspace', 'index', null,
    '2a796a776f89cce9856aae21ed9f0a9019b60146b39fcad4984a6bd1cc3da360','workspace-snapshot'),
  prepare('dsh-agent-loop', 'agent', null,
    '9726f8daac5ff070463be954c975f3c6d488d424642a55811065507bc6ae87cf','recall'),
  prepare('dsh-agent-loop', 'index', null,
    '8d10e0f32a3973e4a39925cc517762d976854c2b5c42dd939c8217edc213cd62','loop-enum'),
  prepare('dsh-compaction-basic', 'answered-route', null,
    '1174025180ac7407120d03f62df639a7d8bf9dae673b045c5ac979d5326edf87','summary-route'),
  prepare('dsh-session-store', 'request-header', null,
    '8f0bbab7ac2a702235cf43378913db42d4e22636d29549644987b39b41a2ccf0','primary-header'),
  prepare('dsh-session-persistence-jsonl', 'index', null,
    '60745790cfe37344908b1582c322489187a76b492e7f7eb20e4367c47706f365','session-lookup'),
  prepare('dsh-session-title', 'index', null,
    'a6c5a50965037a97cc47076aebb82fd8ec6ff7922f7484e6817f7cc3cd7d8d45','title-route'),
  prepare('dsh-experimental-translator', 'storage', null,
    '12e40a7837a9aa1fe51e90306c2473ed24b3e36c70af1de296687e834d46a240','translation-route'),
  prepare('dsh-experimental-auto-review', 'index', null,
    '08639a6f93b84a7209e7104cfc32b4cc8cfad03ef39af3035ffca88fca0229be','review-route'),
  prepare('dsh-llm-deepseek', 'translate', null,
    '8f5092854fc6369408206c48d39bbe1ea06875bd3ad65c1d7bc7ac4d8fa386ce','usage-fields'),
  prepare('dsh-tool-pwsh', 'index', null,
    'd1399b84e958ad6872dd5b6429a7c3f928cfc4d8d85eca3e0260cb3348b34c7a','verify-pwsh'),
  prepare('dsh-tool-bash', 'index', null,
    '9a84f9ac6c0085e7732d44ec8ecba79f09ab51c9f8b96d9e8073529ffa2cf443','verify-bash'),
  prepare('dsh-pwsh-local', 'index', null,
    '415d0a323a2c189ddc373557d081786e5832a0863e1f39cfcdd98a7360c00d0c','verify-encoding'),
  prepare('dsh-tools', 'pipeline', null,
    '322fdb1f79dc2f4a41c536e9031897ffa8a458e230bbaa8311e6f5b30e068473'),
  prepare('dsh-util-values', 'index', 'read-lines.ts',
    '93d7d5c6a0bf14442534226ca127308ffb4bf9dae297ed6e5f435603c9fd30a5','read-values'),
  prepare('dsh-tool-fs', 'read-render', null,
    '7f21b881641e4aa58570e874c9c88e47cb3a1485f60134b353b1857be7a2e890'),
  prepare('dsh-tool-fs', 'read', null,
    '71e74d0c20856194ccbc68a871a7f71cac002ae9885483e1dea335ff6ba671e0'),
  prepare('dsh-tools', 'json-schema', 'read-schema.ts',
    '2a64f4b950e245a7165cb29e60e737ac9c04e6e6f64864bd10fc0696e4a25547'),
  prepare('dsh-session-store', 'index', null,
    '08a993e24c0c7a9c0d57a0c190bd1c856c3f3dc115146daf2b3bbb7d179feb36','read-session'),
  prepare('dsh-tool-fs-search', 'grep', 'context.ts',
    'b6c439dcbd48afb5681604168e5ba1eed01117a02397942243b09938aa9bebc2'),
  prepare('dsh-tool-fs-search', 'glob', 'glob-filter.ts',
    'e85bb4ddeb61f4ea8f67e2b29d8324be03709e44ae21e40ce1352bbdd487ef20'),
  prepare('dsh-tool-fs-search', 'presentation', null,
    'dbd14f24844f49160a2b983b7717b8bd948f39fa9ea02c67674ba0fe588ee9e2','search-card'),
  prepare('dsh-llm-deepseek', 'serialize', 'repeated-reads.ts',
    '431f93f2484f82784af12f94ac176da45ed4d8de85bada605db07ec56cd9b526'),
  prepare('dsh-llm-deepseek', 'adapter', null,
    '8e961a671ee11408e6a3509a89541223ffdb56308abcc947465ea9456bd39706','agent-messages'),
  prepare('dsh-llm-deepseek', 'files-api', null,
    '796670cdc26163df45df31c30a4e8aa198f856e86de26b73e0744babf22170c6','agent-files'),
  prepare('dsh-llm-deepseek', 'listing', null,
    '520027f6fbb24b1b6c8727cfb5685c003f01d7e8fc7bd0a88276bf948859e7df','agent-catalog'),
  prepare('dsh-llm-deepseek', 'listing-cache', null,
    'c3d36d46d3844a9d62f32b569f83dd0ecc5feded2635594a8d264153e9a67c88','agent-refresh'),
];

// This is a separate npm-style installation. Do not link or write through
// to the signed-in user's global install, even on subsequent builds.
const stamp = join(runtime, '.pro-source');
const source = realpathSync(stock.root);
const origin = source + '\n' + version;
function contains(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}
if (resolve(runtime) !== join(realpathSync(project), 'dist', runtimeName) ||
    contains(source, runtime) || contains(runtime, source)) throw new Error('Unsafe build path');
mkdirSync(join(project, 'dist'), { recursive: true });
if (realpathSync(join(project, 'dist')) !== join(project, 'dist')) throw new Error('Unexpected dist link');
if (!existsSync(runtime)) {
  console.log('Copying the standalone upstream runtime once...');
  cpSync(stock.root, runtime, {
    recursive: true, mode: constants.COPYFILE_EXCL, errorOnExist: true, force: false,
    filter(path) {
      if (lstatSync(path).isSymbolicLink()) throw new Error('Use a standalone npm install without links: ' + path);
      return true;
    },
  });
  writeFileSync(stamp, origin);
} else if (realpathSync(runtime) !== runtime || readFileSync(stamp, 'utf8') !== origin) {
  throw new Error('Existing ' + runtime + ' does not match this source installation');
}

function output(file) {
  const path = join(runtime, file);
  const parent = resolve(path, '..');
  if (realpathSync(parent) !== parent || (existsSync(path) && (realpathSync(path) !== path || lstatSync(path).nlink !== 1))) {
    throw new Error('Unexpected link in output ' + file);
  }
  return path;
}
for (const { dir, file, helper, patched } of patches) {
  writeFileSync(output(file), patched);
  if (helper) copyFileSync(join(project, 'src', helper), output(join(dir, 'src', helper)));
}
// Apply every patch to a package before bundling it once.
for (const dir of new Set(patches.map(p => p.dir))) {
  await build({
    entryPoints: [output(join(dir, 'src/index.ts'))],
    outfile: output(join(dir, 'lib/index.js')),
    bundle: true, platform: 'node', target: 'node24', format: 'esm', packages: 'external',
    external:['../../dsh-base/agent-budget.js','../../dsh-base/adaptive-transport.js'],
    banner: { js: '/* QomposerChat modifications. See LICENSE for upstream attribution. */' },
  });
}
const fingerprint = createHash('sha256');
function include(name, content) {
  fingerprint.update(JSON.stringify([name, content]));
}
include('upstream',version);
include('appVersion',appVersion);
include('src/release-version.js',read(join(project,'src/release-version.js')));
include('builder',read(join(project,'scripts/build.js')));
for (const file of ['install.ps1','bin/qomposerchat.mjs','bin/qomposerchat.ps1','bin/qomposerchat.cmd'])
  include(file,read(join(project,file)));
include('scripts/outline-mux.js',read(join(project,'scripts/outline-mux.js')));
const outline = read(join(project,'src/outline-wire.js'));
include('src/outline-wire.js',outline);
for (const [file, source] of outlineMux(file => read(resolveStock(file)), outline)) {
  include(file,source);
  writeFileSync(output(file),source);
}
include('scripts/checkpoints.js',read(join(project,'scripts/checkpoints.js')));
// Keep the diff implementation inside the standalone release. The deployed
// server cannot depend on node_modules from the developer's checkout.
const diffEntry = join(project,'src/review-diff.js');
const diffBundle = await build({entryPoints:[diffEntry],bundle:true,platform:'node',
  format:'esm',target:'node24',write:false,legalComments:'inline'});
include('review-diff.js',read(diffEntry));
include('review-diff.bundle',diffBundle.outputFiles[0].text);
writeFileSync(output(join(base,'review-diff.js')),diffBundle.outputFiles[0].contents);
for (const file of ['managed-web.js','releases.js','release-files.js','qomposerchat.js','orbit-code.js','demo-probe.js','report.js'])
  include('scripts/'+file,read(join(project,'scripts',file)));
for (const file of ['pro.js','features.js','recovery.js','fold.js','failure-recovery.js',
  'project-memory.js','memory-commands.js','task-state.js','continuity.js','recall.js',
  'delegation.js','agent-budget.js','agent-host.js','agent-history.js','agent-queue.js','agent-review.js','agent-worktree.js',
  'group-coordinator.js','group-host.js','group-route.js','group-handles.js','group-store.js','group-store-files.js',
  'group-sessions.js','group-runtime.js','group-runtime-context.js','session-removal.js',
  'thread-details.js','thread-details-git.js','thread-details-route.js',
  'team-host.js','team-plan.js','team-checks.js','team-route.js','team-history.js','team-ownership.js',
  'team-scheduler.js','team-workspace.js',
  'compare-host.js','compare-plan.js','compare-route.js','compare-history.js','compare-scheduler.js','compare-metrics.js',
  'profile-host.js','profile-schema.js','profile-route.js','profile-store.js','profile-project.js',
  'profile-extension.js','profile-extension-worker.js','profile-permissions.js',
  'remote.js','remote-route.js','remote-devices.js',
  'adaptive.js','adaptive-policy.js','adaptive-transport.js','performance.js','performance-route.js',
  'review.js','review-actions.js','review-task.js','review-route.js','review-followup.js','restore.js','project-checks.js',
  'demo.js','demo-target.js','demo-store.js','demo-runner.js','demo-desktop.py','demo-browser.js',
  'checkpoints.js','checkpoint-commands.js','changes.js','verification.js','verify-rules.js']) {
  const source = join(project,'src',file);
  include(file,read(source));
  copyFileSync(source,output(join(base,file)));
}
// Resolve these next to dsh-base even after moving the runtime off the build
// machine. Only copy pinned production packages, never a nested install.
function copyPackage(dir,relativePath) {
  const target=output(relativePath);
  mkdirSync(target,{recursive:true});
  if (realpathSync(target)!==target) throw Error('Unexpected package destination');
  for (const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)) {
    if (entry.name.startsWith('.') || entry.name==='node_modules') continue;
    const source=join(dir,entry.name), file=join(relativePath,entry.name);
    if (entry.isDirectory()) copyPackage(source,file);
    else if (entry.isFile()) {
      const data=readFileSync(source);
      include(file,createHash('sha256').update(data).digest('hex'));
      writeFileSync(output(file),data);
    } else throw Error('Unexpected link in '+file);
  }
}
const modules=join(base,'node_modules');
mkdirSync(output(modules),{recursive:true});
function vendor(name, expected=manifest.dependencies[name]) {
  const source=join(project,'node_modules',name);
  if (realpathSync.native(source)!==source || !/^\d+\.\d+\.\d+$/.test(expected)) throw Error('Unexpected dependency: '+name);
  const pkg=JSON.parse(read(join(source,'package.json')));
  if (pkg.name!==name || pkg.version!==expected || Object.keys(pkg.dependencies??{}).length)
    throw Error('Review runtime dependencies for '+name);
  if (name.startsWith('@')) mkdirSync(output(join(modules,name.split('/')[0])),{recursive:true});
  copyPackage(source,join(modules,name));
  return pkg;
}
vendor('playwright-core');
vendor('typescript');
const parser=vendor('@ast-grep/napi');
if (process.platform==='win32' && process.arch==='x64') {
  const binding='@ast-grep/napi-win32-x64-msvc';
  vendor(binding,parser.optionalDependencies[binding]);
}
const intelligence = join(base, 'intelligence');
mkdirSync(join(runtime, intelligence), { recursive: true });
for (const { file, patched, helper } of patches) {
  include(file,patched);
  if (helper) include(helper,read(join(project,'src',helper)));
}
for (const file of ['catalog.js','semantic.js','client.js','plugin.js','search.js','first.js','worker.js',
  'diagnostics.js','edit-check.js','permissions.js']) {
  const source = join(project,'src/intelligence',file);
  include(file,read(source));
  copyFileSync(source, output(join(intelligence,file)));
}
const stampWebVersion = await brandRuntime(stock,output,include);
include('scripts/web-profile.js',read(join(project,'scripts/web-profile.js')));
for (const [file,profile] of profiles) {
  include(file,profile);
  writeFileSync(output(join(packages,file)),profile);
}
const buildId = fingerprint.digest('hex').slice(0,16);
stampWebVersion(buildId,appVersion);
writeFileSync(output(join(intelligence,'version.js')),
  `export const buildId = "${buildId}";\nexport const appVersion = "${appVersion}";\n`);
// Prime Node's versioned bytecode cache for the single large dependency.
// Only the private worker uses this directory. Never load workspace files.
const worker = output(join(intelligence,'worker.js'));
const cache = join(runtime,intelligence,'.ts-cache');
mkdirSync(cache,{recursive:true});
if (realpathSync(cache) !== cache) throw Error('Unexpected compiler cache link');
enableCompileCache(cache);
createRequire(worker)('typescript');
console.log(`Built QomposerChat v${appVersion} (build ${buildId}) at ${runtime}`);
