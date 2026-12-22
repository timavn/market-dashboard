const CATALOG = require('../constants/futuresCatalog.json');
const UNIVERSE = require('../constants/predictionMarketUniverse.json');
const { alphaCodeBreaks, contractRoll, evaluateSetup, rangeHistory, riskRangeReading, structureReading, tickReading, tradeReading,
  STRUCTURE_SESSIONS } = require('./predictionSetupBoard.cjs');
const { calendarMonthsBefore } = require('../utils/marketPeriodReturns.cjs');
const { selectCftcSeriesRow } = require('../utils/cftcSnapshot.cjs');

// Futures window: one row per contract in futuresCatalog.json. Every price, return and volatility figure comes from one
// delivery month's own history, never a continuous series, so a roll never shows up as a price move. Signals and ranges are
// shown as Hedgeye publishes them (on an index, a yield, spot or a cross), and the setup is turned to the contract's side.
// Nothing here sizes, recommends or places a trade.

const MONTH_CODES = 'FGHJKMNQUVXZ';
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 24 * 60 * 60 * 1000;
// Delivery months looked at from the current one on; a monthly cycle's first one or two have often expired.
const CANDIDATES = { monthly: 5, other: 4 };
// The month shown is the one with the most volume over this many completed sessions.
const ACTIVE_VOLUME_SESSIONS = 3;
// Only months trading at least this share of the busiest month's volume can be the active one.
const ACTIVE_VOLUME_SHARE = 0.2;
// An expired month keeps its last price; only months quoted within a day of the newest are compared.
const QUOTE_MAX_LAG_MS = DAY_MS;
// Months the row can be switched to. One nearer than the active month may have expired, which shows as trading stopping
// hours before the rest; a later one cannot have, so it only has to have traded since before a long weekend.
const NEARER_MONTH_MAX_LAG_MS = DAY_MS / 4;
const LATER_MONTH_MAX_LAG_MS = 4 * DAY_MS;
// A next month that barely trades has a stale price, so it gives no reading.
const NEXT_MONTH_MIN_VOLUME = 100;
const ATR_SESSIONS = 14;
const REALIZED_SESSIONS = 21;
const FIFTEEN_SESSIONS = 15;
// The close a calendar month (or three, or six) back may be up to this many days earlier than the date itself.
const REFERENCE_MAX_GAP_DAYS = 6;

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const quotePrice = (quote) => finite(quote?.mark) ?? finite(quote?.price);
const etDay = (value) => (Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : null);
const contracts = () => CATALOG.groups.flatMap((group) => group.contracts.map((contract) => ({ ...contract, group: group.id })));

/** What Hedgeye publishes for a contract, in the shape the Predictive Markets readers take. */
function publishedMarket(contract) {
  const published = contract.published;
  if (!published) return null;
  const market = published.market ? UNIVERSE.markets.find((item) => item.id === published.market) : null;
  if (published.market && !market) return null;
  return market || { hedgeye: published.hedgeye || {}, price: published.price || null };
}

/** The instrument a contract's range is compared with, and the one its Trade and Trend lines are watched on. */
const rangeSymbol = (market) => market?.hedgeye?.riskRange?.priceSymbol || market?.price?.symbol || null;

/** The nearest delivery months from this one on, as provider symbols. */
function contractCandidates(contract, now = new Date()) {
  const [year, month] = etDay(now).split('-').map(Number);
  const wanted = contract.months.length === 12 ? CANDIDATES.monthly : CANDIDATES.other;
  const found = [];
  for (let ahead = 0; found.length < wanted && ahead < 24; ahead += 1) {
    const index = (month - 1 + ahead) % 12;
    if (!contract.months.includes(MONTH_CODES[index])) continue;
    const short = String(year + Math.floor((month - 1 + ahead) / 12)).slice(2);
    found.push({ symbol: `${contract.root}${MONTH_CODES[index]}${short}${contract.suffix}`, month: `${MONTH_NAMES[index]} ${short}` });
  }
  return found;
}

