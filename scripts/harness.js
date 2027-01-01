import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('../', import.meta.url));
export const version = '0.4.0-rc.1';
// Keep offline rebuilds separate from the copy serving interactive sessions.
export const runtimeName = (process.env.DSH_PRO_OFFLINE === '1' ? 'offline-' : 'qomposerchat-') + version;
export const runtime = join(project, 'dist', runtimeName);
const stock = join(project, 'dist', 'stock-' + version, 'node_modules', '@deepseek-ai', 'dsh');

export function harness(root = process.env.DSH_ROOT ?? stock) {
  if (!isAbsolute(root)) throw new Error('Set DSH_ROOT to the absolute path of the installed @deepseek-ai/dsh package');
  const manifest = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  if (pkg.name !== '@deepseek-ai/dsh' || pkg.version !== version) {
    throw new Error('This build requires @deepseek-ai/dsh@' + version);
  }
  return { root, bin: join(root, pkg.bin.dsh), resolve: createRequire(manifest).resolve };
}
