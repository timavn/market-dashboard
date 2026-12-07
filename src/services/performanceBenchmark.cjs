'use strict';

// The Performance window's yardsticks: a choice of benchmarks, each a listed fund's (or Bitcoin's) daily adjusted
// closes, so dividends count (total return); and the 13-week Treasury bill yield (^IRX) as the risk-free rate for
// Sharpe and Sortino. Research history only, never a quote. Held in memory for six hours; a failed fetch leaves the
// window without that benchmark rather than failing it.

const { fetchYahooAdjustedHistoryData } = require('./providers/yahooAdjustedHistory.cjs');

// At most ten (user-specified 2026-12-06). S&P 500 is the default.
const BENCHMARKS = [
  { key: 'sp500', symbol: 'SPY', label: 'S&P 500' },
  { key: 'nasdaq100', symbol: 'QQQ', label: 'Nasdaq-100' },
  { key: 'dow', symbol: 'DIA', label: 'Dow' },
  { key: 'russell2000', symbol: 'IWM', label: 'Russell 2000' },
  { key: 'world', symbol: 'ACWI', label: 'World stocks' },
  { key: 'balanced', symbol: 'AOR', label: '60/40' },
  { key: 'bonds', symbol: 'AGG', label: 'US bonds' },
  { key: 'gold', symbol: 'GLD', label: 'Gold' },
  { key: 'commodities', symbol: 'DBC', label: 'Commodities' },
  { key: 'bitcoin', symbol: 'BTC-USD', label: 'Bitcoin' },
];
const DEFAULT_BENCHMARK = 'sp500';

const TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map();

async function series(symbol, from, { fetchHistory = fetchYahooAdjustedHistoryData, now = Date.now() } = {}) {
  const key = `${symbol}|${from}`;
  const held = cache.get(key);
  if (held && now - held.at < TTL_MS) return held.value;
  const period1 = String(Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000) - 10 * 86_400);
  try {
    const { bars } = await fetchHistory({ symbol, period1 });
    const value = bars.filter((bar) => bar.date && Number.isFinite(bar.adjustedClose ?? bar.close))
      .map((bar) => ({ date: bar.date, close: bar.adjustedClose ?? bar.close }));
    cache.set(key, { at: now, value });
    return value;
  } catch (error) {
    console.warn(`[performance-benchmark] ${symbol}: ${error.message}`);
    return held?.value || null;
  }
}

// Five-minute bars for the short windows' intraday path (regular session, Eastern times). Yahoo keeps 60 days of them.
const INTRADAY_TTL_MS = 10 * 60 * 1000;
const intradayCache = new Map();
const etParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

async function intradayBars(symbol, from, { httpClient = require('axios'), now = Date.now() } = {}) {
  const key = `${symbol}|${from}`;
  const held = intradayCache.get(key);
  if (held && now - held.at < INTRADAY_TTL_MS) return held.value;
  const earliest = Math.floor(now / 1000) - 59 * 86_400;
  const period1 = Math.max(earliest, Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000) - 4 * 86_400);
  try {
    const response = await httpClient.get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`, {
      params: { period1: String(period1), period2: String(Math.floor(now / 1000)), interval: '5m', includePrePost: 'false' },
      timeout: 20000, headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    const result = response.data?.chart?.result?.[0];
    const closes = result?.indicators?.quote?.[0]?.close || [];
    const days = {};
    (result?.timestamp || []).forEach((stamp, index) => {
      const close = closes[index];
      if (!Number.isFinite(close)) return;
      const parts = Object.fromEntries(etParts.formatToParts(new Date(stamp * 1000)).map((part) => [part.type, part.value]));
      const date = `${parts.year}-${parts.month}-${parts.day}`;
      // A bar is stamped at its start; it closes five minutes later.
      const minute = Number(parts.hour) * 60 + Number(parts.minute) + 5;
      if (minute > 16 * 60) return;
      (days[date] ||= []).push({ time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`, close });
    });
    intradayCache.set(key, { at: now, value: days });
    return days;
  } catch (error) {
    console.warn(`[performance-benchmark] ${symbol} intraday: ${error.message}`);
    return held?.value || null;
  }
}

const validFrom = (from) => /^\d{4}-\d{2}-\d{2}$/.test(String(from || ''));
const options = () => BENCHMARKS.map(({ key, symbol, label }) => ({ key, symbol, label }));

/** One benchmark's closes from `from` on, or null. */
async function benchmarkSeries(key, from, settings = {}) {
  const chosen = BENCHMARKS.find((item) => item.key === key);
  if (!chosen || !validFrom(from)) return null;
  const closes = await series(chosen.symbol, from, settings);
  return closes?.length ? { key: chosen.key, symbol: chosen.symbol, label: chosen.label, closes } : null;
}

/** One benchmark's five-minute closes by Eastern day from `from` on, or null. */
async function benchmarkIntraday(key, from, settings = {}) {
  const chosen = BENCHMARKS.find((item) => item.key === key);
  if (!chosen || !validFrom(from)) return null;
  const days = await intradayBars(chosen.symbol, from, settings);
  const kept = days ? Object.fromEntries(Object.entries(days).filter(([date]) => date >= from)) : {};
  return Object.keys(kept).length ? { key: chosen.key, symbol: chosen.symbol, label: chosen.label, days: kept } : null;
}

/** The default benchmark, the T-bill yield (annual %, by day) and the list of benchmarks, from `from` on. */
async function performanceBenchmark(from, settings = {}) {
  if (!validFrom(from)) return { benchmark: null, riskFree: null, benchmarks: options() };
  const [benchmark, bill] = await Promise.all([benchmarkSeries(DEFAULT_BENCHMARK, from, settings), series('^IRX', from, settings)]);
  return {
    benchmark,
    benchmarks: options(),
    riskFree: bill?.length ? { symbol: '^IRX', label: '13-week T-bill', yields: bill.map((row) => ({ date: row.date, yieldPct: row.close })) } : null,
  };
}

module.exports = { BENCHMARKS, DEFAULT_BENCHMARK, benchmarkIntraday, benchmarkSeries, performanceBenchmark, _cache: cache };