/** The delivery months with a price, nearest first, each with how long before the newest one it last traded. */
function quotedCandidates(contract, quotes, now) {
  const quoted = contractCandidates(contract, now).map((candidate) => ({ ...candidate, quote: quotes?.[candidate.symbol] }))
    .filter((candidate) => quotePrice(candidate.quote) !== null && Number.isFinite(Date.parse(candidate.quote.timestamp)));
  const newest = Math.max(...quoted.map((candidate) => Date.parse(candidate.quote.timestamp)));
  return quoted.map((candidate) => ({ ...candidate, lagMs: newest - Date.parse(candidate.quote.timestamp) }));
}

/** The delivery months quoted now, nearest first, without any that has expired. */
const liveCandidates = (contract, quotes, now) => quotedCandidates(contract, quotes, now)
  .filter((candidate) => candidate.lagMs < QUOTE_MAX_LAG_MS);

/** The months a row can show, nearest first: the active one and any other still trading. */
function selectableMonths(contract, quotes, active, now) {
  if (!active) return [];
  const quoted = quotedCandidates(contract, quotes, now);
  const at = quoted.findIndex((candidate) => candidate.symbol === active.symbol);
  return quoted.filter((candidate, index) => index === at
    || candidate.lagMs < (index < at ? NEARER_MONTH_MAX_LAG_MS : LATER_MONTH_MAX_LAG_MS));
}

/** The months worth reading history for: the busiest now, and any near enough to it to be the active one. */
function activeContenders(live) {
  const volumes = live.map((candidate) => finite(candidate.quote.volume) || 0);
  const busiest = Math.max(0, ...volumes);
  return busiest > 0 ? live.filter((_, index) => volumes[index] >= busiest * ACTIVE_VOLUME_SHARE) : live.slice(0, 2);
}

const completedBars = (bars) => (bars || [])
  .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(String(bar?.date || '')) && finite(bar.rawClose) > 0)
  .sort((left, right) => left.date.localeCompare(right.date));

/** The month with the most volume over its last completed sessions; the nearer one on a tie. */
function activeContract(live, histories) {
  const contenders = activeContenders(live).map((candidate) => {
    const sessions = completedBars(histories?.[candidate.symbol]).slice(-ACTIVE_VOLUME_SESSIONS);
    return { candidate, volume: sessions.length ? sessions.reduce((sum, bar) => sum + (finite(bar.volume) || 0), 0) : null };
  });
  const measured = contenders.filter((item) => item.volume !== null);
  // Without any history the busiest month now stands in.
  const pool = measured.length ? measured
    : contenders.map((item) => ({ ...item, volume: finite(item.candidate.quote.volume) || 0 }));
  return pool.reduce((best, item) => (!best || item.volume > best.volume ? item : best), null)?.candidate || null;
}

/**
 * Volume for each month a row can show: today so far, its share of today's volume across those months, and the average
 * of its last completed sessions (the figure the active month is chosen on; null for a month too thin to have been read).
 */
function monthVolumes(selectable, histories) {
  const today = selectable.map((candidate) => finite(candidate.quote.volume));
  const total = today.reduce((sum, volume) => sum + (volume || 0), 0);
  return selectable.map(({ symbol, month }, index) => {
    const sessions = completedBars(histories?.[symbol]).slice(-ACTIVE_VOLUME_SESSIONS);
    return { symbol, month, volume: today[index], share: total > 0 && today[index] !== null ? (today[index] / total) * 100 : null,
      average: sessions.length ? sessions.reduce((sum, bar) => sum + (finite(bar.volume) || 0), 0) / sessions.length : null };
  });
}

const change = (price, reference) => (price !== null && reference > 0 ? (price / reference - 1) * 100 : null);

/** Price changes of one delivery month: against its prior close, 15 sessions back, and 1, 3 and 6 calendar months back. */
function priceChanges(quote, bars) {
  const price = quotePrice(quote);
  const day = etDay(quote?.timestamp);
  if (price === null || !day) return { day: null, d15: null, m1: null, m3: null, m6: null };
  const prior = completedBars(bars).filter((bar) => bar.date < day);
  const monthsBack = (months) => {
    const target = new Date(calendarMonthsBefore(Date.parse(`${day}T00:00:00Z`), months));
    const bar = prior.filter((item) => item.date <= target.toISOString().slice(0, 10)).at(-1);
    return bar && target.getTime() - Date.parse(`${bar.date}T00:00:00Z`) <= REFERENCE_MAX_GAP_DAYS * DAY_MS
      ? change(price, bar.rawClose) : null;
  };
  return { day: change(price, finite(quote.previousClose) ?? prior.at(-1)?.rawClose ?? null),
    d15: prior.length >= FIFTEEN_SESSIONS ? change(price, prior.at(-FIFTEEN_SESSIONS).rawClose) : null,
    m1: monthsBack(1), m3: monthsBack(3), m6: monthsBack(6) };
}

