'use strict';

// Prices from outside the regular US session (user-specified 2026-12-22). They travel beside a security's official
// price as `extended` and never replace it: alerts, Risk Range positions, sizing and day changes keep the official one.
//
// A stock or fund carries its own last trade, from CNBC. A stock index is not calculated after the close, so it is
// implied: the official close moved by its own futures contract's change since that close.
const { fetchCnbcQuotes } = require('./providers/cnbcQuotes.cjs');
const { activeExtendedQuote, lastClosedSession, newYorkClock, usEquityExtendedSession } = require('../utils/usEquityExtendedSession.cjs');
const { usEquityCloseMinutes } = require('../utils/usEquityMarketCalendar.cjs');

const TTL_MS = 30_000;
const BASE_RETRY_MS = 60_000;
const ATTACH_WAIT_MS = 2_500;
const CLOSE_PRINT_TOLERANCE_MINUTES = 20;
// The Nasdaq Composite has no future of its own, so it waits for the open.
const INDEX_FUTURES = {
  SPX: { root: 'ES', exchange: 'CME', name: 'S&P 500 futures' },
  NDX: { root: 'NQ', exchange: 'CME', name: 'Nasdaq-100 futures' },
  DJI: { root: 'YM', exchange: 'CBT', name: 'Dow futures' },
  RUT: { root: 'RTY', exchange: 'CME', name: 'Russell 2000 futures' },
  MID: { root: 'EMD', exchange: 'CME', name: 'S&P MidCap 400 futures' },
};
const MONTH_CODES = { 3: 'H', 6: 'M', 9: 'U', 12: 'Z' };
const TICKER = /^[A-Z]{1,5}(?:[./ -][A-Z])?$/;

const tokenOf = (value) => String(value || '').trim().toUpperCase();
const cnbcTicker = (symbol) => tokenOf(symbol).replace(/[/ -]/, '.');
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The quarterly contract in use on a date: the next one from the Monday of expiry week. */
function futuresContract({ root, exchange }, dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  let quarter = Math.ceil(month / 3) * 3;
  let contractYear = year;
  if (month === quarter) {
    const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const thirdFriday = 1 + ((5 - firstWeekday + 7) % 7) + 14;
    if (day >= thirdFriday - 4) quarter += 3;
  }
  if (quarter > 12) { quarter = 3; contractYear += 1; }
  return `${root}${MONTH_CODES[quarter]}${String(contractYear).slice(2)}.${exchange}`;
}

/** The contract's price as the cash session closed: its last five-minute bar that began before the close. */
function futuresPriceAtClose(result, sessionDate) {
  const close = usEquityCloseMinutes(sessionDate);
  const closes = result?.indicators?.quote?.[0]?.close || [];
  let price = null;
  (result?.timestamp || []).forEach((at, index) => {
    const bar = newYorkClock(at * 1000);
    if (bar?.date === sessionDate && bar.minutes < close && bar.minutes >= close - 30 && finite(closes[index]) > 0) price = closes[index];
  });
  return price;
}

