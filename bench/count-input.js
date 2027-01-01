import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { base } from './harness.js';

const counterBase=process.env.DSH_COUNTER_DIR || base;
const counter=join(counterBase,'build','debug','count-dsh-input'+(process.platform==='win32'?'.exe':''));
export function countInput(requests) {
  if (!existsSync(counter)) return null;
  const input=requests.map(r=>JSON.stringify(r)).join('\n')+'\n';
  const r=spawnSync(counter,[counterBase],{input,encoding:'utf8',windowsHide:true});
  assert.equal(r.status,0,r.stderr);
  const counts=r.stdout.trim().split(/\s+/).map(Number);
  assert.equal(counts.length,requests.length);
  assert(counts.every(n=>Number.isSafeInteger(n)&&n>0));
  return counts;
}