/** 14-session ATR in points (simple average of true ranges) and 21-day annualized realized volatility, completed sessions only. */
function volatilityStats(bars) {
  const sessions = completedBars(bars);
  const ranges = [];
  const returns = [];
  for (let index = 1; index < sessions.length; index += 1) {
    const [previous, current] = [sessions[index - 1], sessions[index]];
    const [high, low] = [finite(current.rawHigh), finite(current.rawLow)];
    if (high !== null && low !== null && high >= low) {
      ranges.push(Math.max(high - low, Math.abs(high - previous.rawClose), Math.abs(low - previous.rawClose)));
    }
    returns.push(Math.log(current.rawClose / previous.rawClose) * 100);
  }
  const atrWindow = ranges.slice(-ATR_SESSIONS);
  const window = returns.slice(-REALIZED_SESSIONS);
  const mean = window.reduce((sum, value) => sum + value, 0) / window.length;
  const sd = Math.sqrt(window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (window.length - 1));
  return { atr: atrWindow.length === ATR_SESSIONS ? atrWindow.reduce((sum, value) => sum + value, 0) / ATR_SESSIONS : null,
    realized: window.length === REALIZED_SESSIONS && sd > 0 ? sd * Math.sqrt(252) : null, through: sessions.at(-1)?.date || null };
}

/** Cboe's implied volatility index for a contract, from the dashboard's own volatility readings. */
function impliedReading(key, volatility) {
  const row = key ? volatility?.[key] : null;
  const value = ['available', 'historical', 'reference'].includes(row?.availability) ? finite(row.lastPx) : null;
  return value === null ? null : { symbol: key, value, asOf: row.asOf || null };
}

/**
 * Today's range against its earlier publications, as the Predictive Markets board counts them: higher and lower highs
 * and lows, and how wide each session's range was. A yield's width is in basis points; any other is a percent of the
 * range's midpoint. Read on the published instrument, so a yield's higher high is a lower note price.
 */
function rangeStructure(contract, market, range, { riskRangeHistory, cryptoQuantHistory }) {
  if (!range || !(riskRangeHistory || cryptoQuantHistory)) return null;
  const reading = structureReading(range, rangeHistory(market, { riskRangeHistory, cryptoQuantHistory }));
  if (!reading) return null;
  const unit = contract.group === 'rates' ? 'bp' : '%';
  return { high: reading.high, low: reading.low, unit, sessions: reading.ranges.map(({ date, low, high }) => ({ date, low, high,
    width: unit === 'bp' ? Math.round((high - low) * 100) : ((high - low) / ((high + low) / 2)) * 100 })) };
}

