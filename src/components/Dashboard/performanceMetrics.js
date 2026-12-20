// Fund-style statistics for the Performance window, over whichever window is selected. Pure functions over the stored
// daily account values (time-weighted, flows netted out), SPY's adjusted closes and the 13-week T-bill yield.
// Conventions: 252 trading days a year; volatility, Sharpe and Sortino from daily returns, annualised by √252; Sharpe and
// Sortino on returns in excess of the T-bill; Sortino's downside deviation over every day (shortfalls only, below the
// T-bill); beta and alpha from a daily regression on SPY; Calmar as annualised return over the window's deepest drawdown.

import { isTradingDateKey } from '../../utils/usEquityMarketCalendar.cjs';

export const YEAR_DAYS = 252;
/** Ratios on fewer daily returns than this are noise and read "—". */
export const MIN_RATIO_DAYS = 20;

const mean = (values) => (values.length ? values.reduce((total, value) => total + value, 0) / values.length : null);
const sampleSd = (values) => {
  if (values.length < 2) return null;
  const average = mean(values);
  return Math.sqrt(values.reduce((total, value) => total + (value - average) ** 2, 0) / (values.length - 1));
};

/** The row on or before each date in `dates` (ascending), from rows sorted by date. */
const asOfRow = (rows, field) => {
  const sorted = (rows || []).filter((row) => row?.date && Number.isFinite(row[field])).sort((a, b) => a.date.localeCompare(b.date));
  let index = -1;
  return (date) => {
    while (index + 1 < sorted.length && sorted[index + 1].date <= date) index += 1;
    return index >= 0 ? sorted[index] : null;
  };
};
const asOfLookup = (rows, field) => { const rowAt = asOfRow(rows, field); return (date) => rowAt(date)?.[field] ?? null; };

/**
 * The window's chart series and statistics. `days` ascending ({date, value, pnl, returnPct}); `baseIndex` is the day
 * the window starts from (its value is the base, its own return is not counted).
 */
