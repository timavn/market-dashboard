const test = require('node:test');
const assert = require('node:assert/strict');
const { realizedVolReading, horizonYears, expectedMoveReading } = require('./predictionExpectedMove.cjs');

const bars = (closes, start = '2026-11-01') => closes.map((close, index) => {
  const date = new Date(`${start}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + index);
  return { date: date.toISOString().slice(0, 10), close };
});
// Closes alternating +1% and −1%: a daily log-change of about 1%.
const zigzag = Array.from({ length: 30 }, (_, index) => (index % 2 ? 101 : 100));

test('realized volatility annualizes the last 21 daily changes before the quote day', () => {
  const reading = realizedVolReading({ value: 100, asOf: '2026-12-08T15:00:00Z' }, bars(zigzag), 'metals');
  assert.equal(reading.sessions, 21);
  assert.equal(reading.unit, '%');
  assert.ok(Math.abs(reading.value - 1.02 * Math.sqrt(252)) < 0.5);
  const crypto = realizedVolReading({ value: 100, asOf: '2026-12-08T15:00:00Z' }, bars(zigzag), 'crypto');
  assert.ok(Math.abs(crypto.value / reading.value - Math.sqrt(365 / 252)) < 1e-9);
  assert.equal(realizedVolReading({ value: 100 }, bars(zigzag.slice(0, 10)), 'metals'), null);
});

test('yields read in basis points', () => {
  const yields = Array.from({ length: 30 }, (_, index) => (index % 2 ? 5.05 : 5));
  const reading = realizedVolReading({ value: 5, asOf: '2026-12-08T15:00:00Z' }, bars(yields), 'rates');
  assert.equal(reading.unit, 'bp');
  assert.ok(Math.abs(reading.value - 5.12 * Math.sqrt(252)) < 1);
});

test('a horizon counts weekday hours, and every hour for crypto', () => {
  // Friday 4 PM to Monday 4 PM New York: one weekday day of clock, three for crypto.
  const [from, to] = ['2026-12-04T21:00:00Z', '2026-12-07T21:00:00Z'];
  assert.ok(Math.abs(horizonYears(from, to, 'metals') - 1 / 252) < 1e-6);
  assert.ok(Math.abs(horizonYears(from, to, 'crypto') - 3 / 365) < 1e-9);
  assert.equal(horizonYears(to, from, 'metals'), null);
});

test('an event move sets Kalshi beside options and realized over the same horizon', () => {
  const row = { group: 'metals', volatility: { symbol: 'GVZ', value: 31.75 }, realizedVol: { value: 15.87, sessions: 21, through: '2026-12-04' } };
  // One weekday day to the close: options imply 31.75 / √252 = 2%, realized 1%.
  const reading = expectedMoveReading(row, [{ duration: 'daily', event: 'KXGOLDD-X', ladder: { centre: 4000, sigma: 60 },
    closeTime: '2026-12-08T21:00:00Z' }], new Date('2026-12-07T21:00:00Z'));
  const [move] = reading.events;
  assert.ok(Math.abs(move.kalshi - 1.5) < 1e-9);
  assert.ok(Math.abs(move.options - 2) < 0.01);
  assert.ok(Math.abs(move.vsOptionsPct + 25) < 0.5);
  assert.ok(Math.abs(move.vsRealizedPct - 50) < 1);
  assert.ok(Math.abs(reading.premiumPct - 100) < 0.5);
  assert.equal(reading.gauge, 'GVZ');
});

test('no gauge still gives Kalshi against realized, and CPI gets no block', () => {
  const reading = expectedMoveReading({ group: 'metals', volatility: null, realizedVol: { value: 30 } },
    [{ duration: 'daily', event: 'E', ladder: { centre: 5, sigma: 0.05 }, closeTime: '2026-12-08T21:00:00Z' }], new Date('2026-12-07T21:00:00Z'));
  assert.equal(reading.events[0].options, null);
  assert.equal(reading.premiumPct, null);
  assert.ok(reading.events[0].vsRealizedPct !== null);
  assert.equal(expectedMoveReading({ group: 'inflation' }, [], new Date()), null);
  assert.equal(expectedMoveReading({ group: 'metals' }, [], new Date()), null);
});
