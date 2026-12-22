/**
 * Annualized volatility side by side for the Predictive Markets board: what the options market expects (each index with
 * where it stands in its own past year) and what the price has actually done over the last 24 hours, 7 days and 30 days.
 * The renderer sets Kalshi's own annualized volatility (predictionExpectedMove.cjs) beside them.
 *
 * Realized 24h sums squared five-minute changes and 7D squared hourly changes, so both follow the market into the
 * current hour; 30D is the daily-close reading (30 changes for crypto, 21 sessions for everything else).
 * Time matches the expected moves: crypto runs every hour of a 365-day year; everything else counts the hours of
 * weekdays it traded on, over 252 days, so a weekend or a holiday never dilutes a window.
 * Units: percent of price; basis points for Treasury yields.
 */
const { realizedVolReading } = require('./predictionExpectedMove.cjs');

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const STEP_MS = 15 * 60_000;
const LOOKBACK_DAYS = 12;
const MIN_CHANGES = 20;
const CACHE_MS = 2 * 60_000;

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const easternDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = (ms) => easternDay.format(new Date(ms));
const isWeekday = (day) => ![0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

/** Where a window of `days` trading days ending now begins; null when the bars do not reach that far back. */
function windowStart(bars, now, days, crypto) {
  if (crypto) return now - days * DAY_MS;
  const traded = new Set(bars.map((bar) => dayOf(bar.at)).filter(isWeekday));
  let left = days * DAY_MS;
  for (let at = now; at > bars[0].at; at -= STEP_MS) {
    if (traded.has(dayOf(at - STEP_MS))) left -= STEP_MS;
    if (left <= 0) return at - STEP_MS;
  }
  return null;
}

/** Realized volatility over the last `days` trading days, sampled every `stepMs`: √(sum of squared changes, annualized). */
function realizedWindow(bars, { group, now, days, stepMs }) {
  const crypto = group === 'crypto';
  const sorted = (bars || []).filter((bar) => finite(bar?.at) !== null && finite(bar.close) !== null && bar.close > 0 && bar.at <= now)
    .sort((left, right) => left.at - right.at);
  if (!sorted.length) return null;
  const start = windowStart(sorted, now, days, crypto);
  if (start === null || start < sorted[0].at) return null;
  // A feed that stopped: crypto trades now, and no other market goes a whole long weekend plus a day without a bar.
  if (now - sorted.at(-1).at > (crypto ? 2 * HOUR_MS : 5 * DAY_MS)) return null;
  // The last price of each step; the price just before the window is the first change's base, so an overnight gap counts.
  const steps = new Map(sorted.map((bar) => [Math.floor(bar.at / stepMs), bar]));
  const prices = [...steps.values()];
  const first = prices.findIndex((bar) => bar.at >= start);
  if (first < 0) return null;
  const used = prices.slice(Math.max(0, first - 1));
  if (used.length - 1 < MIN_CHANGES) return null;
  const squares = used.slice(1).reduce((sum, bar, index) => sum + (group === 'rates'
    ? (bar.close - used[index].close) * 100 : Math.log(bar.close / used[index].close) * 100) ** 2, 0);
  return squares > 0 ? Math.sqrt((squares * (crypto ? 365 : 252)) / days) : null;
}

/** One market's row; null for CPI and GDP, which settle on a release rather than a price path. */
function volatilityWindows({ group, price, gauges, history, bars, now }) {
  if (['inflation', 'growth'].includes(group)) return null;
  const at = new Date(now).getTime();
  const crypto = group === 'crypto';
  const options = (gauges || []).filter((gauge) => finite(gauge?.value) !== null)
    .map((gauge) => ({ symbol: gauge.symbol, value: gauge.value, percentile: finite(gauge.yearPercentile) }));
  const d1 = realizedWindow(bars, { group, now: at, days: 1, stepMs: 5 * 60_000 });
  const d7 = realizedWindow(bars, { group, now: at, days: crypto ? 7 : 5, stepMs: HOUR_MS });
  const d30 = finite(realizedVolReading(price, history, group, crypto ? 30 : undefined)?.value);
  if (!options.length && d1 === null && d7 === null && d30 === null) return null;
  return { unit: group === 'rates' ? 'bp' : '%', options, d1, d7, d30 };
}

/** Of several delivery months' bars, the one priced nearest the board's price: a continuous series jumps when it rolls. */
function barsFor(symbols, barsBySymbol, price) {
  const listed = (symbols || []).map((symbol) => barsBySymbol?.[symbol]).filter((bars) => bars?.length);
  const target = finite(price?.value);
  if (listed.length < 2 || target === null) return listed[0] || null;
  const gap = (bars) => Math.abs(bars.at(-1).close - target);
  return listed.reduce((best, bars) => (gap(bars) < gap(best) ? bars : best));
}

/** Five-minute closes for the last 12 calendar days, by symbol; one that cannot be read is left out. */
function createIntradayBarsLoader({ httpClient = require('axios'), clock = Date.now, logger = console } = {}) {
  const cache = new Map();
  const read = async (symbol) => {
    const now = clock();
    const held = cache.get(symbol);
    if (held && now - held.at < CACHE_MS) return held.bars;
    const response = await httpClient.get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`, {
      params: { period1: String(Math.floor((now - LOOKBACK_DAYS * DAY_MS) / 1000)), period2: String(Math.floor(now / 1000)),
        interval: '5m', includePrePost: 'false' },
      timeout: 15_000, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const result = response.data?.chart?.result?.[0];
    if (result?.meta?.dataGranularity !== '5m') throw new Error('not five-minute bars');
    const closes = result.indicators?.quote?.[0]?.close || [];
    const bars = (result.timestamp || []).map((stamp, index) => ({ at: stamp * 1000, close: closes[index] }))
      .filter((bar) => finite(bar.close) !== null && bar.close > 0);
    cache.set(symbol, { at: now, bars });
    return bars;
  };
  return async (symbols) => Object.fromEntries((await Promise.all((symbols || []).map((symbol) => read(symbol)
    .then((bars) => [symbol, bars], (error) => {
      // An expired delivery month is simply no longer listed.
      if (error.response?.status !== 404) logger.warn?.(`[prediction-volatility] ${symbol}: ${error.message}`);
      return null;
    }))))
    .filter(Boolean));
}

module.exports = { barsFor, createIntradayBarsLoader, realizedWindow, volatilityWindows };
