const assert = require('node:assert/strict');
const test = require('node:test');

const {
  analystSessionRow,
  createHermesWire,
  hermesSessionsUrl,
  isAnalystSessionSource,
  promptAccepted,
} = require('./hermesWire.cjs');

function harness({ snapshots = [{ exists: true, runtime_revision: 4, runtime_generation: 2 }], web = () => ({}) } = {}) {
  const sent = [];
  const fetched = [];
  let ids = 0;
  let reads = 0;
  const wire = createHermesWire({
    request: async (method, params) => {
      sent.push({ method, params });
      if (method === 'session.create' || method === 'session.resume') {
        return { session_id: 's-1', stored_session_id: 's-1', execution_generation: 0 };
      }
      if (method === 'session.interrupt' && params.execution_generation === 1) throw new Error('stale_generation');
      return { status: 'queued' };
    },
    upstreamUrl: 'ws://127.0.0.1:9121/api/ws',
    token: 'token',
    newId: () => `id-${++ids}`,
    fetchImpl: async (url, init = {}) => {
      const call = { method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined };
      fetched.push(call);
      if (url.endsWith('/mutation-snapshot')) {
        const snap = snapshots[Math.min(reads, snapshots.length - 1)];
        reads += 1;
        return { ok: true, status: 200, json: async () => snap };
      }
      const answer = web(call);
      return { ok: !answer.detail, status: answer.detail ? 409 : 200, json: async () => answer };
    },
  });
  return { wire, sent, fetched };
}

test('a session is created under an accepted source, with the old name as its client label', async () => {
  const { wire, sent } = harness();
  await wire.request('session.create', {
    source: 'market-dashboard-analyst', title: 'T', follow_profile_config: true, cols: 100, close_on_disconnect: false, hidden: true,
  });
  assert.deepEqual(sent[0].params, {
    title: 'T',
    follow_profile_config: true,
    hidden: true,
    source: 'tool',
    request_id: 'id-1',
    client: { name: 'market-dashboard-analyst', version: '1', kind: 'dashboard' },
  });
});

test('resume drops the fields the pinned Hermes refuses and a prompt gets an idempotency key', async () => {
  const { wire, sent } = harness();
  await wire.request('session.resume', { session_id: 's-1', source: 'market-dashboard-analyst', cols: 100 });
  const accepted = await wire.request('prompt.submit', { session_id: 's-1', text: 'hello' });
  assert.deepEqual(sent[0].params, { session_id: 's-1' });
  assert.deepEqual(sent[1].params, { session_id: 's-1', text: 'hello', submission_id: 'id-1' });
  assert.equal(promptAccepted(accepted), true);
  assert.equal(promptAccepted({ status: 'rejected' }), false);
});

test('a rename and a delete quote the session revision; the delete also its generation', async () => {
  const { wire, fetched, sent } = harness({ web: call => (call.method === 'PATCH' ? { title: 'New' } : { ok: true }) });
  assert.deepEqual(await wire.request('session.title', { session_id: 's 1', title: 'New' }), { title: 'New' });
  assert.deepEqual(await wire.request('session.delete', { session_id: 's 1' }), { deleted: 's 1' });
  assert.deepEqual(await wire.request('session.close', { session_id: 's 1' }), { closed: true });
  assert.equal(sent.length, 0);
  assert.deepEqual(fetched.map(call => [call.method, call.url.replace('http://127.0.0.1:9121', ''), call.body]), [
    ['GET', '/api/sessions/s%201/mutation-snapshot', undefined],
    ['PATCH', '/api/sessions/s%201', { request_id: 'id-1', expected_revision: 4, title: 'New' }],
    ['GET', '/api/sessions/s%201/mutation-snapshot', undefined],
    ['DELETE', '/api/sessions/s%201?request_id=id-2&expected_revision=4&expected_generation=2', undefined],
  ]);
});

test('a rename that lost a revision race reads the revision again, once', async () => {
  let patches = 0;
  const { wire, fetched } = harness({
    snapshots: [{ exists: true, runtime_revision: 4, runtime_generation: 2 }, { exists: true, runtime_revision: 5, runtime_generation: 2 }],
    web: () => (++patches === 1 ? { detail: 'revision_conflict' } : { title: 'New' }),
  });
  await wire.rename('s-1', 'New');
  assert.deepEqual(fetched.filter(call => call.method === 'PATCH').map(call => call.body.expected_revision), [4, 5]);
  const always = harness({ web: () => ({ detail: 'revision_conflict' }) });
  await assert.rejects(always.wire.rename('s-1', 'New'), /revision_conflict/);
  await assert.rejects(harness({ snapshots: [{ exists: false }] }).wire.remove('gone'), /session not found/);
});

test('an interrupt quotes the generation of the latest turn event, else the stored one', async () => {
  const { wire, sent, fetched } = harness();
  await wire.request('session.create', { source: 'market-dashboard-analyst' });
  await wire.request('session.interrupt', { session_id: 's-1' });
  wire.noteEvent({ type: 'message.start', session_id: 's-1', execution_generation: 3 });
  await wire.request('session.interrupt', { session_id: 's-1' });
  await wire.request('session.interrupt', { session_id: 'unseen' });
  assert.deepEqual(sent.filter(call => call.method === 'session.interrupt').map(call => call.params.execution_generation), [0, 3, 2]);
  assert.equal(fetched.length, 1);
  // A generation that moved on is read again before the interrupt is given up.
  wire.noteEvent({ type: 'message.start', session_id: 's-1', execution_generation: 1 });
  await wire.request('session.interrupt', { session_id: 's-1' });
  assert.deepEqual(sent.slice(-2).map(call => call.params.execution_generation), [1, 2]);
});

test('the list reads both eras of Analyst conversations as one source', async () => {
  const { wire, fetched } = harness({
    web: () => ({ total: 3, sessions: [{ id: 'a', source: 'tool' }, { id: 'b', source: 'market-dashboard-analyst' }, { id: 'c', source: 'cron' }] }),
  });
  const listed = await wire.request('session.list', { limit: 100 });
  assert.deepEqual(listed.sessions, [{ id: 'a', source: 'market-dashboard-analyst' }, { id: 'b', source: 'market-dashboard-analyst' }]);
  assert.equal(fetched[0].url, 'http://127.0.0.1:9121/api/sessions?limit=100&offset=0&sources=market-dashboard-analyst%2Ctool&order=recent');
  assert.equal(hermesSessionsUrl('ws://h:1/api/ws?token=x', { limit: 500, offset: 20 }), 'http://h:1/api/sessions?limit=100&offset=20&sources=market-dashboard-analyst%2Ctool&order=created');
  assert.equal(isAnalystSessionSource('cron'), false);
  assert.deepEqual(analystSessionRow({ id: 'c', source: 'cron' }), { id: 'c', source: 'cron' });
});
