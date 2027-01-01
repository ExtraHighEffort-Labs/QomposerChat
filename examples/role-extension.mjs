// Edit the example role below. Run this file manually with Node in an empty
// authoring directory. It creates roles.wasm once and prints its SHA-256.
// Review the module before copying it to <private home>/pro/extensions/roles.wasm
// and approving that exact hash in the launcher. QomposerChat never runs this script.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const example = [{
  name:'Release notes reviewer',
  instructions:'Read the release notes and flag claims that need supporting evidence.',
  preset:'read',
}];

// Equivalent to (memory (export "memory") 1 1), a data segment containing
// the JSON at offset 0, and (func (export "roles") (result i32) i32.const N)
// where N is the UTF-8 byte count. Build it directly without a Wasm toolchain.
function leb(value,signed = false) {
  const bytes = [];
  while (value >= (signed ? 64 : 128)) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  return [...bytes,value];
}

const section = (id,bytes) => [id,...leb(bytes.length),...bytes];

export function roleExtension(roles = example) {
  const json = Buffer.from(JSON.stringify({version:1,roles}));
  if (json.length > 65536) throw Error('Role pack exceeds one memory page');
  const body = [0,0x41,...leb(json.length,true),0x0b];
  return Buffer.from([
    0,97,115,109,1,0,0,0,
    ...section(1,[1,0x60,0,1,0x7f]),
    ...section(3,[1,0]),
    ...section(5,[1,1,1,1]),
    ...section(7,[2,6,...Buffer.from('memory'),2,0,5,...Buffer.from('roles'),0,0]),
    ...section(10,[1,...leb(body.length),...body]),
    ...section(11,[1,0,0x41,0,0x0b,...leb(json.length),...json]),
  ]);
}

if (import.meta.main) {
  const bytes = roleExtension();
  writeFileSync('roles.wasm',bytes,{flag:'wx',mode:0o600});
  console.log(createHash('sha256').update(bytes).digest('hex'));
}