export function windowPerformance(days, baseIndex = 0, { benchmark = null, riskFree = null } = {}) {
  const span = days.slice(Math.max(0, baseIndex));
  if (span.length < 2) return null;
  const spyRowAt = asOfRow(benchmark?.closes, 'close');
  const billAt = asOfLookup(riskFree?.yields, 'yieldPct');
  let growth = 1;
  let spyGrowth = 1;
  let peak = 1;
  let peakDate = span[0].date;
  let worst = { fall: 0, peak: null, trough: null, recovered: null };
  let priorSpy = spyRowAt(span[0].date)?.close ?? null;
  const returns = [];
  // A day the market was shut (the statements carry holidays) is not a trading day: its return joins the next one.
  let carried = null;
  const series = span.map((day, index) => {
    const spyRow = spyRowAt(day.date);
    const session = isTradingDateKey(day.date);
    // On a session the benchmark needs that session's own close. Its last close carried forward would read as a
    // flat day, and the account's whole move as excess. With the market shut, unchanged is the true reading.
    const spy = spyRow && (!session || spyRow.date === day.date) ? spyRow.close : null;
    if (index > 0) {
      const r = Number.isFinite(day.returnPct) ? day.returnPct / 100 : 0;
      const b = priorSpy && spy ? spy / priorSpy - 1 : null;
      growth *= 1 + r;
      if (b !== null) spyGrowth *= 1 + b;
      const joined = { r: (1 + (carried?.r || 0)) * (1 + r) - 1, pnl: (carried?.pnl || 0) + (Number.isFinite(day.pnl) ? day.pnl : 0),
        b: carried && carried.b === null ? null : b === null ? null : (1 + (carried?.b || 0)) * (1 + b) - 1 };
      if (session || index === span.length - 1) {
        const bill = billAt(day.date);
        returns.push({ date: day.date, ...joined, rf: Number.isFinite(bill) ? bill / 100 / YEAR_DAYS : 0 });
        carried = null;
      } else carried = joined;
    }
    if (spy) priorSpy = spy;
    if (growth >= peak) {
      if (worst.peak && !worst.recovered && worst.fall < 0) worst.recovered = day.date;
      peak = growth;
      peakDate = day.date;
    }
    const drawdown = growth / peak - 1;
    if (drawdown < worst.fall) worst = { fall: drawdown, peak: peakDate, trough: day.date, recovered: null };
    return {
      date: day.date, value: day.value, cumPct: (growth - 1) * 100,
      spyPct: benchmark && spy ? (spyGrowth - 1) * 100 : null, drawdownPct: drawdown * 100,
    };
  });

  const n = returns.length;
  const r = returns.map((row) => row.r);
  const excess = returns.map((row) => row.r - row.rf);
  const paired = returns.filter((row) => row.b !== null);
  const totalReturn = growth - 1;
  const annualized = n >= MIN_RATIO_DAYS ? growth ** (YEAR_DAYS / n) - 1 : null;
  const sd = sampleSd(r);
  const downside = Math.sqrt(mean(excess.map((value) => Math.min(0, value) ** 2)) || 0);
  let beta = null;
  let alpha = null;
  let correlation = null;
  let trackingError = null;
  let informationRatio = null;
  if (paired.length >= MIN_RATIO_DAYS) {
    const pr = paired.map((row) => row.r - row.rf);
    const pb = paired.map((row) => row.b - row.rf);
    const mr = mean(pr);
    const mb = mean(pb);
    const cov = pr.reduce((total, value, index) => total + (value - mr) * (pb[index] - mb), 0) / (paired.length - 1);
    const varB = sampleSd(pb) ** 2;
    beta = varB > 0 ? cov / varB : null;
    alpha = beta === null ? null : (mr - beta * mb) * YEAR_DAYS;
    const sdR = sampleSd(pr);
    correlation = sdR > 0 && varB > 0 ? cov / (sdR * Math.sqrt(varB)) : null;
    const active = paired.map((row) => row.r - row.b);
    const te = sampleSd(active);
    trackingError = te === null ? null : te * Math.sqrt(YEAR_DAYS);
    informationRatio = te > 0 ? (mean(active) / te) * Math.sqrt(YEAR_DAYS) : null;
  }
  const ratios = n >= MIN_RATIO_DAYS;
  const gains = r.filter((value) => value > 0);
  const losses = r.filter((value) => value < 0);
  const best = returns.reduce((top, row) => (!top || row.r > top.r ? row : top), null);
  const worstDay = returns.reduce((bottom, row) => (!bottom || row.r < bottom.r ? row : bottom), null);
  const pct = (value) => (value === null || !Number.isFinite(value) ? null : value * 100);
  return {
    series,
    from: span[0].date,
    to: span.at(-1).date,
    days: n,
    stats: {
      returnPct: pct(totalReturn),
      pnl: returns.reduce((total, row) => total + (Number.isFinite(row.pnl) ? row.pnl : 0), 0),
      // Only when the benchmark reaches the window's last day: a shorter benchmark is not the same window.
      spyReturnPct: benchmark && paired.length && returns.at(-1)?.b !== null ? pct(spyGrowth - 1) : null,
      annualizedPct: pct(annualized),
      volatilityPct: ratios && sd !== null ? pct(sd * Math.sqrt(YEAR_DAYS)) : null,
      sharpe: ratios && sd > 0 ? (mean(excess) / sampleSd(excess)) * Math.sqrt(YEAR_DAYS) : null,
      sortino: ratios && downside > 0 ? (mean(excess) / downside) * Math.sqrt(YEAR_DAYS) : null,
      calmar: annualized !== null && worst.fall < 0 ? annualized / Math.abs(worst.fall) : null,
      maxDrawdown: { pct: pct(worst.fall), peak: worst.peak, trough: worst.trough, recovered: worst.recovered },
      currentDrawdownPct: series.at(-1).drawdownPct,
      beta,
      alphaPct: pct(alpha),
      correlation,
      trackingErrorPct: pct(trackingError),
      informationRatio,
      best: best ? { date: best.date, pct: pct(best.r) } : null,
      worst: worstDay ? { date: worstDay.date, pct: pct(worstDay.r) } : null,
      positiveDaysPct: n ? (gains.length / n) * 100 : null,
      gainLossRatio: gains.length && losses.length ? mean(gains) / Math.abs(mean(losses)) : null,
    },
  };
}

