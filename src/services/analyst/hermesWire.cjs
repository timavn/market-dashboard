// The one place that knows the pinned Hermes session protocol (v1.0.4, see
// config/analyst/hermes-runtime.json). The Analyst's callers keep the request
// names they were written with; this module sends what the pinned Hermes
// accepts and gives back the result shape those callers read.
//
// What changed from the 0.20 protocol the callers were written for:
// - session.create accepts only Hermes's own source names. `tool` is the one
//   that runs the Analyst profile's tool set with nothing added (`gui` adds
//   desktop tools). The caller's old source name travels as the client label.
// - Session lists, renames and deletes are web routes. Renames and deletes
//   carry the session's current revision; a delete also its generation.
// - session.interrupt needs the session's current execution generation.
// - prompt.submit takes an idempotency key and answers `queued`.
// - session.close no longer exists: a session is not tied to its connection.

const { randomUUID } = require('node:crypto');

const HERMES_SESSION_SOURCE = 'tool';
// Conversations written before the pin keep the source they were stored with.
const LEGACY_ANALYST_SOURCE = 'market-dashboard-analyst';
const ANALYST_SESSION_SOURCES = Object.freeze([LEGACY_ANALYST_SOURCE, HERMES_SESSION_SOURCE]);
const CLIENT_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const CREATE_DROPPED = new Set(['close_on_disconnect', 'cols', 'source']);
const RESUME_DROPPED = new Set(['cols', 'source', 'lazy']);
const ACCEPTED_PROMPT_STATUSES = new Set(['queued', 'streaming', 'started']);

function isAnalystSessionSource(source) {
  return ANALYST_SESSION_SOURCES.includes(String(source || ''));
}

// Rows from either era read as one Analyst source to the callers.
function analystSessionRow(row) {
  if (!row || !isAnalystSessionSource(row.source)) return row;
  return row.source === LEGACY_ANALYST_SOURCE ? row : { ...row, source: LEGACY_ANALYST_SOURCE };
}

function promptAccepted(result) {
  return ACCEPTED_PROMPT_STATUSES.has(String(result?.status || ''));
}

