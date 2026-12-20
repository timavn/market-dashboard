const test = require('node:test');
const assert = require('node:assert/strict');
const { runAnalystPortfolioClose } = require('./run_analyst_portfolio_close.cjs');

const NOW = Date.parse('2026-09-18T20:30:30Z');
const base = { date: '2026-09-18', scheduledTime: '16:05', timeZone: 'America/New_York' };
const response = (body, cache = 'no-store') => ({ ok: true, headers: new Headers({ 'cache-control': cache }), json: async () => body });

test('a manual-only review policy skips the closing schedule without a capture POST', async () => {
  const calls = [];
  const skipped = { ...base, reviewKind: 'portfolio-review', status: 'skipped', reason: 'user_initiated_only' };
  const result = await runAnalystPortfolioClose({ now: () => NOW, fetchImpl: async (_url, options) => {
    calls.push(options.method);
    return response(skipped);
  }, sleep: async () => assert.fail('Skipped captures do not poll') });
  assert.deepEqual(result, skipped);
  assert.deepEqual(calls, ['GET']);
});

test('checks the due state, triggers once, then verifies a current closing capture', async () => {
  const calls = [];
  const result = await runAnalystPortfolioClose({ now: () => NOW, sleep: async () => {}, fetchImpl: async (_url, options) => {
    calls.push(options.method);
    assert.equal(options.cache, 'no-store');
    return response({ ...base, status: ['pending', 'running', 'ready'][calls.length - 1], capturedAt: '2026-09-18T20:30:00Z' });
  } });
  assert.equal(result.status, 'ready');
  assert.deepEqual(calls, ['GET', 'POST', 'GET']);
});

test('a normal-day early check is read-only and silent', async () => {
  const result = await runAnalystPortfolioClose({ now: () => Date.parse('2026-09-18T17:30:00Z'), fetchImpl: async (_url, options) => {
    assert.equal(options.method, 'GET');
    return response({ ...base, status: 'scheduled' });
  } });
  assert.equal(result.status, 'scheduled');
});

test('evenings, weekends and holidays retry the previous close until its holdings can change', async () => {
  for (const [at, date, scheduledTime] of [
    ['2026-09-19T07:59:00Z', '2026-09-18', '16:05'], // Saturday 3:59am ET
    ['2026-09-20T18:00:00Z', '2026-09-18', '16:05'], // Sunday afternoon
    ['2026-09-21T07:59:00Z', '2026-09-18', '16:05'], // Monday before 4:00am ET, before overnight trading began
    ['2026-12-25T15:00:00Z', '2026-12-24', '13:05'], // holiday after an early close
    ['2026-12-19T15:00:00Z', '2026-12-18', '16:05'], // Saturday, with overnight trading
    ['2026-12-21T00:59:00Z', '2026-12-18', '16:05'], // Sunday 7:59pm ET, the last minute before overnight fills
  ]) {
    const calls = [];
    const capturedAt = new Date(Date.parse(at) - 1000).toISOString();
    const result = await runAnalystPortfolioClose({ now: () => Date.parse(at), sleep: async () => {}, fetchImpl: async (_url, options) => {
      calls.push(options.method);
      return response({ ...base, date, scheduledTime, status: ['pending', 'running', 'ready'][calls.length - 1], capturedAt });
    } });
    assert.equal(result.status, 'ready', at);
    assert.deepEqual(calls, ['GET', 'POST', 'GET']);
  }
  // Once the next session is current (4:00am ET then; 8:00pm ET the evening before, since
  // overnight trading began), the old close is no longer accepted.
  for (const [at, date] of [['2026-09-21T08:00:00Z', '2026-09-18'], ['2026-12-21T01:00:00Z', '2026-12-18']]) {
    const result = await runAnalystPortfolioClose({ now: () => Date.parse(at),
      fetchImpl: async () => response({ ...base, date, status: 'pending' }) });
    assert.equal(result.reason, 'capture_identity_unverified', at);
  }
});

test('the capture time is the endpoint\'s own, on normal days and early closes, and no other is accepted', async () => {
  const { createPortfolioCloseReview } = require('../src/services/analyst/analystPortfolioClose.cjs');
  // 12:55pm ET on a normal day and on Christmas Eve: the real service answers, not a fixture.
  for (const [at, scheduledTime] of [['2026-12-18T17:55:00Z', '16:05'], ['2026-12-24T17:55:00Z', '13:05']]) {
    const service = createPortfolioCloseReview({ now: () => new Date(at), request: async () => assert.fail('No run to read'),
      workspace: { initialize: async () => {}, call: async () => ({ value: undefined }) } });
    const result = await runAnalystPortfolioClose({ now: () => Date.parse(at), fetchImpl: async () => response(await service.status()) });
    assert.equal(result.status, 'scheduled', at);
    assert.equal(result.scheduledTime, scheduledTime);
  }
  for (const scheduledTime of ['16:30', '13:05', undefined]) {
    const result = await runAnalystPortfolioClose({ now: () => NOW, fetchImpl: async () => response({ ...base, scheduledTime, status: 'pending' }) });
    assert.equal(result.reason, 'capture_identity_unverified', String(scheduledTime));
  }
});

