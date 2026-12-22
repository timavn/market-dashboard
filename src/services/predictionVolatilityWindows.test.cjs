const test = require('node:test');
const assert = require('node:assert/strict');
const { barsFor, createIntradayBarsLoader, realizedWindow, volatilityWindows } = require('./predictionVolatilityWindows.cjs');

const MINUTE = 60_000;
const at = (value) => Date.parse(value);
const near = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not near ${expected}`);
// Bars every `step` whose log price alternates by `pct` percent, so every change has the same size.
const zigzag = (from, to, step, pct, open = () => true) => {
  const bars = [];
  for (let time = at(from), index = 0; time <= at(to); time += step) {
    if (!open(time)) continue;
    bars.push({ at: time, close: 100 * Math.exp(index % 2 ? pct / 100 : 0) });
    index += 1;
  }
  return bars;
};
const FIVE = 5 * MINUTE;
const HOUR = 60 * MINUTE;

test('crypto annualizes the last 24 clock hours over 365 days', () => {
  const bars = zigzag('2026-12-10T00:00:00Z', '2026-12-21T17:00:00Z', FIVE, 0.1);
  const vol = realizedWindow(bars, { group: 'crypto', now: at('2026-12-21T17:00:00Z'), days: 1, stepMs: FIVE });
  // 288 changes of 0.1% a day.
  near(vol, 0.1 * Math.sqrt(288 * 365), 0.3);
});

test('a weekend neither adds time nor hides the gap across it', () => {
  // Weekdays 9:30-16:00 New York only, flat but for a 1% jump from Friday's close to Monday's open.
  const open = (time) => {
    const date = new Date(time - 5 * HOUR);
    const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
    return ![0, 6].includes(date.getUTCDay()) && minutes >= 570 && minutes < 960;
  };
  const bars = zigzag('2026-12-10T00:00:00Z', '2026-12-21T17:00:00Z', FIVE, 0.02, open)
    .map((bar) => (bar.at >= at('2026-12-21T00:00:00Z') ? { ...bar, close: bar.close * Math.exp(0.01) } : bar));
  const vol = realizedWindow(bars, { group: 'indices', now: at('2026-12-21T17:00:00Z'), days: 1, stepMs: FIVE });
  // Friday noon to Monday noon holds one session: 78 changes of 0.02% and the 1% gap, over one trading day.
  near(vol, Math.sqrt((78 * 0.02 ** 2 + 1) * 252), 0.4);
  // Read on Saturday, the window is Friday's whole day.
  assert.ok(realizedWindow(bars.filter((bar) => bar.at < at('2026-12-19T00:00:00Z')),
    { group: 'indices', now: at('2026-12-19T18:00:00Z'), days: 1, stepMs: FIVE }) > 0);
});

test('yields read in basis points', () => {
  const bars = zigzag('2026-12-09T00:00:00Z', '2026-12-18T20:00:00Z', FIVE, 0).map((bar, index) => ({ ...bar, close: index % 2 ? 5.01 : 5 }));
  const vol = realizedWindow(bars, { group: 'rates', now: at('2026-12-18T20:00:00Z'), days: 1, stepMs: FIVE });
  near(vol, 1 * Math.sqrt(288 * 252), 1);
});

test('no reading from a stopped feed, a short history or too few prices', () => {
  const now = at('2026-12-21T17:00:00Z');
  const read = (bars, group = 'crypto', days = 1) => realizedWindow(bars, { group, now, days, stepMs: FIVE });
  assert.equal(read(zigzag('2026-12-10T00:00:00Z', '2026-12-21T12:00:00Z', FIVE, 0.1)), null);
  assert.equal(read(zigzag('2026-12-21T08:00:00Z', '2026-12-21T17:00:00Z', FIVE, 0.1)), null);
  assert.equal(read(zigzag('2026-12-10T00:00:00Z', '2026-12-21T17:00:00Z', 3 * HOUR, 0.1)), null);
  assert.equal(read([]), null);
  assert.equal(read(null, 'metals'), null);
});

test('one row carries every options index with its year rank; CPI has none', () => {
  const now = '2026-12-21T17:00:00Z';
  const history = Array.from({ length: 40 }, (_, index) => ({ date: new Date(at('2026-11-11T00:00:00Z') + index * 86_400_000).toISOString().slice(0, 10), close: index % 2 ? 101 : 100 }));
  const row = volatilityWindows({ group: 'crypto', price: { value: 100, asOf: now }, history, now,
    gauges: [{ symbol: 'BITVX', value: 80.39, yearPercentile: 97 }, { symbol: 'DVOL', value: null, unavailable: true }],
    bars: zigzag('2026-12-10T00:00:00Z', now, FIVE, 0.1) });
  assert.deepEqual(row.options, [{ symbol: 'BITVX', value: 80.39, percentile: 97 }]);
  assert.ok(row.d1 > 0 && row.d7 > 0);
  // Thirty daily changes of about 1%, not the 21 sessions other markets use.
  near(row.d30, 1.01 * Math.sqrt(365), 0.4);
  assert.equal(volatilityWindows({ group: 'inflation', now }), null);
  assert.equal(volatilityWindows({ group: 'metals', gauges: [], history: [], bars: null, now }), null);
});

test('a market whose futures roll reads the delivery month priced nearest its own price', () => {
  const months = { CLF27: [{ at: 1, close: 84 }], CLG27: [{ at: 1, close: 81.3 }], CLH27: [{ at: 1, close: 79 }] };
  assert.equal(barsFor(['CLF27', 'CLG27', 'CLH27'], months, { value: 81.5 }), months.CLG27);
  assert.equal(barsFor(['GC=F'], { 'GC=F': months.CLF27 }, null), months.CLF27);
  assert.equal(barsFor([], months, { value: 1 }), null);
});

test('the loader keeps readable symbols, drops gaps and is quiet about an expired month', async () => {
  const warnings = [];
  let calls = 0;
  const load = createIntradayBarsLoader({ clock: () => at('2026-12-21T17:00:00Z'), logger: { warn: (text) => warnings.push(text) }, httpClient: { get: async (url) => {
    calls += 1;
    if (url.includes('BZF27')) throw Object.assign(new Error('404'), { response: { status: 404 } });
    if (url.includes('BAD')) throw new Error('timeout');
    return { data: { chart: { result: [{ meta: { dataGranularity: '5m' }, timestamp: [10, 20, 30], indicators: { quote: [{ close: [1, null, 3] }] } }] } } };
  } } });
  assert.deepEqual(await load(['ETH-USD', 'BZF27.NYM', 'BAD']), { 'ETH-USD': [{ at: 10_000, close: 1 }, { at: 30_000, close: 3 }] });
  assert.equal(warnings.length, 1);
  await load(['ETH-USD']);
  assert.equal(calls, 3);
});