function hermesHttpBase(upstreamUrl) {
  const url = new URL(upstreamUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = url.pathname.replace(/\/api\/ws\/?$/, '/');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

function hermesSessionsUrl(upstreamUrl, { limit = 50, offset = 0, order = 'created' } = {}) {
  const url = new URL(`${hermesHttpBase(upstreamUrl)}/api/sessions`);
  url.searchParams.set('limit', String(Math.max(1, Math.min(100, Number(limit) || 50))));
  url.searchParams.set('offset', String(Math.max(0, Number(offset) || 0)));
  url.searchParams.set('sources', ANALYST_SESSION_SOURCES.join(','));
  url.searchParams.set('order', order === 'recent' ? 'recent' : 'created');
  return url.toString();
}

function createHermesWire({
  request,
  upstreamUrl,
  token,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  newId = randomUUID,
}) {
  if (typeof request !== 'function') throw new Error('A Hermes request function is required.');
  const base = hermesHttpBase(upstreamUrl);
  const generations = new Map();

  const noteGeneration = (sessionId, generation) => {
    if (sessionId && Number.isInteger(generation)) generations.set(String(sessionId), generation);
  };
  const noteSnapshot = (result) => {
    noteGeneration(result?.session_id, result?.execution_generation);
    noteGeneration(result?.stored_session_id, result?.execution_generation);
    return result;
  };

  async function http(method, path, body) {
    if (typeof fetchImpl !== 'function') throw new Error('Hermes web requests are unavailable.');
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        'X-Hermes-Session-Token': token,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let payload = null;
    try { payload = await response.json(); } catch (_error) { payload = null; }
    if (!response?.ok) {
      const detail = typeof payload?.detail === 'string' ? payload.detail : `Hermes HTTP ${response?.status || 'error'}`;
      throw Object.assign(new Error(detail), { status: response?.status });
    }
    return payload;
  }

  const sessionPath = (sessionId, suffix = '') => `/api/sessions/${encodeURIComponent(sessionId)}${suffix}`;

  async function snapshot(sessionId) {
    const snap = await http('GET', sessionPath(sessionId, '/mutation-snapshot'));
    if (!snap?.exists) throw new Error('session not found');
    noteGeneration(sessionId, snap.runtime_generation);
    return snap;
  }

  // A revision moves whenever the session does, so one stale read is retried once.
  async function mutate(sessionId, apply) {
    for (let attempt = 0; ; attempt += 1) {
      const snap = await snapshot(sessionId);
      try {
        return await apply(snap);
      } catch (error) {
        const stale = /revision_conflict|stale_generation/.test(String(error?.message || ''));
        if (!stale || attempt >= 1) throw error;
      }
    }
  }

  async function rename(sessionId, title) {
    const payload = await mutate(sessionId, (snap) => http('PATCH', sessionPath(sessionId), {
      request_id: newId(),
      expected_revision: snap.runtime_revision,
      title,
    }));
    return { title: String(payload?.title ?? title) };
  }

  async function remove(sessionId) {
    await mutate(sessionId, (snap) => {
      const query = new URLSearchParams({
        request_id: newId(),
        expected_revision: String(snap.runtime_revision),
        ...(Number.isInteger(snap.runtime_generation) ? { expected_generation: String(snap.runtime_generation) } : {}),
      });
      return http('DELETE', `${sessionPath(sessionId)}?${query}`);
    });
    generations.delete(String(sessionId));
    return { deleted: sessionId };
  }

  async function list({ limit = 100, offset = 0, order = 'recent' } = {}) {
    const payload = await http('GET', hermesSessionsUrl(upstreamUrl, { limit, offset, order }).slice(base.length));
    return {
      ...payload,
      sessions: (payload?.sessions || []).filter((row) => isAnalystSessionSource(row?.source)).map(analystSessionRow),
    };
  }

  async function interrupt(params, timeoutMs) {
    const sessionId = String(params?.session_id || '');
    let generation = params?.execution_generation;
    if (!Number.isInteger(generation)) generation = generations.get(sessionId);
    if (!Number.isInteger(generation)) generation = (await snapshot(sessionId)).runtime_generation;
    try {
      return await request('session.interrupt', { ...params, execution_generation: generation }, timeoutMs);
    } catch (error) {
      if (!/stale_generation/.test(String(error?.message || ''))) throw error;
      const current = (await snapshot(sessionId)).runtime_generation;
      if (current === generation) throw error;
      return request('session.interrupt', { ...params, execution_generation: current }, timeoutMs);
    }
  }

  function create(params, timeoutMs) {
    const label = String(params?.source || '');
    const body = Object.fromEntries(Object.entries(params || {}).filter(([key]) => !CREATE_DROPPED.has(key)));
    return request('session.create', {
      ...body,
      source: HERMES_SESSION_SOURCE,
      request_id: body.request_id || newId(),
      ...(CLIENT_NAME_PATTERN.test(label) ? { client: { name: label, version: '1', kind: 'dashboard' } } : {}),
    }, timeoutMs).then(noteSnapshot);
  }

  function wireRequest(method, params = {}, timeoutMs) {
    switch (method) {
      case 'session.create':
        return create(params, timeoutMs);
      case 'session.resume':
        return request(method, Object.fromEntries(
          Object.entries(params).filter(([key]) => !RESUME_DROPPED.has(key)),
        ), timeoutMs).then(noteSnapshot);
      case 'session.list':
        return list(params);
      case 'session.title':
        return rename(params.session_id, params.title);
      case 'session.delete':
        return remove(params.session_id);
      case 'session.close':
        return Promise.resolve({ closed: true });
      case 'session.interrupt':
        return interrupt(params, timeoutMs);
      case 'prompt.submit':
        return request(method, { ...params, submission_id: params.submission_id || newId() }, timeoutMs);
      default:
        return request(method, params, timeoutMs);
    }
  }

  return {
    request: wireRequest,
    // Every turn event names the generation an interrupt must quote.
    noteEvent(event) {
      noteGeneration(event?.session_id, event?.execution_generation);
    },
    rename,
    remove,
    list,
  };
}

module.exports = {
  ANALYST_SESSION_SOURCES,
  HERMES_SESSION_SOURCE,
  LEGACY_ANALYST_SOURCE,
  analystSessionRow,
  createHermesWire,
  hermesHttpBase,
  hermesSessionsUrl,
  isAnalystSessionSource,
  promptAccepted,
};