/** Hedgeye's readings for a contract, where price sits in the published range, and the setup for the contract itself. */
function researchReading(contract, active, { shown, live, quotes, riskRanges, cryptoQuant, hedgai, securityIntelligence, publishedStatements,
  alphaCodeWatch, riskRangeHistory, cryptoQuantHistory, marketDate, now }) {
  const market = publishedMarket(contract);
  const empty = { published: null, tick: null, trade: null, trend: null, range: null, structure: null, rangePrice: null, position: null, setup: { side: null, reason: null } };
  if (!market) return empty;
  const inverse = contract.published.inverse === true;
  const range = riskRangeReading(market, { riskRanges, cryptoQuant });
  const read = alphaCodeBreaks(alphaCodeWatch, market.price?.symbol, {
    trade: tradeReading(market, securityIntelligence, marketDate, publishedStatements), trend: range?.trend || null, trendDate: range?.date });
  let label = contract.published.label || null;
  const quote = quotes?.[rangeSymbol(market)];
  let rangePrice = quotePrice(quote) === null ? null
    : { value: quotePrice(quote), symbol: rangeSymbol(market), asOf: quote.observedAt || quote.timestamp || null };
  // Oil and gas ranges are published on one delivery month, which can be an earlier one than the row trades.
  // A micro is measured on its own months, which carry the same prices as the full-size contract's.
  const months = market.roll && { ...market, roll: { ...market.roll, root: contract.root, suffix: contract.suffix } };
  const roll = months && active ? contractRoll(months, range, Object.fromEntries(live.map((item) => [item.symbol, item.quote])),
    quotePrice(active.quote), { now }) : null;
  if (roll) {
    const month = live.find((item) => item.symbol === roll.range.symbol);
    label = `${month.month.slice(0, 3)} contract`;
    rangePrice = { value: roll.range.price, symbol: roll.range.symbol, asOf: month.quote.timestamp };
  }
  // The range stays on its own month whichever one the row shows; a picked month is held to the same gap.
  const picked = roll && shown.symbol !== active.symbol;
  const mismatch = picked ? shown.symbol !== roll.range.symbol
    && Math.abs(change(quotePrice(shown.quote), roll.range.price)) >= (market.roll.minGapPct ?? 2) : roll?.mismatch;
  // A price far from its own published range belongs to another instrument, never a reading to place in it.
  const comparable = rangePrice && range && rangePrice.value >= (range.low + range.high) / 4 && rangePrice.value <= range.low + range.high;
  const position = comparable ? (rangePrice.value - range.low) / (range.high - range.low) : null;
  const setup = !range ? { side: null, reason: null }
    : mismatch ? { side: null, reason: `Risk Range is on the ${roll.range.month} contract; ${picked ? `${shown.month} is shown` : `${roll.trading.month} is trading`}` }
      : evaluateSetup({ trend: read.trend, trade: read.trade, position });
  const flipped = { LONG: 'SHORT', SHORT: 'LONG' };
  return { published: label ? { label, inverse } : null, tick: tickReading(market, hedgai), trade: read.trade,
    trend: read.trend ? { direction: read.trend, date: range?.date || null, source: range?.product === 'crypto-quant' ? 'Crypto Quant' : 'Risk Ranges' } : null,
    ...(read.alphaBreaks ? { alphaBreaks: read.alphaBreaks } : {}),
    range: range ? { low: range.low, high: range.high, date: range.date, ticker: range.ticker, product: range.product } : null,
    structure: rangeStructure(contract, market, range, { riskRangeHistory, cryptoQuantHistory }),
    rangePrice: comparable ? rangePrice : null, position,
    setup: { side: inverse && setup.side ? flipped[setup.side] : setup.side, reason: setup.reason } };
}

/** Large speculators' net futures and options position from the CFTC's weekly report. */
function positioningReading(contract, cftc) {
  const row = contract.cftc ? selectCftcSeriesRow(cftc, contract.cftc) : null;
  return row ? { net: finite(row.latest), weekChange: finite(row.wwChg), zScore1Y: finite(row.zScore1Y), reportDate: row.asOf,
    cohort: contract.cftc.seriesType === 'disaggregated-managed-money-combined' ? 'Managed money' : 'Non-commercial' } : null;
}

/**
 * The whole sheet from loaded inputs. `quotes` holds every contract month and range instrument; `histories` daily bars by month.
 * `months` names the months picked in place of the active one; a pick that no longer trades falls back to the active month.
 */
function buildFuturesBoard({ quotes, histories, volatility, cftc, months = new Set(), now = new Date(), ...research }) {
  const asOf = new Date(now);
  const rows = contracts().map((contract) => {
    const live = liveCandidates(contract, quotes, asOf);
    const active = activeContract(live, histories);
    const selectable = selectableMonths(contract, quotes, active, asOf);
    const shown = selectable.find((candidate) => months.has(candidate.symbol)) || active;
    const bars = histories?.[shown?.symbol];
    const price = quotePrice(shown?.quote);
    // The next month is compared only with a price from the same day.
    const at = live.findIndex((candidate) => candidate.symbol === shown?.symbol);
    const next = at < 0 ? null : live[at + 1];
    const { atr, realized, through } = volatilityStats(bars);
    const perPoint = contract.pointValue;
    return {
      id: contract.root, group: contract.group, name: contract.name, format: contract.format,
      contract: shown ? { symbol: shown.symbol, month: shown.month } : null,
      activeContract: active?.symbol || null,
      months: monthVolumes(selectable, histories),
      price: price === null ? null : { value: price, asOf: shown.quote.timestamp },
      changes: priceChanges(shown?.quote, bars),
      ...researchReading(contract, active, { ...research, shown, live, quotes, now: asOf }),
      volatility: { atr, atrPct: atr !== null && price !== null ? (atr / price) * 100 : null, realized, through,
        implied: impliedReading(contract.impliedVolatility, volatility) },
      perContract: { point: perPoint, notional: price === null ? null : price * perPoint, atr: atr === null ? null : atr * perPoint },
      volume: finite(shown?.quote.volume),
      next: next && finite(next.quote.volume) >= NEXT_MONTH_MIN_VOLUME
        ? { symbol: next.symbol, month: next.month, pct: change(quotePrice(next.quote), price) } : null,
      positioning: positioningReading(contract, cftc),
    };
  });
  return { version: 1, asOf: asOf.toISOString(), marketDate: research.marketDate || null,
    groups: CATALOG.groups.map(({ id, label, tab }) => ({ id, label, tab })),
    positioningDate: rows.map((row) => row.positioning?.reportDate).find(Boolean) || null, rows };
}

