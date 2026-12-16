'use strict';

function analystHealthFailureRequiresInvalidation({
  healthy,
  transientFailure = false,
  sameOwner = false,
  verified = false,
  checking = false,
  healthFailures = 0,
  failureThreshold = 3,
}) {
  if (healthy || (!verified && !checking)) return false;
  // An established contract survives a bounded liveness hiccup from its same
  // owned process. HTTP rejections, changed ownership and initial verification
  // failures still close the gate on the first observation.
  return !verified || !sameOwner || !transientFailure
    || healthFailures >= failureThreshold;
}

// Verification belongs to the optional Analyst generation, never to the API
// process lifecycle. An invalidated or superseded result cannot reopen it.
function createAnalystVerificationController({ verify, publish, now = Date.now, retryMs = 60_000 }) {
  let epoch = 0;
  let current = null;
  let retryAt = 0;
  // Completed checks that failed in a row for this generation. A restart
  // (invalidate) or a verified result starts the count again.
  let failures = 0;
  function invalidate(error = 'The Analyst runtime is restarting.') {
    epoch += 1;
    current?.controller.abort();
    current = null;
    retryAt = 0;
    failures = 0;
    publish({ verified: false, checkedAt: new Date(now()).toISOString(), error });
  }
  async function check() {
    if (current) return current.promise;
    if (now() < retryAt) return false;
    const task = { epoch, controller: new AbortController(), promise: null };
    current = task;
    task.promise = (async () => {
      let result;
      try { result = await verify(task.controller.signal); }
      catch (_) { result = { verified: false, checkedAt: new Date(now()).toISOString(), error: 'The Analyst contract verification failed.' }; }
      if (task.epoch !== epoch || task.controller.signal.aborted) return false;
      retryAt = now() + retryMs;
      failures = result.verified === true ? 0 : failures + 1;
      publish(result);
      return result.verified === true;
    })().finally(() => { if (current === task) current = null; });
    return task.promise;
  }
  return { invalidate, check, isChecking: () => current !== null, consecutiveFailures: () => failures };
}

// Both Analyst services can answer their health probes while Hermes has lost
// its MCP tools (2026-12-01: 24 hours of failed checks, no restart). Rerunning
// the check cannot repair that; only a new Hermes process registers the tools.
// The Analyst is pinned to one Hermes version (config/analyst/hermes-runtime.json).
// A different installed version fails the check the same way after every
// restart, so it is reported and left for the user to re-pin.
function analystContractFailuresRequireRestart({ consecutiveFailures = 0, failureThreshold = 3, error = '' } = {}) {
  if (String(error || '').startsWith('HERMES_VERSION_MISMATCH')) return false;
  return Number(consecutiveFailures) >= Math.max(1, Number(failureThreshold) || 3);
}

// This stack runs on a laptop that travels. With no network the contract check
// fails because the model is unreachable, and a restart cannot help, so the
// restart waits until a name lookup works again.
async function modelProviderReachable({
  lookup = require('node:dns').promises.lookup,
  host = 'api.anthropic.com',
  timeoutMs = 3_000,
} = {}) {
  let timer;
  try {
    await Promise.race([
      lookup(host),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('lookup timed out')), timeoutMs); }),
    ]);
    return true;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  modelProviderReachable,
  analystContractFailuresRequireRestart,
  analystHealthFailureRequiresInvalidation,
  createAnalystVerificationController,
};