const SESSION_OPEN = 9 * 60 + 30;
const SESSION_MINUTES = 390;
const minuteOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * One day's intraday path in growth terms, from the prior close `start` to this close `end`. `readings` are
 * [{time, value}] (account values or benchmark closes); `reference` is the prior session's last reading when there is
 * one. The readings give the path's shape; whatever separates their last reading from the statement's close is spread
 * evenly over the session, so the path ends exactly on the daily close the statistics use.
 */
function sessionPath(readings, start, end, reference) {
  const base = reference || readings[0].value;
  const raw = readings.map((row) => start * (row.value / base));
  const drift = end - raw.at(-1);
  return readings.map((row, index) => ({
    time: row.time,
    value: row.value,
    growth: raw[index] + drift * Math.min(1, Math.max(0, (minuteOf(row.time) - SESSION_OPEN) / SESSION_MINUTES)),
  }));
}

/**
 * The chart's points for a window: the daily series, with each day that has five-minute readings opened up into its
 * session (user-specified 2026-12-06: short windows show what happened through the day). Only windows of at most
 * `maxDays` trading days; past five days the readings thin to every 15 minutes. Drawdown peaks are the daily closes,
 * so the drawdown at each close matches the statistics.
 */
export function chartPoints(win, { intraday = {}, benchmarkIntraday = null, maxDays = 23 } = {}) {
  const daily = win?.series || [];
  const sessions = daily.slice(1).filter((point) => (intraday[point.date] || []).length >= 2).length;
  if (!sessions || win.days > maxDays) return daily.map((point) => ({ ...point, time: null }));
  const stride = win.days > 5 ? 3 : 1;
  const benchDays = benchmarkIntraday?.days || {};
  const points = [{ ...daily[0], time: '16:00' }];
  let closePeak = 1 + daily[0].cumPct / 100;
  for (let index = 1; index < daily.length; index += 1) {
    const prior = daily[index - 1];
    const day = daily[index];
    const readings = (intraday[day.date] || []).filter((row) => row.time < '16:00' && Number.isFinite(row.value));
    if (readings.length >= 2) {
      const thinned = readings.filter((row, at) => at % stride === stride - 1 || at === readings.length - 1);
      const priorReadings = intraday[prior.date] || [];
      const path = sessionPath([...readings, { time: '16:00', value: readings.at(-1).value }],
        1 + prior.cumPct / 100, 1 + day.cumPct / 100, priorReadings.at(-1)?.value);
      const bars = (benchDays[day.date] || []).filter((row) => Number.isFinite(row.close)).map((row) => ({ time: row.time, value: row.close }));
      const benchPath = bars.length >= 2 && Number.isFinite(prior.spyPct) && Number.isFinite(day.spyPct)
        ? sessionPath(bars, 1 + prior.spyPct / 100, 1 + day.spyPct / 100, (benchDays[prior.date] || []).at(-1)?.close)
        : [];
      const benchAt = (time) => {
        let found = null;
        for (const row of benchPath) { if (row.time <= time) found = row; else break; }
        return found ? (found.growth - 1) * 100 : null;
      };
      const kept = new Set(thinned.map((row) => row.time));
      path.slice(0, -1).filter((row) => kept.has(row.time)).forEach((row) => {
        points.push({
          date: day.date, time: row.time, value: row.value, cumPct: (row.growth - 1) * 100,
          spyPct: benchAt(row.time), drawdownPct: (row.growth / Math.max(closePeak, row.growth) - 1) * 100,
        });
      });
    }
    closePeak = Math.max(closePeak, 1 + day.cumPct / 100);
    points.push({ ...day, time: '16:00' });
  }
  return points;
}
