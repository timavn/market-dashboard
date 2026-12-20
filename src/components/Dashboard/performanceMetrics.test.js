import { MIN_RATIO_DAYS, chartPoints, windowPerformance } from './performanceMetrics';

import { isTradingDateKey } from '../../utils/usEquityMarketCalendar.cjs';

// Consecutive market sessions after `start`, as the statements store them.
const dayList = (returns, start = '2026-01-01') => {
  let value = 100;
  let time = Date.parse(`${start}T12:00:00Z`);
  return [{ date: start, value, pnl: null, returnPct: null }, ...returns.map((r) => {
    let date;
    do { time += 86_400_000; date = new Date(time).toISOString().slice(0, 10); } while (!isTradingDateKey(date));
    const pnl = value * r / 100;
    value += pnl;
    return { date, value, pnl, returnPct: r };
  })];
};

test('chains daily returns and finds the deepest drawdown and its recovery', () => {
  const win = windowPerformance(dayList([10, -20, 10, 20]));
  expect(win.stats.returnPct).toBeCloseTo((1.1 * 0.8 * 1.1 * 1.2 - 1) * 100, 6);
  expect(win.stats.maxDrawdown.pct).toBeCloseTo(-20, 6);
  expect(win.stats.maxDrawdown.peak).toBe('2026-01-02');
  expect(win.stats.maxDrawdown.recovered).toBe('2026-01-07');
  expect(win.series).toHaveLength(5);
  // Too few days for ratios: they read null, never a number off four returns.
  expect(win.stats.sharpe).toBeNull();
  expect(win.stats.annualizedPct).toBeNull();
});

test('a window starting later rebases to zero at its base day', () => {
  const win = windowPerformance(dayList([10, -20, 10]), 2);
  expect(win.series[0].cumPct).toBe(0);
  expect(win.stats.returnPct).toBeCloseTo(10, 6);
});

test('Sharpe, Sortino, beta and alpha against a benchmark', () => {
  const pattern = [1, -0.5, 0.8, -0.2, 0.4];
  const returns = Array.from({ length: 40 }, (_, index) => pattern[index % pattern.length]);
  const days = dayList(returns);
  // SPY moves half as much as the account every day: beta 2, correlation 1.
  let close = 100;
  const closes = days.map((day, index) => { if (index) close *= 1 + returns[index - 1] / 200; return { date: day.date, close }; });
  const win = windowPerformance(days, 0, { benchmark: { symbol: 'SPY', closes }, riskFree: { yields: [{ date: '2025-12-31', yieldPct: 0 }] } });
  expect(win.days).toBe(40);
  expect(win.days).toBeGreaterThanOrEqual(MIN_RATIO_DAYS);
  expect(win.stats.beta).toBeCloseTo(2, 6);
  expect(win.stats.correlation).toBeCloseTo(1, 6);
  expect(win.stats.alphaPct).toBeCloseTo(0, 6);
  const mean = 0.003;
  const sd = Math.sqrt(returns.map((r) => (r / 100 - mean) ** 2).reduce((a, b) => a + b) / 39);
  expect(win.stats.sharpe).toBeCloseTo((mean / sd) * Math.sqrt(252), 6);
  const downside = Math.sqrt(returns.map((r) => Math.min(0, r / 100) ** 2).reduce((a, b) => a + b) / 40);
  expect(win.stats.sortino).toBeCloseTo((mean / downside) * Math.sqrt(252), 6);
  expect(win.stats.positiveDaysPct).toBeCloseTo(60, 6);
  expect(win.stats.best.pct).toBeCloseTo(1, 6);
  expect(win.stats.worst.pct).toBeCloseTo(-0.5, 6);
});

