import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, renameSync, rmSync, writeFileSync, writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';
import { project, runtime, version } from './harness.js';
import { visitRuntime } from './release-files.js';

// Executables are pinned before any code from the supplied directory can run.
// Pin changes must also update the installer and the redistribution notices.
const windows = {
  platform: 'win32', arch: 'x64', suffix: 'win-x64', nodeVersion: '24.24.0',
  nodeHash: '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e',
  pnpmHash: '6052300915b4d839772595dc15dd6539333bf2af440839d1f8c1ffe34c86b4fd',
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));

function local(path, directory = false) {
  if (!isAbsolute(path) || path.startsWith('\\\\') || realpathSync.native(path) !== resolve(path))
    throw Error('Use an absolute local path without links.');
  const st = lstatSync(path);
  if (directory ? !st.isDirectory() : !st.isFile()) throw Error('Unexpected release input type.');
  return path;
}

export function pinnedNode(dir) {
  local(dir, true);
  const file = existsSync(join(dir, 'node.exe')) ? join(dir, 'node.exe') : join(dir, 'bin/node.exe');
  const bytes = readFileSync(local(file));
  if (hash(bytes) !== windows.nodeHash) throw Error('Expected the pinned Windows x64 Node.js ' + windows.nodeVersion + ' executable.');
  return bytes;
}

function windowsTools(options) {
  const dir = options['node-dir'] ?? process.env.QOMPOSERCHAT_NODE_WIN_X64 ?? dirname(process.execPath);
  const pnpm = process.env.QOMPOSERCHAT_PNPM_WIN_X64 ??
    join(process.env.APPDATA, 'npm/node_modules/pnpm/node_modules/@pnpm/exe.win32-x64');
  const binary = readFileSync(local(join(local(pnpm, true), 'pnpm.exe')));
  if (hash(binary) !== windows.pnpmHash) throw Error('Expected the pinned Windows x64 pnpm 12.15.0 executable.');
  return [
    ['node/node.exe', pinnedNode(dir)],
    ['node/LICENSE', readFileSync(join(project, 'assets/node-LICENSE.txt'))],
    ['node/pnpm/pnpm.exe', binary],
    ...['LICENSE','THIRD-PARTY-NOTICES.md'].map(name => ['node/pnpm/' + name, readFileSync(local(join(pnpm, name)))]),
  ];
}

// fflate writes standard ZIP headers and the central directory. Feed it one
// native deflate stream per file so neither the tree nor the ZIP lives in RAM.
async function archive(file, root, tools, installer, appVersion, target) {
  const require = createRequire(join(runtime, 'package.json'));
  const writer = local(join(runtime, 'node_modules/fflate'), true);
  if (json(join(writer, 'package.json')).version !== '0.8.4') throw Error('Review the ZIP writer version.');
  const { Zip } = require(writer);
  const digest = createHash('sha256');
  const fd = openSync(file, 'wx');
  let finished = false;
  try {
    const zip = new Zip((error, chunk, final) => {
      if (error) throw error;
      digest.update(chunk);
      for (let p = 0; p < chunk.length;) p += writeSync(fd, chunk, p, chunk.length - p);
      finished = final;
    });
    function add(name, data) {
      const entry = {filename: root + '/' + name, mtime: new Date(2000, 0, 1),
        compression: 8, size: data.length, crc: crc32(data)};
      zip.add(entry);
      entry.ondata(null, deflateRawSync(data, { level: 6 }), true);
    }
    for (const [name, data] of tools) add(name, data);
    for (const name of ['qomposerchat.cmd','qomposerchat.ps1','qomposerchat.mjs'])
      add('bin/' + name, readFileSync(local(join(project, 'bin', name))));
    add('bin/install.ps1', installer);
    for (const name of ['LICENSE', 'LICENSE-DeepSeek', 'NOTICE.md', 'assets/figtree-OFL.txt', 'assets/lab-logos-LICENSE.txt'])
      add(name, readFileSync(local(join(project, name))));
    const stamp = await visitRuntime(runtime, (name, data) => add('runtime/' + name, data));
    if (stamp.appVersion !== appVersion) throw Error('Rebuild the offline runtime for this version first.');
    const manifest = { appVersion, buildId: stamp.build, upstreamVersion: version,
      platform: target.platform, arch: target.arch, nodeVersion: target.nodeVersion };
    add('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
    zip.end();
    if (!finished) throw Error('Incomplete ZIP.');
    return { manifest, sha256: digest.digest('hex') };
  } finally { closeSync(fd); }
}

async function main() {
  if (process.env.DSH_PRO_OFFLINE !== '1' || process.platform !== windows.platform || process.arch !== windows.arch)
    throw Error('Use DSH_PRO_OFFLINE=1 and Windows x64.');
  const { values } = parseArgs({options: {'node-dir': {type: 'string'}}});
  const appVersion = json(join(project, 'package.json')).version;
  const lock = json(join(project, 'package-lock.json'));
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(appVersion) ||
      lock.version !== appVersion || lock.packages[''].version !== appVersion)
    throw Error('Expected matching stable package versions.');
  const tools = windowsTools(values);
  const installer = readFileSync(local(join(project, 'install.ps1')));
  // Build from the pinned sources before every package. Never import the
  // builder before checking offline mode, as it also supports a live target.
  await import('./build.js');
  const root = 'qomposerchat-v' + appVersion + '-' + windows.suffix;
  const name = root + '.zip';
  const parent = join(project, 'dist/release');
  const dest = join(parent, 'v' + appVersion);
  for (const dir of [parent, dest]) {
    if (!existsSync(dir)) mkdirSync(dir);
    local(dir, true);
  }
  const temp = mkdtempSync(join(parent, '.bundle-'));
  try {
    const { manifest, sha256 } = await archive(join(temp, name), root, tools, installer, appVersion, windows);
    writeFileSync(join(temp, 'install.ps1'), installer);
    writeFileSync(join(temp, 'SHA256SUMS.txt'), sha256 + '  ' + name + '\n' + hash(installer) + '  install.ps1\n');
    // Publish checksums last. An interrupted replacement fails verification.
    for (const item of [name, 'install.ps1', 'SHA256SUMS.txt']) {
      const target = join(dest, item);
      if (existsSync(target)) local(target);
      renameSync(join(temp, item), target);
    }
    console.log(JSON.stringify({...manifest, archive: join(dest, name), bytes: lstatSync(join(dest, name)).size, sha256}));
  } finally { rmSync(temp, {recursive: true, force: true}); }
}

if (import.meta.main) await main();