/** Instruments the published ranges are compared with, read through the dashboard's own quotes. */
const rangeSymbols = () => [...new Set(contracts().map((contract) => {
  const market = publishedMarket(contract);
  return market?.hedgeye?.riskRange ? rangeSymbol(market) : null;
}).filter(Boolean))];
const tradeTickers = () => [...new Set(contracts().flatMap((contract) => {
  const trade = publishedMarket(contract)?.hedgeye?.trade;
  return [trade?.ticker, trade?.proxy];
}).filter(Boolean))];

/** A value re-read once it is older than ttlMs. A failed read is never kept. */
function remembered(load, ttlMs) {
  let saved = null;
  return async (args) => {
    if (saved && args.now.getTime() - saved.at < ttlMs) return saved.value;
    const value = await load(args);
    saved = { at: args.now.getTime(), value };
    return value;
  };
}

function createFuturesBoardLoader({ loadContractQuotes, loadHistory, loadQuotes, loadRiskRanges, loadCryptoQuant, loadHedgai,
  loadSecurityIntelligence, loadPublishedStatements, loadAlphaCodeWatch, loadVolatility, loadCftc, loadRiskRangeHistory,
  loadCryptoQuantHistory, marketDateFor,
  historyTtlMs = 60 * 60_000, researchTtlMs = 5 * 60_000, historyConcurrency = 8 }) {
  const settle = (load) => Promise.resolve().then(load).then((value) => ({ value }), (error) => ({ error }));
  // The last reading of every month keeps its own time, so a failed request shows its age instead of a blank.
  const lastQuotes = new Map();
  const historyCache = new Map();
  const readQuotes = async (now) => {
    const symbols = contracts().flatMap((contract) => contractCandidates(contract, now).map((candidate) => candidate.symbol));
    let error = null;
    try {
      const { quotes, failed } = await loadContractQuotes(symbols);
      for (const [symbol, quote] of Object.entries(quotes)) lastQuotes.set(symbol, quote);
      if (failed.length) error = new Error(`${failed.length} contract quotes not refreshed`);
    } catch (caught) { error = caught; }
    for (const symbol of [...lastQuotes.keys()]) if (!symbols.includes(symbol)) lastQuotes.delete(symbol);
    return { value: Object.fromEntries(lastQuotes), error };
  };
  const readHistories = async (quotes, months, now) => {
    const wanted = new Map(contracts().flatMap((contract) => [...activeContenders(liveCandidates(contract, quotes, now)),
      ...quotedCandidates(contract, quotes, now).filter((candidate) => months.has(candidate.symbol))]
      .map((candidate) => [candidate.symbol, contract])));
    const due = [...wanted.keys()].filter((symbol) => !(now.getTime() - historyCache.get(symbol)?.at < historyTtlMs));
    let failed = 0;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(historyConcurrency, due.length) }, async () => {
      while (next < due.length) {
        const symbol = due[next];
        next += 1;
        try {
          historyCache.set(symbol, { at: now.getTime(), bars: (await loadHistory(symbol, wanted.get(symbol))).bars });
        } catch {
          failed += 1;
          // Bars read within the day still hold; older ones would be missing sessions.
          if (now.getTime() - (historyCache.get(symbol)?.at ?? 0) > DAY_MS / 2) historyCache.delete(symbol);
        }
      }
    }));
    // A month picked and then left keeps its bars for the hour, so going back to it reads nothing again.
    for (const [symbol, item] of [...historyCache]) if (!wanted.has(symbol) && !(now.getTime() - item.at < historyTtlMs)) historyCache.delete(symbol);
    return { value: Object.fromEntries([...historyCache].map(([symbol, item]) => [symbol, item.bars])),
      error: failed ? new Error(`${failed} contract histories unavailable`) : null };
  };
  // Risk Ranges and prices are read every time; the slower research at the dashboard's own five-minute pace.
  const slow = Object.fromEntries(Object.entries({ cryptoQuant: loadCryptoQuant, hedgai: loadHedgai, cftc: loadCftc,
    ...(loadCryptoQuantHistory ? { cryptoQuantHistory: () => loadCryptoQuantHistory({ sessions: STRUCTURE_SESSIONS + 1 }) } : {}),
    securityIntelligence: ({ now }) => loadSecurityIntelligence({ symbols: tradeTickers(), now }),
    publishedStatements: ({ now }) => loadPublishedStatements({ date: marketDateFor(now) }) })
    .map(([key, load]) => [key, remembered(load, researchTtlMs)]));
  return async function loadFuturesBoard({ months = new Set(), now = new Date() } = {}) {
    const contractQuotes = readQuotes(now);
    const ranges = settle(() => loadRiskRanges({ now }));
    const loaded = Object.fromEntries(await Promise.all(Object.entries({
      contractQuotes: contractQuotes,
      histories: contractQuotes.then(({ value }) => readHistories(value, months, now)),
      rangeQuotes: settle(() => loadQuotes(rangeSymbols())),
      riskRanges: ranges,
      // Earlier publications than the one on the sheet, for the highs, lows and widths; a past one never changes.
      ...(loadRiskRangeHistory ? { riskRangeHistory: ranges.then(({ value }) => settle(() => loadRiskRangeHistory({
        before: value?.manifest?.publicationDate || null, sessions: STRUCTURE_SESSIONS, now }))) } : {}),
      volatility: settle(() => loadVolatility()),
      alphaCodeWatch: settle(() => loadAlphaCodeWatch()),
      ...Object.fromEntries(Object.entries(slow).map(([key, load]) => [key, settle(() => load({ now }))])),
    }).map(async ([key, pending]) => [key, await pending])));
    const value = (key) => loaded[key].value;
    const board = buildFuturesBoard({ quotes: { ...value('rangeQuotes'), ...value('contractQuotes') }, histories: value('histories'),
      volatility: value('volatility'), cftc: value('cftc'), riskRanges: value('riskRanges'), cryptoQuant: value('cryptoQuant'),
      hedgai: value('hedgai'), securityIntelligence: value('securityIntelligence'), publishedStatements: value('publishedStatements'),
      alphaCodeWatch: value('alphaCodeWatch'), marketDate: marketDateFor(now), months, now,
      // With a history loader, a failed read still gives a sheet, with the structure columns as dashes.
      ...(loadRiskRangeHistory ? { riskRangeHistory: value('riskRangeHistory') || [], cryptoQuantHistory: loaded.cryptoQuantHistory?.value || [] } : {}) });
    board.sourceStatus = Object.fromEntries(Object.entries(loaded).map(([key, result]) => [key, result.error ? 'failed' : 'ready']));
    return board;
  };
}

/** GET /api/futures/board?months=ESM27.CME,CLJ27.NYM. A second window asking for the same months while they load shares the read. */
function createFuturesBoardHandler(load) {
  const loading = new Map();
  return async (req, res) => {
    const months = String(req.query?.months || '').split(',').filter(Boolean).sort();
    const key = months.join(',');
    try {
      if (!loading.has(key)) loading.set(key, load({ months: new Set(months), now: new Date() }).finally(() => loading.delete(key)));
      res.json(await loading.get(key));
    } catch (error) {
      console.error('[futures-board]', error.message);
      res.status(503).json({ error: 'Futures board unavailable' });
    }
  };
}

module.exports = { activeContract, buildFuturesBoard, contractCandidates, createFuturesBoardHandler, createFuturesBoardLoader,
  liveCandidates, priceChanges, rangeSymbols, tradeTickers, volatilityStats };
