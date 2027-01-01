import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import { transformSync } from 'esbuild';

// Only virtualize the board and its simulated RTT. Replacing process-wide
// timers also changes the HTTP client's socket and parser lifetimes.
export function boardClock(root) {
  let now = 0;
  const timers = new Set();
  const setTimeout = (fn,delay)=>{
    const timer = {fn,at:now+delay};
    timers.add(timer);
    return timer;
  };
  const clearTimeout = timer=>timers.delete(timer);
  function tick(ms) {
    now += ms;
    for (const timer of timers) {
      if (timer.at<=now && timers.delete(timer)) timer.fn();
    }
  }
  const file = resolve(root,'src/ui/agent-board.js');
  const {code} = transformSync(readFileSync(file,'utf8'),{format:'cjs',target:'node24'});
  const module = {exports:{}};
  compileFunction(code,['module','require','setTimeout','clearTimeout'],{filename:file})(
    module,createRequire(file),setTimeout,clearTimeout);
  return {agentBoard:module.exports.agentBoard,tick,setTimeout,clearTimeout};
}