function createExtendedHoursQuotes({ httpClient = require('axios'), now = Date.now, readCnbc = fetchCnbcQuotes, log = console } = {}) {
  const tickers = new Map();
  const bases = new Map();
  const futures = new Map();
  // Each ticker's last trade seen: at midnight CNBC drops the time from trades made before it, though the session runs on.
  const lastTrades = new Map();
  let warned = false;

  const chart = async (contract, params) => {
    const response = await httpClient.get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(contract)}`, {
      params: { includePrePost: 'false', ...params }, headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 8000,
    });
    const result = response?.data?.chart?.result?.[0];
    return result?.meta?.symbol === contract ? result : null;
  };

  // The price at a finished close never changes, so it is read once; a miss is retried a minute later.
  const baseFor = (contract, sessionDate) => {
    const key = `${contract}|${sessionDate}`;
    const known = bases.get(key);
    if (known && (known.ok !== false || now() - known.at < BASE_RETRY_MS)) return known.promise;
    const entry = { at: now(), ok: null };
    entry.promise = chart(contract, { range: '5d', interval: '5m' })
      .then((result) => futuresPriceAtClose(result, sessionDate)).catch(() => null)
      .then((price) => { entry.ok = price !== null; return price; });
    bases.set(key, entry);
    if (bases.size > 50) bases.delete(bases.keys().next().value);
    return entry.promise;
  };

  const latestFor = (contract) => {
    const known = futures.get(contract);
    if (known && now() - known.at < TTL_MS) return known.promise;
    const promise = chart(contract, { range: '1d', interval: '1d' }).then((result) => {
      const price = finite(result?.meta?.regularMarketPrice);
      const at = finite(result?.meta?.regularMarketTime);
      return price > 0 && at ? { price, timestamp: new Date(at * 1000).toISOString() } : null;
    }).catch(() => null);
    futures.set(contract, { at: now(), promise });
    if (futures.size > 20) futures.delete(futures.keys().next().value);
    return promise;
  };

  const withMove = (quote) => ({ ...quote, change: quote.price - quote.officialClose,
    changePercent: (quote.price / quote.officialClose - 1) * 100, displayOnly: true, executable: false });

  /** Each stock's or fund's own trade in the session now running, by symbol; nothing for one that has not traded. */
  async function forTickers(symbols) {
    const current = usEquityExtendedSession(now());
    if (!current) return {};
    const wanted = [...new Set(symbols.map(tokenOf).filter((symbol) => TICKER.test(symbol)))];
    const due = wanted.filter((symbol) => !(now() - (tickers.get(symbol)?.at ?? -Infinity) < TTL_MS));
    if (due.length) {
      const promise = readCnbc([...new Set(due.map(cnbcTicker))], { httpClient }).then((quotes) => { warned = false; return quotes; })
        .catch((error) => {
          if (!warned) log.warn?.(`[extended-hours] CNBC unavailable: ${error.message}`);
          warned = true;
          return {};
        });
      due.forEach((symbol) => tickers.set(symbol, { at: now(), promise }));
      while (tickers.size > 1000) tickers.delete(tickers.keys().next().value);
      while (lastTrades.size > 1000) lastTrades.delete(lastTrades.keys().next().value);
    }
    const found = {};
    await Promise.all(wanted.map(async (symbol) => {
      const quote = (await tickers.get(symbol)?.promise)?.[cnbcTicker(symbol)];
      const fresh = quote?.extended && withMove({ session: current.session, price: quote.extended.price,
        timestamp: quote.extended.timestamp, officialClose: quote.price, source: 'cnbc', implied: false });
      if (activeExtendedQuote(fresh, now())) lastTrades.set(symbol, fresh);
      // A trade from a finished session is never shown again: activeExtendedQuote checks when it was made.
      const extended = activeExtendedQuote(lastTrades.get(symbol), now());
      if (extended) found[symbol] = extended;
    }));
    return found;
  }

  /** The level an index's futures imply, from the row holding its official close; null without that close. */
  async function forIndex(row) {
    const future = INDEX_FUTURES[tokenOf(row?.symbol)];
    const current = usEquityExtendedSession(now());
    const officialClose = Number(row?.price);
    const observed = newYorkClock(Date.parse(String(row?.quoteAsOf || row?.timestamp || '')));
    const sessionDate = lastClosedSession(now());
    if (!future || !current || !(officialClose > 0) || observed?.date !== sessionDate
      || observed.minutes < usEquityCloseMinutes(sessionDate) - CLOSE_PRINT_TOLERANCE_MINUTES) return null;
    const contract = futuresContract(future, newYorkClock(now()).date);
    const [base, latest] = await Promise.all([baseFor(contract, sessionDate), latestFor(contract)]);
    if (!(base > 0) || !latest) return null;
    return activeExtendedQuote(withMove({ session: current.session, price: officialClose * (latest.price / base),
      timestamp: latest.timestamp, officialClose, source: 'yahoo', implied: true, basis: `${future.name} (${contract.split('.')[0]})` }), now());
  }

  /**
   * Rows with `extended` added where there is one. The rows themselves are never changed, and a slow provider never
   * holds them up: its answer is kept for the next refresh.
   */
  async function attach(rows) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ATTACH_WAIT_MS, rows); });
    try {
      return await Promise.race([withExtended(rows).catch(() => rows), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function withExtended(rows) {
    if (!usEquityExtendedSession(now()) || !Array.isArray(rows)) return rows;
    const isFund = (row) => tokenOf(row.secType) === 'ETF' || tokenOf(row.secType) === 'STK';
    const [byTicker, indices] = await Promise.all([
      forTickers(rows.filter((row) => isFund(row) && !INDEX_FUTURES[tokenOf(row.symbol)]).map((row) => row.symbol)),
      Promise.all(rows.map((row) => forIndex(row).catch(() => null))),
    ]);
    return rows.map((row, index) => {
      const extended = indices[index] || (isFund(row) ? byTicker[tokenOf(row.symbol)] : null);
      return extended ? { ...row, extended } : row;
    });
  }

  return { attach, forIndex, forTickers };
}

/** GET /api/extended-quotes?symbols=A,B: the display-only prices of stocks and funds in the session now running. */
function createExtendedQuotesHandler(service, { now = Date.now } = {}) {
  return async (req, res) => {
    const text = typeof req.query?.symbols === 'string' ? req.query.symbols : '';
    const symbols = [...new Set(text.split(',').map(tokenOf).filter(Boolean))];
    if (!symbols.length || symbols.length > 200) return res.status(400).json({ error: 'Between 1 and 200 symbols are supported' });
    try {
      return res.json({ session: usEquityExtendedSession(now())?.session || null, quotes: await service.forTickers(symbols) });
    } catch {
      return res.status(503).json({ error: 'Extended-hours prices unavailable' });
    }
  };
}

module.exports = { INDEX_FUTURES, createExtendedHoursQuotes, createExtendedQuotesHandler, futuresContract, futuresPriceAtClose };
