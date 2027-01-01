import { Worker } from 'node:worker_threads';
import { realpathSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

// One request at a time per worker. A timed-out query can populate the local
// index, but its response can never be delivered to a later turn.
export class IndexClient {
  constructor({ root, home, binary, allow, allowSearch, policyKey, guard, aliases = false }) {
    this.root = realpathSync.native(root);
    this.allow = allow;
    this.allowSearch = allowSearch;
    this.policyKey = policyKey;
    this.guard = guard;
    this.grants = new Set();
    this.queue = [];
    this.sequence = 0;
    this.worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: { root: this.root, home, binary, aliases, caching:!!policyKey }, execArgv: [],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot ?? '' },
    });
    this.worker.on('message', message => this.receive(message));
    this.worker.on('error', () => this.stop('worker-error'));
    this.worker.on('exit', () => this.stop('worker-exit'));
  }

  currentKey() {
    return this.guard && this.policyKey?.();
  }

  async receive(message) {
    const job = this.current;
    if (!job || message.id !== job.id) return;
    if (message.candidates) {
      const allowed = [];
      try {
        const key = this.currentKey();
        // With no stable key, authorize every path on both passes. The
        // worker may still reuse source after checking the full inventory.
        job.sameKey = this.key === key;
        if (!key || !job.sameKey || message.invalidate) this.grants.clear();
        this.key = job.key = key;
        job.hits = 0;
        for (let i = 0; i < message.candidates.length; i++) {
          if (i && i % 64 === 0) await new Promise(resolve => setImmediate(resolve));
          if (this.closed) return;
          const file = message.candidates[i];
          if (key && this.grants.has(file)) {
            if (!this.guard(file)) continue;
            job.hits++;
            allowed.push(file);
          } else if (await this.allow(file)) allowed.push(file);
        }
        if (this.currentKey() !== key) throw Error('policy changed');
        if (key) this.grants = new Set(allowed);
      }
      catch { this.stop('permissions'); return; }
      job.allowed = allowed;
      if (!this.closed) this.worker.postMessage({ id: job.id, query: job.query, allowed, sameKey:job.sameKey });
      return;
    }
    if (message.fallback) {
      job.mapReady(message);
      return;
    }
    if (message.verify) {
      let confirmed = false;
      try {
        confirmed = !job.done && (!message.pattern || !this.allowSearch || await this.allowSearch(message.pattern));
        const emitted = new Set(message.files);
        for (const file of job.allowed) {
          // A string of synchronous authorizers can starve the timeout
          // timer. Never complete a partial verification or extend its budget.
          if (job.query.kind === 'edit' && job.expired()) job.finish({error:'timeout'});
          if (job.done || !confirmed) { confirmed = false; break; }
          const reuse = job.key && !emitted.has(file) && !file.endsWith('tsconfig.json');
          if (!(reuse ? this.guard(file) : await this.allow(file))) { confirmed = false; break; }
        }
        if (this.currentKey() !== job.key) confirmed = false;
      } catch { confirmed = false; }
      if (!confirmed) job.fallback = undefined;
      if (!this.closed) this.worker.postMessage({id:job.id,confirmed:confirmed && !job.done});
      return;
    }
    if (message.result?.stats) message.result.stats.permissionHits = job.hits;
    job.finish(message.error ? { error: message.error } : message.result);
    this.current = undefined;
    this.pump();
  }

  pump() {
    if (this.current || this.closed) return;
    while (this.queue.length) {
      const job = this.queue.shift();
      if (job.done) continue;
      this.current = job;
      this.worker.postMessage({ id: job.id, query: job.query });
      return;
    }
  }

  ask(query, { signal, timeout = 15000, coldTimeout = timeout } = {}) {
    const start = performance.now();
    if (this.closed || signal?.aborted) return Promise.resolve({ error: 'unavailable', ms: 0 });
    return new Promise(resolve => {
      const onAbort = () => job.finish({ error: 'cancelled' });
      const expire = () => job.finish({ error:'timeout' });
      let timer = setTimeout(expire, timeout);
      const job = { id: ++this.sequence, query,
        expired: () => performance.now() - start >= timeout, mapReady({fallback,cold}) {
        const elapsed = performance.now()-start;
        if (job.done || elapsed > timeout) return;
        job.fallback = fallback;
        if (!cold || coldTimeout <= timeout) return;
        clearTimeout(timer);
        timeout = coldTimeout;
        timer = setTimeout(expire,timeout-elapsed);
      }, finish(result) {
        if (job.done) return;
        job.done = true;
        signal?.removeEventListener('abort', onAbort);
        clearTimeout(timer);
        const ms = performance.now() - start;
        if (ms > timeout && !result.error) result = {error:'timeout'};
        if (result.error === 'timeout' && job.fallback) result = {...job.fallback, first:{reason:'timeout'}};
        resolve({ ...result, ms });
      } };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  // A cancelled or timed-out job can still be draining in the worker.
  // Only requests with a waiting caller need to delay idle retirement.
  get busy() {
    return (this.current && !this.current.done) || this.queue.some(job => !job.done);
  }

  stop(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    this.current?.finish({ error: reason });
    for (const job of this.queue.splice(0)) job.finish({ error: reason });
    return this.worker.terminate();
  }
}
