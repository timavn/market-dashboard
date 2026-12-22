/**
 * Deribit's DVOL: the 30-day volatility its Bitcoin and Ether options imply, annualized (Deribit publishes no other
 * currency). Rows take the volatility snapshot's shape, so the Predictive Markets board reads them like a Cboe index.
 * Public data, no key. Read-only.
 */
const { isTradingDateKey, percentageChange, yearPercentile } = require('./volatilitySnapshotService.cjs');

const DVOL_URL = 'https://www.deribit.com/api/v2/public/get_volatility_index_data';
const DAY_MS = 86_400_000;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The same day a calendar month earlier, held to that month's last day. */
function monthBefore(day) {
  const [year, month, date] = day.split('-').map(Number);
  const last = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  return dayOf(Date.UTC(year, month - 2, Math.min(date, last)));
}

/** Daily candles ([ms, open, high, low, close], today's still open) as one snapshot row; null without a current reading. */
function dvolRow(candles, { now = Date.now(), observedAt = now } = {}) {
  const rows = (Array.isArray(candles) ? candles : [])
    .map((candle) => ({ date: dayOf(Number(candle?.[0]) || 0), close: Number(candle?.[4]) }))
    .filter((row) => Number.isFinite(row.close) && row.close > 0)
    .sort((left, right) => left.date.localeCompare(right.date));
  const current = rows.at(-1);
  // The index trades around the clock: a newest candle older than yesterday is not a current reading.
  if (!current || current.date < dayOf(now - DAY_MS)) return null;
  const earlier = rows.filter((row) => row.date < current.date);
  // Changes count trading days like the Cboe indices beside it, so 15D is the same stretch on every row.
  const sessions = earlier.filter((row) => isTradingDateKey(row.date));
  const month = sessions.filter((row) => row.date <= monthBefore(current.date)).at(-1);
  return { lastPx: current.close, dayChangePct: percentageChange(current.close, sessions.at(-1)?.close),
    fifteenDayChangePct: percentageChange(current.close, sessions.at(-15)?.close),
    monthChangePct: percentageChange(current.close, month?.close),
    // No weekChangePct: the prediction sizing opens far lines on it, and that rule was set on the Cboe gauges only.
    yearPercentile: yearPercentile(current.close, earlier.slice(-365).map((row) => row.close), 300),
    source: 'deribit', sourceLabel: 'Deribit', asOf: new Date(observedAt).toISOString(), availability: 'available', freshness: 'current' };
}

/** `series` is [{ name, currency }]; a currency that cannot be read is left out, so its cells read N/A. */
async function fetchDvolRows(series, { httpClient = require('axios'), now = Date.now(), logger = console } = {}) {
  return Object.fromEntries((await Promise.all((series || []).map(async ({ name, currency }) => {
    try {
      const response = await httpClient.get(DVOL_URL, { timeout: 10_000,
        params: { currency, start_timestamp: now - 370 * DAY_MS, end_timestamp: now, resolution: '1D' } });
      const row = dvolRow(response.data?.result?.data, { now });
      return row ? [name, row] : null;
    } catch (error) {
      logger.warn?.(`[deribit-dvol] ${currency}: ${error.message}`);
      return null;
    }
  }))).filter(Boolean));
}

module.exports = { dvolRow, fetchDvolRows };
