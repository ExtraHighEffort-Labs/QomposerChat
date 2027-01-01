import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { withAgentWeb } from './team-web.js';

// Use the revisions the owner actually saw. Tests can keep an old body across
// a change to the library or the source to check admission of stale requests.
export function delegate(snapshot, roleId, id, overrides = {}) {
  const [source] = snapshot.sources;
  return { action: 'delegate', confirmed: true, revision: snapshot.revision, id, roleId,
    sourceId: source.id, sourceRevision: source.revision, task: 'Inspect the fixture.',
    files: [], requestLimit: 8, minutes: 5, review: false, ...overrides };
}

// Profiles also work with Teams switched off. Keep the native agent dashboard
// for progress and cancellation, including after a restart in the same home.
export function withProfileWeb(files, {
  readOnly = false, profiles = true, teams = false, concurrency = 2, respond, parentPolicy, extension, navigationTrace,
}, run) {
  function session(web) {
    async function terminal(id) {
      const deadline = Date.now() + 30000;
      let row;
      do {
        row = (await web.agents()).runs.find(run => run.id === id);
        assert(row, 'missing delegated role');
        if (!['queued', 'preparing', 'running', 'reviewing'].includes(row.status)) return row;
        await wait(50);
      } while (Date.now() < deadline);
      assert.fail('role still ' + row.status + ' after ' + row.requests + ' requests');
    }
    return { ...web, terminal };
  }
  return withAgentWeb(files, {
    readOnly, profiles, teams, concurrency, parentPolicy, extension, navigationTrace,
    respond(body, ...args) {
      assert.equal(body.model, 'deepseek-flash');
      assert(respond, 'unexpected model request');
      respond(body, ...args);
    },
  }, web => run({ ...session(web), async restart() { return session(await web.restart()); } }));
}
