'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createManualTextEntryFiling } = require('./manualTextEntryFiling.cjs');

const MOVERS = ['TOP DAILY MOVERS', 'NBIS', 'Nebius Group', 'Signal Strength', '$101.20 -6.1%'].join('\n');
const promised = fn => (...args) => ({ promise: async () => fn(...args) });
function fixture({ stored = null, reply = { results: [{ product: 'manual-text-entry', marketDate: '2026-12-01', entityEventCount: 1 }] }, functionError, enabled = true } = {}) {
  const calls = { put: [], invoke: [] };
  const file = createManualTextEntryFiling({ bucket: 'raw', enabled: () => enabled, now: () => new Date('2026-12-02T01:30:00Z'),
    s3: { headObject: promised(() => { if (!stored) throw Object.assign(new Error('missing'), { code: 'NotFound' }); return { Metadata: stored }; }),
      putObject: promised(params => { calls.put.push(params); return {}; }) },
    lambda: { invoke: promised(params => { calls.invoke.push(params); return { Payload: JSON.stringify(reply), ...(functionError ? { FunctionError: 'Unhandled' } : {}) }; }) } });
  return { file, calls };
}

test('a product layout is stored once and sent through the research Lambda, dated the New York day', async () => {
  const { file, calls } = fixture();
  const result = await file({ text: MOVERS, filename: null });
  assert.equal(result.status, 'filed');
  assert.equal(result.entityEventCount, 1);
  assert.match(calls.put[0].Key, /^hedgeye-uploads\/manual\/manual-text-entry\/2026-12-01\/[a-f0-9]{64}\.txt$/);
  assert.equal(calls.put[0].Metadata['publication-date'], '2026-12-01');
  const job = JSON.parse(calls.invoke[0].Payload);
  assert.deepEqual([job.bucket, job.key, job.reportType, job.marketDate, job.publishedAt], ['raw', calls.put[0].Key, 'manual-text-entry', '2026-12-01', '2026-12-02T01:30:00.000Z']);
  assert.equal(calls.invoke[0].FunctionName, 'market-dashboard-hedgeye-pdf-processor-v1');
});

test('the same text entered again keeps its first entry time and is not stored twice', async () => {
  const { file, calls } = fixture({ stored: { 'published-at': '2026-12-01T15:00:00.000Z' } });
  assert.equal((await file({ text: MOVERS })).status, 'filed');
  assert.equal(calls.put.length, 0);
  assert.equal(JSON.parse(calls.invoke[0].Payload).publishedAt, '2026-12-01T15:00:00.000Z');
});

test('prose is not an edition, filing waits for the build that knows the product, and a Lambda refusal is reported', async () => {
  const prose = fixture();
  assert.deepEqual(await prose.file({ text: 'Thoughts on AAPL.' }), { status: 'not-a-product-layout' });
  const off = fixture({ enabled: false });
  assert.deepEqual(await off.file({ text: MOVERS }), { status: 'not-enabled', kind: 'movers', rows: 1 });
  assert.equal(off.calls.put.length + off.calls.invoke.length + prose.calls.invoke.length, 0);
  assert.equal((await fixture({ reply: { results: [{ product: 'manual-text-entry', status: 'unsupported', entityEventCount: 0 }] } }).file({ text: MOVERS })).status, 'failed');
  const failed = await fixture({ reply: { errorMessage: 'manual-text-entry text names no security with a product' }, functionError: true }).file({ text: MOVERS });
  assert.deepEqual([failed.status, failed.error], ['failed', 'manual-text-entry text names no security with a product']);
});
