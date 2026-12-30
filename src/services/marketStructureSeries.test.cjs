const test = require('node:test');
const assert = require('node:assert/strict');
const { createGexLoader, gexYearPercentile, parseGex, realizedSeries, realizedYearPercentile } = require('./marketStructureSeries.cjs');

const day = (index) => new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
let price = 5000;
const closes = Array.from({ length: 400 }, (_, index) => ({ date: day(index), close: (price *= 1 + Math.sin(index * 1.7) * 0.01 * (1 + index / 400)) }));

test('realized volatility is the bias-corrected 10-day exponentially weighted deviation of daily returns', () => {
  const returns = closes.slice(1).map((row, index) => row.close / closes[index].close - 1);
  const weights = returns.map((_, index) => (9 / 11) ** (returns.length - 1 - index));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const mean = returns.reduce((sum, value, index) => sum + value * weights[index], 0) / total;
  const spread = returns.reduce((sum, value, index) => sum + weights[index] * (value - mean) ** 2, 0) / total;
  const unbiased = spread * total ** 2 / (total ** 2 - weights.reduce((sum, weight) => sum + weight ** 2, 0));
  assert.ok(Math.abs(realizedSeries(closes).at(-1).value - Math.sqrt(unbiased * 252) * 100) < 1e-9);
});

test('a printed reading is ranked only when the closes reproduce it, on its session or the one before', () => {
  const series = realizedSeries(closes);
  const at = series.length - 1;
  const expected = (series.slice(at - 252, at).filter((row) => row.value < series[at].value).length / 252) * 100;
  assert.equal(realizedYearPercentile(series[at].value, series[at].date, closes), expected);
  assert.notEqual(realizedYearPercentile(series[at - 1].value, series[at].date, closes), null);
  assert.equal(realizedYearPercentile(series[at].value * 2, series[at].date, closes), null);
  assert.equal(realizedYearPercentile(series[at].value, '2030-01-01', closes), null);
  assert.equal(realizedYearPercentile(series[120].value, series[120].date, closes), null);
});

test('GEX ranks the chart session against the year before it and never a later one', () => {
  const gex = closes.map((row, index) => ({ date: row.date, value: index }));
  assert.equal(gexYearPercentile(day(300), gex), 100);
  assert.equal(gexYearPercentile(day(100), gex), null);
  assert.equal(gexYearPercentile(day(300), []), null);
  assert.deepEqual(parseGex('date,price,dix,gex\n2026-12-28,7418.97,0.44,4660289415.25\n2026-12-29,7400,0.4,\n'), [{ date: '2026-12-28', value: 4660289415.25 }]);
});

test('a failed GEX read keeps the last one', async () => {
  let now = 0; let fail = false;
  const load = createGexLoader({ clock: () => now, httpClient: { get: async () => { if (fail) throw new Error('down'); return { data: 'date,price,dix,gex\n2026-12-28,1,1,5' }; } } });
  const first = await load();
  now = 2 * 3_600_000; fail = true;
  assert.deepEqual(await load(), first);
});
