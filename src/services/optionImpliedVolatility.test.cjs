'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createImpliedVolatilityHandler, latestImplied } = require('./optionImpliedVolatility.cjs');

const NOW = Date.parse('2026-12-20T02:00:00Z');
const history = { QQQ: { implied: [['2026-12-17', 0.23], ['2026-12-18', 0.2]] }, OLD: { implied: [['2026-12-01', 0.4]] }, CLOX: { implied: [] }, ODD: {} };

test('each security reads its newest implied volatility, and one without a recent reading is left out', () => {
  assert.deepEqual(latestImplied(history, ['QQQ', 'OLD', 'CLOX', 'ODD', 'NONE'], NOW), { QQQ: { value: 0.2, asOf: '2026-12-18' } });
  assert.deepEqual(latestImplied(null, ['QQQ'], NOW), {});
});

test('the route refuses bad symbols and reports a missing file as unavailable, never as an empty reading', async () => {
  const call = async (symbols) => {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await createImpliedVolatilityHandler({ file: '/nonexistent/history.json' })({ query: { symbols } }, res);
    return res;
  };
  assert.equal((await call('')).code, 400);
  assert.equal((await call('../etc')).code, 400);
  const missing = await call('QQQ');
  assert.equal(missing.code, 503);
  assert.equal(missing.body.implied, undefined);
});
