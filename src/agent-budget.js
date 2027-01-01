import { AsyncLocalStorage } from 'node:async_hooks';

// This module is shared by the host and the pinned transport bundle. A
// prepareCall can start a cold catalog lookup before llm/stream is entered,
// and one stream can issue several HTTP requests during file recovery.
const scope = new AsyncLocalStorage();
const managed = /^session-orbit-[a-f0-9]{32}-(worker|review)$/;

export function withAgentBudget(sessionId,consume,operation) {
  return scope.run({sessionId,consume},operation);
}

export function withoutAgentBudget(operation) {
  return scope.exit(operation);
}

export function countAgentRequest(sessionId) {
  const current = scope.getStore();
  if (sessionId !== undefined && sessionId !== current?.sessionId) {
    if (managed.test(sessionId)) throw Error('Delegated request is outside its run');
    return;
  }
  current?.consume();
}
