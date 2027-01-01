import { createHash } from 'node:crypto';
import { version } from './harness.js';

function edit(source, anchor, replacement) {
  const at = source.indexOf(anchor);
  if (at < 0 || source.indexOf(anchor, at + anchor.length) !== -1)
    throw Error('Expected one outline transport anchor: ' + anchor);
  return source.slice(0, at) + replacement + source.slice(at + anchor.length);
}

// Keep the optimization below Typert. Both the Host's resource checks and
// SessionController.control's per-frame filter run before the mux sends.
// Non-WebSocket consumers, including local RPC, never see a new frame type.
export function outlineMux(read, codec) {
  const dir = 'node_modules/@deepseek-ai/dsh-api-gateway/';
  const pkg = JSON.parse(read(dir + 'package.json'));
  if (pkg.name !== '@deepseek-ai/dsh-api-gateway' || pkg.version !== version)
    throw Error('Unexpected outline gateway version');
  function pinned(file, hash) {
    const source = read(dir + file);
    if (createHash('sha256').update(source).digest('hex') !== hash)
      throw Error('Unrecognized upstream outline gateway input ' + file);
    return source;
  }
  let server = pinned('lib/index.js','9040b94bf15da33ff8a0756e7cd408b269c149657d5ca3a1b1692892a22bf1b0');
  let client = pinned('lib/client.browser.js','df923fdf06da469e42dc1dadf137e0bbcf03f84f0637117c947d439dc4d0d19c');
  const helper = edit(codec, 'export function orbitOutline(', 'function orbitOutline(') + '\n';

  // A mux streamId is an opaque nonempty string echoed by the Host. Reserve
  // oc1: + 32 hex digits for capable control readers. Keep all UUID bits and
  // the original 36-byte length. Stock clients send UUIDs, stock hosts echo
  // either form and continue sending full values. No change to RPC arguments.
  server = edit(server, 'var RemoteStreamMuxServer =', helper + 'var RemoteStreamMuxServer =');
  server = edit(server, 'let written = Promise.resolve();',
    'const encodeOutline = endpoint === "session/control" && /^oc1:[0-9a-f]{32}$/.test(streamId) ? orbitOutline() : null;\n' +
    '\t\t\tlet written = Promise.resolve();');
  server = edit(server, 'written = this.send({\n\t\t\t\t\ttype: "item",\n\t\t\t\t\tstreamId,\n\t\t\t\t\tvalue\n',
    'written = this.send({\n\t\t\t\t\ttype: "item",\n\t\t\t\t\tstreamId,\n\t\t\t\t\tvalue: encodeOutline ? encodeOutline(value) : value\n');

  client = edit(client, 'var RemoteStreamMuxClient=', helper + 'var RemoteStreamMuxClient=');
  client = edit(client, 'const streamId=randomUUID();',
    'const decodeOutline=endpoint==="session/control"&&!this.orbitFullOutline?orbitOutline(()=>{' +
    'this.orbitFullOutline=true;throw new RemoteStreamCarrierError("Invalid outline base, reopening with full values")' +
    '}):null;const streamId=decodeOutline?"oc1:"+randomUUID().replaceAll("-",""):randomUUID();');
  client = edit(client, 'yield frame.value;continue}', 'yield decodeOutline?decodeOutline(frame.value):frame.value;continue}');
  return [[dir + 'lib/index.js', server], [dir + 'lib/client.browser.js', client]];
}
