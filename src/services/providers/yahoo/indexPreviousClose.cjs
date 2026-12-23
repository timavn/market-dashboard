'use strict';

// Yahoo's one-day chart gives an index a "previous close" from one session too early (every US, European, Asian and
// volatility index on 2026-12-22: the S&P 500 read +0.23% on a day it lost 0.42%). Stocks, funds, futures,
// currencies and coins are right. An index's previous close is therefore read from its daily bars, and where Yahoo
// has not filled the bar in yet, from CNBC. With neither there is no day change, never a wrong one.
const { fetchCnbcQuotes } = require('../cnbcQuotes.cjs');

const RETRY_MS = 60_000;
const CNBC_TTL_MS = 30_000;
const CNBC_INDEX_SYMBOLS = {
  '^GSPC': '.SPX', '^MID': '.MID', '^RUT': '.RUT', '^NDX': '.NDX', '^DJI': '.DJI', '^IXIC': '.IXIC',
  '^STOXX': '.STOXX', '^STOXX50E': '.STOXX50E', '^FTSE': '.FTSE', '^GDAXI': '.GDAXI', '^FCHI': '.FCHI',
  'FTSEMIB.MI': '.FTMIB', '^IBEX': '.IBEX', '^SSMI': '.SSMI', '^N225': '.N225', '^HSI': '.HSI', '^NSEI': '.NSEI',
  '000001.SS': '.SSEC', '^KS11': '.KS11', '^TWII': '.TWII', '^AXJO': '.AXJO', '^KLSE': '.KLSE',
  '^VIX': '.VIX', '^VXN': '.VXN', '^MOVE': '.MOVE', '^GVZ': '.GVZ', '^OVX': '.OVX',
};
// The dollar index trades around the clock like a future, and its published previous close is right.
const PUBLISHED_CLOSE_IS_RIGHT = new Set(['DX-Y.NYB']);

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const same = (left, right) => Math.abs(left - right) <= Math.abs(right) * 1e-5;

function localDate(seconds, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'America/New_York' }).format(new Date(seconds * 1000));
  } catch {
    return null;
  }
}

/** The close before `sessionDate` from ten days of daily bars, or null when Yahoo has not filled it in. */
function previousCloseFromBars(result, sessionDate, publishedPreviousClose) {
  const closes = result?.indicators?.quote?.[0]?.close || [];
  const earlier = (result?.timestamp || [])
    .map((at, index) => ({ date: localDate(at, result?.meta?.exchangeTimezoneName), close: finite(closes[index]) }))
    .filter((bar) => bar.date && bar.date < sessionDate);
  const latest = earlier.at(-1);
  if (!latest) return null;
  if (latest.close > 0) return latest.close;
  // The session before has no close in the bars. The published figure is that close only if it is not one of the
  // older closes the one-day chart is known to repeat.
  const published = finite(publishedPreviousClose);
  return published > 0 && !earlier.some((bar) => bar.close !== null && same(published, bar.close)) ? published : null;
}

function createIndexQuoteCorrection({ httpClient, now = Date.now, readCnbc = fetchCnbcQuotes } = {}) {
  const resolved = new Map();
  let cnbc = { at: -Infinity, promise: null };

  const cnbcQuote = async (ticker) => {
    const symbol = CNBC_INDEX_SYMBOLS[ticker];
    if (!symbol) return null;
    // One request answers for every index on the page.
    if (!cnbc.promise || now() - cnbc.at >= CNBC_TTL_MS) {
      cnbc = { at: now(), promise: readCnbc(Object.values(CNBC_INDEX_SYMBOLS), { httpClient }).catch(() => ({})) };
    }
    return (await cnbc.promise)[symbol] || null;
  };

  const readBars = async (ticker) => {
    try {
      const response = await httpClient.get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`, {
        params: { range: '10d', interval: '1d', includePrePost: 'false' },
        headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 8000,
      });
      const result = response?.data?.chart?.result?.[0];
      return String(result?.meta?.symbol || '').toUpperCase() === ticker.toUpperCase() ? result : null;
    } catch {
      return null;
    }
  };

  /**
   * An index's reading from Yahoo's chart metadata: { price, previousClose, timestamp, source }. CNBC's reading
   * stands in while Yahoo is still serving an earlier session. Null for anything that is not an index.
   */
  return async function correctIndexQuote(ticker, meta) {
    if (meta?.instrumentType !== 'INDEX' || PUBLISHED_CLOSE_IS_RIGHT.has(ticker)
      || finite(meta.regularMarketPrice) === null || finite(meta.regularMarketTime) === null) return null;
    const sessionDate = localDate(meta.regularMarketTime, meta.exchangeTimezoneName);
    const other = await cnbcQuote(ticker);
    if (other?.timestamp && other.previousClose && other.sessionDate > sessionDate) {
      return { price: other.price, previousClose: other.previousClose, timestamp: other.timestamp, source: 'cnbc' };
    }
    const key = `${ticker}|${sessionDate}`;
    let known = resolved.get(key);
    if (!known || (known.close === null && now() - known.at >= RETRY_MS)) {
      const close = previousCloseFromBars(await readBars(ticker), sessionDate, meta.chartPreviousClose)
        ?? (other?.sessionDate === sessionDate ? other.previousClose : null);
      known = { close, at: now() };
      resolved.delete(key);
      resolved.set(key, known);
      if (resolved.size > 200) resolved.delete(resolved.keys().next().value);
    }
    return { price: meta.regularMarketPrice, previousClose: known.close,
      timestamp: new Date(meta.regularMarketTime * 1000).toISOString(), source: 'yahoo' };
  };
}

module.exports = { CNBC_INDEX_SYMBOLS, createIndexQuoteCorrection, previousCloseFromBars };
