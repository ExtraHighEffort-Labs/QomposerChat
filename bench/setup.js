// Explicit one-time setup. The benchmark itself never downloads a tokenizer.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base } from './harness.js';

const revision = '935817c66f5d6e64838f419692545f06787e485f';
const sources = {
  v4: '97d2f31b020d18b5aee5c9b3d5b4efb10ea210f3fe3f7dffe3f1cd90542d6b19',
  v41: '81f64d1248a68ce3663e07ab3ee48b851e5df0e32d27cb98e4c9a268151e8d99',
};
mkdirSync(base, { recursive: true });
for (const [version, hash] of Object.entries(sources)) {
  const path = join(base, version + '.json');
  const url = 'https://raw.githubusercontent.com/deepseek-ai/deepseek-recipe/' +
    revision + '/static/tokenizers/' + version + '/tokenizer.json';
  let content;
  if (existsSync(path)) content = readFileSync(path);
  else {
    const response = await fetch(url, { redirect: 'error' });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' downloading ' + version);
    content = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(content).digest('hex') !== hash) {
    throw new Error('Unexpected tokenizer contents for ' + version);
  }
  if (!existsSync(path)) writeFileSync(path, content, { flag: 'wx' });
}
const build = spawnSync('cargo', ['build', '--locked', '-j', '4', '--manifest-path', 'bench/counter/Cargo.toml',
  '--target-dir', join(base, 'build')], { stdio: 'inherit', windowsHide: true });
if (build.error) throw build.error;
process.exitCode = build.status ?? 1;