test('a day with five-minute readings opens up into its session and still ends on the daily close', () => {
  const days = dayList([2]);
  const win = windowPerformance(days, 0);
  const day = days[1].date;
  // Live readings run a little above the statement's values: the path keeps their shape and lands on the close.
  const intraday = { [day]: [{ time: '09:35', value: 101 }, { time: '12:00', value: 99 }, { time: '15:55', value: 102.5 }] };
  const benchmarkIntraday = { days: { [day]: [{ time: '09:35', close: 50 }, { time: '16:00', close: 51 }] } };
  const points = chartPoints(win, { intraday, benchmarkIntraday });
  expect(points.map((point) => point.time)).toEqual(['16:00', '09:35', '12:00', '15:55', '16:00']);
  expect(points[0].cumPct).toBe(0);
  expect(points.at(-1).cumPct).toBeCloseTo(2, 6);
  expect(points[1].cumPct).toBeGreaterThan(points[2].cumPct);
  expect(points[2].cumPct).toBeLessThan(0);
  expect(points[2].drawdownPct).toBeCloseTo(points[2].cumPct, 6);
  expect(points[1].value).toBe(101);
});

test('without readings, or past a month, the chart keeps the daily points', () => {
  const win = windowPerformance(dayList([1, 2]), 0);
  expect(chartPoints(win, {}).length).toBe(3);
  const long = windowPerformance(dayList(Array(30).fill(0.1)), 0);
  const intraday = { [long.series[5].date]: [{ time: '10:00', value: 1 }, { time: '11:00', value: 1 }] };
  expect(chartPoints(long, { intraday }).length).toBe(31);
});

test('a benchmark missing the last session is unavailable for it, never a flat day', () => {
  const pattern = [1, -0.5, 0.8, -0.2, 0.4];
  const returns = Array.from({ length: 30 }, (_, index) => pattern[index % pattern.length]);
  const days = dayList(returns);
  let close = 100;
  const closes = days.map((day, index) => { if (index) close *= 1 + returns[index - 1] / 100; return { date: day.date, close }; });
  const full = windowPerformance(days, 0, { benchmark: { symbol: 'SPY', closes } });
  expect(full.stats.beta).toBeCloseTo(1, 6);
  expect(full.stats.spyReturnPct).toBeCloseTo(full.stats.returnPct, 6);
  // The last ten closes never arrived (a tab left open, a failed refresh).
  const stale = windowPerformance(days, 0, { benchmark: { symbol: 'SPY', closes: closes.slice(0, -10) } });
  expect(stale.stats.beta).toBeCloseTo(1, 6);
  expect(stale.stats.correlation).toBeCloseTo(1, 6);
  expect(stale.stats.trackingErrorPct).toBeCloseTo(0, 6);
  expect(stale.stats.spyReturnPct).toBeNull();
  expect(stale.series.at(-1).spyPct).toBeNull();
  expect(stale.series.at(-11).spyPct).not.toBeNull();
});

test('a day the market was shut is not a trading day: its return joins the next session', () => {
  // Thanksgiving 2026 is stored like any other day; the benchmark has no close for it.
  const dates = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'];
  const days = dates.map((date, index) => ({ date, value: 100 + index, pnl: index ? 1 : null, returnPct: index ? [null, 1, 0.5, 2][index] : null }));
  const closes = [['2026-11-24', 100], ['2026-11-25', 101], ['2026-11-27', 103.02]].map(([date, close]) => ({ date, close }));
  const win = windowPerformance(days, 0, { benchmark: { symbol: 'SPY', closes } });
  expect(win.days).toBe(2);
  expect(win.series).toHaveLength(4);
  expect(win.stats.returnPct).toBeCloseTo((1.01 * 1.005 * 1.02 - 1) * 100, 6);
  expect(win.stats.best).toEqual({ date: '2026-11-27', pct: expect.closeTo((1.005 * 1.02 - 1) * 100, 6) });
  expect(win.stats.pnl).toBe(3);
  expect(win.stats.spyReturnPct).toBeCloseTo(3.02, 6);
  // The holiday itself shows the benchmark unchanged.
  expect(win.series[2].spyPct).toBeCloseTo(1, 6);
});
