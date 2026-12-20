const test = require('node:test');
const assert = require('node:assert/strict');
const { accountPerformance, contractResearch, kalshiPerformance } = require('./performanceRecords.cjs');

const close = (actual, expected, digits = 6) => assert.equal(Math.round(actual * 10 ** digits), Math.round(expected * 10 ** digits));

test('account returns leave deposits and withdrawals out and chain the days', () => {
  const result = accountPerformance({
    nav: [{ date: '2026-12-01', total: 1000 }, { date: '2026-12-02', total: 1600 }, { date: '2026-12-03', total: 1540 }],
    // $500 deposited on the 2nd: of the $600 rise only $100 is performance.
    flows: [{ date: '2026-12-02', amount: 500 }],
  });
  assert.equal(result.available, true);
  assert.equal(result.days[1].pnl, 100);
  close(result.days[1].returnPct, 10);
  close(result.days[0].returnPct, (-60 / 1600) * 100);
  const mtd = result.periods.find((period) => period.label === 'MTD');
  close(mtd.returnPct, (1.1 * (1 - 60 / 1600) - 1) * 100);
  assert.equal(mtd.pnl, 40);
  assert.equal(mtd.partial, true); // its base, the last November value, is not stored
  assert.equal(result.periods.find((period) => period.label === '1Y').partial, true);
  assert.equal(result.depositsNet, 500);
  close(result.maxDrawdownPct, (-60 / 1600) * 100);
});

test('a flow between two statement days counts on the later day', () => {
  const result = accountPerformance({
    nav: [{ date: '2026-12-04', total: 1000 }, { date: '2026-12-07', total: 900 }],
    flows: [{ date: '2026-12-05', amount: -100 }],
  });
  assert.equal(result.days[0].pnl, 0);
});

test('no daily values means no performance', () => {
  assert.equal(accountPerformance({ nav: [] }).available, false);
});

test('Kalshi results group fills by the line close and count a line won or lost on its net', () => {
  const fills = [
    // A buy and the sell that closed it on one line: +$3 net, one line won.
    { status: 'settled', ticker: 'KXGOLDD-26DEC03-T1', market: 'gold', closes: '2026-12-03T22:00:00Z', pnl: 10, fee: 1 },
    { status: 'settled', ticker: 'KXGOLDD-26DEC03-T1', market: 'gold', closes: '2026-12-03T22:00:00Z', pnl: -7, fee: 1 },
    { status: 'settled', ticker: 'KXBTCD-26DEC04-T2', market: 'bitcoin', closes: '2026-12-04T22:00:00Z', pnl: -5, fee: 0.5 },
    { status: 'open', ticker: 'KXCPI-26DEC-T3', market: 'cpi', contracts: 10, price: 0.4 },
  ];
  const result = kalshiPerformance(fills, { markets: { gold: 'Gold' } });
  assert.equal(result.totals.pnl, -2);
  assert.equal(result.totals.lines, 2);
  assert.equal(result.totals.won, 1);
  assert.equal(result.totals.lost, 1);
  assert.equal(result.totals.openFills, 1);
  assert.deepEqual(result.days.map((day) => [day.date, day.pnl]), [['2026-12-04', -5], ['2026-12-03', 3]]);
  assert.deepEqual(result.curve.map((day) => day.cumulative), [3, -2]);
  assert.equal(result.byMarket[0].label, 'Gold');
});

const snapshot = (event, takenAt, readings, realizedMoves, extra = {}) => ({
  kind: 'contract-snapshot', snapshot: 'open', event, takenAt, marketDate: takenAt.slice(0, 10), readings,
  status: realizedMoves === null ? 'open' : 'settled', realizedMoves, group: 'metals', decision: { sized: false }, ...extra,
});

test('research scores each event once, on its first reading, against Kalshi\'s centre', () => {
  const snapshots = [
    snapshot('E1', '2026-12-03T14:00:00Z', { trend: 'BEARISH', setupSide: 'SHORT' }, -1.2),
    // A later reading of the same event is not counted again.
    snapshot('E1', '2026-12-03T20:00:00Z', { trend: 'BULLISH' }, -1.2, { snapshot: 'close' }),
    snapshot('E2', '2026-12-03T14:00:00Z', { trend: 'BEARISH' }, 0.5),
    snapshot('E3', '2026-12-03T14:00:00Z', { trend: 'BULLISH', research: { bullish: 2, bearish: 1 } }, 0.8),
    snapshot('E4', '2026-12-03T14:00:00Z', { trend: 'BULLISH' }, null),
  ];
  const result = contractResearch(snapshots);
  assert.equal(result.sample.events, 4);
  assert.equal(result.sample.settled, 3);
  assert.equal(result.sample.open, 1);
  const trend = result.indicators.find((row) => row.key === 'trend');
  assert.equal(trend.calls, 3);
  assert.equal(trend.hits, 2);
  close(trend.avgMoves, (1.2 - 0.5 + 0.8) / 3);
  const setup = result.indicators.find((row) => row.key === 'setup');
  assert.equal(setup.calls, 1);
  assert.equal(setup.hitRatePct, 100);
  assert.equal(result.indicators.find((row) => row.key === 'research').calls, 1);
  assert.equal(result.baseline.above, 2);
  assert.equal(result.baseline.below, 1);
});

