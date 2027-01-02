const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOpportunities, opportunityRow } = require('./optionOpportunities.cjs');

const day = index => new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);
// 100 sessions: implied volatility climbs from 20% to 39.8%; the shares alternate +1% and -1%.
const record = (count = 100) => ({
  implied: Array.from({ length: count }, (_, index) => [day(index), 0.2 + index * 0.002]),
  prices: Array.from({ length: count }, (_, index) => [day(index), 100 * (index % 2 ? 1.01 : 1)]),
});

test('rank and percentile place the newest reading in its own history', () => {
  const row = opportunityRow('AAA', record());
  assert.equal(row.asOf, day(99));
  assert.equal(row.sessions, 100);
  assert.ok(Math.abs(row.ivPct - 39.8) < 1e-9);
  assert.equal(row.ivRank, 100);
  assert.equal(row.ivPercentile, 99);
  // Daily moves of about 1% are about 16% a year.
  assert.ok(row.realizedPct > 15 && row.realizedPct < 17, String(row.realizedPct));
  assert.ok(Math.abs(row.premiumPts - (row.ivPct - row.realizedPct)) < 1e-9);
  assert.ok(row.premiumZ > 1.5, 'the premium is at its widest');
});

test('a short history is listed without a rank', () => {
  const row = opportunityRow('NEW', record(30));
  assert.deepEqual([row.ivRank, row.ivPercentile, row.premiumZ], [null, null, null]);
  assert.ok(row.ivPct > 0);
});

test('securities are ordered by rank, unranked last, and bad rows are dropped', () => {
  const flat = record();
  flat.implied = flat.implied.map(([date], index) => [date, 0.4 - index * 0.002]);
  const board = buildOpportunities({ low: flat, high: record(), fresh: record(30), empty: { implied: [], prices: [] }, junk: null });
  assert.deepEqual(board.rows.map(row => row.symbol), ['HIGH', 'LOW', 'FRESH']);
  assert.equal(board.asOf, day(99));
});
