import { channel } from 'node:diagnostics_channel';

const attempts = channel('orbit-code.attempt');
const fields = channel('orbit-code.usage-fields');
const grants = new WeakMap();
const routes = new WeakMap();
export const maxProBytes = 256 * 1024;
export const maxProOutput = 8192;

// A one-request grant is never a request to change the inherited model
// for titles, translation or review. Explicit auxiliary settings still win.
export function inheritedPrimary(header) {
  const route = header?.config;
  if (!header?.orbitEscalated || route?.model !== 'deepseek-v4-pro' ||
      !['deepseek-official','deepseek-account'].includes(route.provider)) return route;
  return {provider:route.provider,model:'deepseek-flash'};
}

export function usageObserver(options) {
  if (!fields.hasSubscribers || options.purpose !== undefined || options.sessionId === undefined) return;
  return reported => fields.publish({sessionId:options.sessionId,
    input:reported.inputTokens !== undefined, output:reported.outputTokens !== undefined});
}

// Use the catalog already consulted for Flash. No discovery or probe calls.
export function observeRoute(signal, sessionId, provider) {
  const route = {sessionId,provider,pro:false};
  routes.set(signal,route);
  return route;
}

function offersPro(connection) {
  const catalog = connection.catalog ?? connection;
  return connection.defaults.thinking !== 'disabled' &&
    !['off','max'].includes(connection.defaults.reasoningEffort) &&
    catalog.offered?.some(entry => entry.id === 'deepseek-v4-pro') === true &&
    !catalog.refusals?.has('deepseek-v4-pro');
}

// Each escalation gets its own cancellation signal. The pinned LLM runtime
// preserves it through projection and dispatch. Never key a grant by just a
// session id: a manual Pro selection or a side call can share the session.
export function proSignal(signal, sessionId, provider, current) {
  const scoped = AbortSignal.any([signal]);
  grants.set(scoped, { sessionId, provider, current, used:false });
  return scoped;
}

function grantFor(options) {
  const grant = grants.get(options.signal);
  if (grant && (grant.used || options.signal.aborted || options.sessionId !== grant.sessionId ||
      options.purpose !== undefined || options.provider !== grant.provider ||
      options.model !== 'deepseek-v4-pro' || !grant.current())) {
    throw Error('QomposerChat escalation is no longer authorized for this request');
  }
  return grant;
}

// Clamp the outgoing body only. Neither the next Flash step nor a manually
// selected model should inherit a limit from this temporary request.
export function limitEscalation(options, body, connection) {
  const route = routes.get(options.signal);
  if (route && options.purpose === undefined && options.sessionId === route.sessionId &&
      options.provider === route.provider && options.model === 'deepseek-flash')
    route.pro = offersPro(connection);
  if (grantFor(options)) {
    if (!offersPro(connection)) throw Error('QomposerChat escalation is unavailable on the current route');
    body.max_tokens = Math.min(body.max_tokens, maxProOutput);
  }
}

export function recordAttempt(options, body, payload) {
  const grant = grantFor(options);
  if (grant) {
    if (!Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > maxProOutput ||
        body.model !== 'deepseek-v4-pro' || Buffer.byteLength(payload) > maxProBytes)
      throw Error('QomposerChat escalation exceeds the per-turn limit');
    // Charge before fetch, including HTTP errors and any file-recovery retry.
    grant.used = true;
  }
  if (attempts.hasSubscribers && options.purpose === undefined && options.sessionId !== undefined)
    attempts.publish({sessionId:options.sessionId, model:body.model, effort:body.output_config?.effort ?? 'off',
      escalated:!!grant});
}
