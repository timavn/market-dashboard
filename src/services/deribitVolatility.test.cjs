const test = require('node:test');
const assert = require('node:assert/strict');
const { dvolRow, fetchDvolRows } = require('./deribitVolatility.cjs');

const NOW = Date.parse('2026-12-21T17:00:00Z');
const DAY = 86_400_000;
// 366 daily candles ending today: 50, but for the last few.
const candles = (closes) => Array.from({ length: 366 }, (_, index) => {
  const back = 365 - index;
  return [Date.parse('2026-12-21T00:00:00Z') - back * DAY, 0, 0, 0, closes[back] ?? 50];
});

test('a DVOL row reads like a Cboe index: level, trading-day changes and its year rank', () => {
  // Today 74, yesterday (Sunday) 73, Friday 72; 36 days of the past year stood above today.
  const high = Object.fromEntries(Array.from({ length: 36 }, (_, index) => [100 + index, 90]));
  const row = dvolRow(candles({ 0: 74, 1: 73, 3: 72, ...high }), { now: NOW });
  assert.equal(row.lastPx, 74);
  // Against Friday's close, as BITVX reads on a Monday.
  assert.ok(Math.abs(row.dayChangePct - (74 / 72 - 1) * 100) < 0.01);
  assert.equal(row.monthChangePct, 48);
  assert.ok(Math.abs(row.yearPercentile - (329 / 365) * 100) < 1e-9);
  assert.equal(row.availability, 'available');
  // The sizing reads a weekly change to open far lines; this index gives it none.
  assert.equal('weekChangePct' in row, false);
});

test('an old or empty series is no reading', () => {
  assert.equal(dvolRow(candles({}), { now: NOW + 3 * DAY }), null);
  assert.equal(dvolRow([], { now: NOW }), null);
  assert.equal(dvolRow(candles({}).slice(-40), { now: NOW }).yearPercentile, null);
});

test('one failed currency leaves the other', async () => {
  const rows = await fetchDvolRows([{ name: 'DVOL_BTC', currency: 'BTC' }, { name: 'DVOL_ETH', currency: 'ETH' }], { now: NOW, logger: {},
    httpClient: { get: async (_url, { params }) => {
      if (params.currency === 'BTC') throw new Error('timeout');
      return { data: { result: { data: candles({ 0: 74 }) } } };
    } } });
  assert.deepEqual(Object.keys(rows), ['DVOL_ETH']);
});