test('performance starts the day the account was funded, even by a transfer of positions', () => {
  const result = accountPerformance({
    nav: [{ date: '2026-05-14', total: 0 }, { date: '2026-05-15', total: 3 }, { date: '2026-05-18', total: 195000 }, { date: '2026-05-19', total: 196950 }],
  });
  assert.equal(result.curve[0].date, '2026-05-18');
  close(result.periods.find((period) => period.label === '1D').returnPct, 1);
});

const runOf = (from, to, valueOn = () => 100000) => {
  const nav = [];
  for (let day = new Date(`${from}T12:00:00Z`); day <= new Date(`${to}T12:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    nav.push({ date, total: valueOn(date) });
  }
  return nav;
};
const fromOf = (result, label) => result.periods.find((period) => period.label === label).from;

test('a month back from a month\'s last days stops at the shorter month\'s end, so no window drops its first days', () => {
  const firstCounted = (last, label, start = '2025-01-01') => fromOf(accountPerformance({ nav: runOf(start, last) }), label);
  // Dec 31: one month back is Nov 30, so Dec 1 counts (it rolled to Dec 1 and dropped it).
  assert.equal(firstCounted('2026-12-31', '1M'), '2026-12-01');
  assert.equal(firstCounted('2026-12-31', '3M'), '2026-10-01');
  assert.deepEqual(['2027-03-29', '2027-03-30', '2027-03-31'].map((last) => firstCounted(last, '1M')), ['2027-03-01', '2027-03-01', '2027-03-01']);
  assert.equal(firstCounted('2027-05-31', '1M'), '2027-05-01');
  assert.equal(firstCounted('2027-05-31', '3M'), '2027-03-01');
  assert.equal(firstCounted('2027-01-31', '1M'), '2027-01-01');
  assert.equal(firstCounted('2028-02-29', '1Y', '2026-06-01'), '2027-03-01');
  // An ordinary day is unchanged.
  assert.equal(firstCounted('2026-12-15', '1M'), '2026-11-16');
  assert.equal(firstCounted('2026-12-15', '1W'), '2026-12-09');
  // A 2% move on Dec 1 is in both MTD and 1M on Dec 31.
  const moved = accountPerformance({ nav: runOf('2026-06-01', '2026-12-31', (date) => (date >= '2026-12-01' ? 102000 : 100000)) });
  close(moved.periods.find((period) => period.label === 'MTD').returnPct, 2);
  close(moved.periods.find((period) => period.label === '1M').returnPct, 2);
});

test('only the opening days can be the funding day: a bad low reading later keeps the history', () => {
  const nav = [['2026-05-14', 100000], ['2026-05-15', 101000], ['2026-05-18', 3000], ['2026-05-19', 101500], ['2026-05-20', 102000]]
    .map(([date, total]) => ({ date, total }));
  assert.equal(accountPerformance({ nav }).curve[0].date, '2026-05-14');
  // A deposit far larger than the account, after it is funded, is netted out and resets nothing.
  const grown = accountPerformance({ nav: [...runOf('2026-05-01', '2026-05-20', () => 100), { date: '2026-05-21', total: 3100 }],
    flows: [{ date: '2026-05-21', amount: 3000 }] });
  assert.equal(grown.curve[0].date, '2026-05-01');
  assert.equal(grown.depositsNet, 3000);
});

test('All covers everything stored and outlives the first year', () => {
  const young = accountPerformance({ nav: runOf('2026-09-01', '2026-12-15') });
  assert.deepEqual(young.periods.filter((period) => period.partial).map((period) => period.label), ['YTD', '1Y', 'All']);
  const old = accountPerformance({ nav: runOf('2026-04-29', '2027-06-15') });
  assert.deepEqual(old.periods.filter((period) => period.partial).map((period) => [period.label, period.from]), [['All', '2026-04-30']]);
});