test('an already captured close is a single read-only check', async () => {
  const calls = [];
  const result = await runAnalystPortfolioClose({ now: () => Date.parse('2026-09-19T15:00:00Z'), fetchImpl: async (_url, options) => {
    calls.push(options.method);
    return response({ ...base, runId: 'run-1', status: 'ready', capturedAt: '2026-09-19T11:00:00Z' });
  } });
  assert.equal(result.status, 'ready');
  assert.deepEqual(calls, ['GET']);
});

test('early-close and winter captures use Eastern wall time', async () => {
  for (const [date, scheduledTime, capturedAt] of [
    ['2026-11-27', '13:05', '2026-11-27T18:30:00Z'],
    ['2026-12-01', '16:05', '2026-12-01T21:30:00Z'],
  ]) {
    const result = await runAnalystPortfolioClose({ now: () => Date.parse(capturedAt) + 1000,
      fetchImpl: async () => response({ ...base, date, scheduledTime, status: 'ready', capturedAt }) });
    assert.equal(result.status, 'ready');
  }
});

test('prior-day, intraday, future and fallback holdings never verify a closing capture', async () => {
  for (const extra of [
    { capturedAt: '2026-09-17T20:30:00Z' }, { capturedAt: '2026-09-18T16:06:00Z' }, { capturedAt: '2026-09-18T07:59:00Z' },
    { capturedAt: '2026-09-18T21:30:00Z' }, { capturedAt: '2026-09-18T20:30:00Z', fallback: true },
    { capturedAt: '2026-09-18T20:30:00Z', verifiedAtCapture: false },
  ]) {
    const result = await runAnalystPortfolioClose({ now: () => NOW,
      fetchImpl: async () => response({ ...base, status: 'ready', ...extra }) });
    assert.equal(result.reason, 'capture_not_verified');
  }
});

test('an uncertain POST is followed without duplicate capture requests', async () => {
  const calls = [];
  const result = await runAnalystPortfolioClose({ now: () => NOW, sleep: async () => {}, fetchImpl: async (_url, options) => {
    calls.push(options.method);
    if (calls.length === 2) throw new Error('Temporary timeout');
    return response({ ...base, status: calls.length === 1 ? 'pending' : 'ready', capturedAt: '2026-09-18T20:30:00Z' });
  } });
  assert.equal(result.status, 'ready');
  assert.deepEqual(calls, ['GET', 'POST', 'GET']);
});

test('unverified responses, unavailable sources and transport failures remain failures', async () => {
  for (const [extra, cache, expected] of [
    [{ status: 'pending', date: '2026-09-17' }, 'no-store', 'failed'],
    [{ status: 'pending' }, 'max-age=600', 'failed'],
    [{ status: 'blocked', reason: 'holdings_unavailable' }, 'no-store', 'blocked'],
    [{ status: 'failed', reason: 'capture_failed' }, 'no-store', 'failed'],
  ]) {
    const result = await runAnalystPortfolioClose({ now: () => NOW, fetchImpl: async () => response({ ...base, ...extra }, cache) });
    assert.equal(result.status, expected);
  }
  const result = await runAnalystPortfolioClose({ now: () => NOW, sleep: async () => {}, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(result.reason, 'capture_endpoint_unavailable');
});

test('a later hourly run retries a failed or blocked capture once its throttle has elapsed', async () => {
  for (const [first, retryAt, expectedCalls] of [
    [{ status: 'failed', reason: 'review_failed', runId: 'failed-run' }, '2026-09-18T20:30:00Z', ['GET', 'POST', 'GET']],
    [{ status: 'blocked', reason: 'current_holdings_unavailable' }, undefined, ['GET', 'POST', 'GET']],
    [{ status: 'failed', reason: 'review_failed' }, '2026-09-18T21:00:00Z', ['GET']],
  ]) {
    const calls = [];
    const result = await runAnalystPortfolioClose({ now: () => NOW, sleep: async () => {}, fetchImpl: async (_url, options) => {
      calls.push(options.method);
      if (calls.length === 1) return response({ ...base, ...first, ...(retryAt ? { retryAt } : {}) });
      return response({ ...base, runId: 'retry-run', status: calls.length === 2 ? 'running' : 'ready', capturedAt: '2026-09-18T20:30:00Z' });
    } });
    assert.deepEqual(calls, expectedCalls);
    assert.equal(result.status, expectedCalls.length > 1 ? 'ready' : 'failed');
  }
});

test('does not POST before the scheduled time or wait beyond the bounded deadline', async () => {
  const early = await runAnalystPortfolioClose({ now: () => Date.parse('2026-09-18T20:04:30Z'),
    sleep: async () => { throw new Error('An early check must not wait.'); },
    fetchImpl: async (_url, options) => { assert.equal(options.method, 'GET'); return response({ ...base, status: 'pending' }); } });
  assert.equal(early.reason, 'capture_not_due');
  let clock = NOW;
  const timeout = await runAnalystPortfolioClose({ now: () => clock, timeoutMs: 2, sleep: async () => { clock += 2; },
    fetchImpl: async () => response({ ...base, status: 'running' }) });
  assert.equal(timeout.reason, 'capture_timeout');
});
