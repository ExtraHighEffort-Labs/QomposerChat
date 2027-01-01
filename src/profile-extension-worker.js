import { parentPort, workerData } from 'node:worker_threads';

// JS heap limits do not cap Wasm memory or tables. Admit a small, deterministic
// subset before compiling, then let the engine validate all types and operands.
// No imports, start section, tables, globals, other functions or custom sections.
function checkModule(bytes) {
  let pos = 0;
  function expect(...values) {
    for (const value of values) if (bytes[pos++] !== value) throw Error();
  }
  function uint() {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = bytes[pos++];
      if (b === undefined || (shift === 28 && b > 15)) throw Error();
      value += (b & 127) * 2 ** shift;
      if (!(b & 128)) return value;
    }
  }
  function sectionEnd() {
    const length = uint();
    return pos + length;
  }

  expect(0,97,115,109,1,0,0,0); // Wasm v1
  expect(1,5,1,0x60,0,1,0x7f); // one () -> i32 type
  expect(3,2,1,0);              // one function of type 0
  expect(5,4,1,1,1,1);          // one unshared memory, min = max = one page
  expect(7,18,2);               // exactly two exports, in either order
  const memory = [6,...Buffer.from('memory'),2,0];
  const roles = [5,...Buffer.from('roles'),0,0];
  if (bytes[pos] === 6) expect(...memory,...roles);
  else expect(...roles,...memory);

  expect(10);
  const end = sectionEnd();
  expect(1);
  const size = uint();
  if (size > 4096 || pos + size !== end || end > bytes.length) throw Error();
  expect(0); // no locals
  // Straight-line i32 arithmetic, byte loads and stores only. No loops,
  // recursion, growth or nondeterministic floating-point results on re-import.
  while (pos < end - 1) {
    const op = bytes[pos++];
    if (op === 0x41) { // i32.const, signed LEB128
      let count = 1;
      while (bytes[pos++] & 128) if (++count > 5) throw Error();
    } else if (op === 0x2d || op === 0x3a) { // i32.load8_u or i32.store8
      expect(0);
      uint();
    } else if (op < 0x67 || op > 0x78) throw Error();
  }
  expect(0x0b);
  if (pos !== end) throw Error();
  if (pos === bytes.length) return;

  expect(11); // optional single active data segment at offset zero
  if (sectionEnd() !== bytes.length) throw Error();
  expect(1,0,0x41,0,0x0b);
  const length = uint();
  if (length > 65536 || pos + length !== bytes.length) throw Error();
}

function produce(bytes) {
  checkModule(bytes);
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) throw Error();
  const {memory,roles} = new WebAssembly.Instance(module).exports;
  const length = roles();
  if (length <= 0 || length > 65536) throw Error();
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(new Uint8Array(memory.buffer,0,length));
}

try { parentPort.postMessage(produce(workerData)); }
catch { parentPort.postMessage(null); }
