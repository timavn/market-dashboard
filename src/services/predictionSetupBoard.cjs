const fs = require('fs');
const path = require('path');
const UNIVERSE = require('../constants/predictionMarketUniverse.json');
const { canonicalTradeResearch } = require('../utils/canonicalTradeResearch.cjs');
const { selectLatestPublishedTrade } = require('../utils/publishedResearchSignals.cjs');
const { PRODUCTS: MORNING_PRODUCTS, PROXY_TICKERS, buildMorningResearch } = require('./predictionMorningResearch.cjs');
const { emailPublishedAt } = require('../utils/researchPublicationTime.cjs');
const { brokenAlphaCodeLine } = require('./analyst/alphaCodeWatch.cjs');
const { allocateLines, fitLadder, kalshiAccountValue, kalshiLine, scoreConviction, sizedMarket } = require('./predictionSizing.cjs');
const { realizedVolReading } = require('./predictionExpectedMove.cjs');
const { barsFor, volatilityWindows } = require('./predictionVolatilityWindows.cjs');
const { applyLineMonitor, bookCandidates, eventOf, heldDirection, heldPositions, ladderLines, marketIdForTicker, offPrice } = require('./predictionLineMonitor.cjs');
const { bankroll, settleDay, ticketRoom, trackRollHigh } = require('./predictionBankroll.cjs');

// One row per tracked Kalshi market: Hedgeye Tick/Trade/Trend, the verified
// underlying price, its Risk Range position, and the rule-based setup. A setup
// is sized here; the loader then splits it across the event's Kalshi lines.

const TICK_DIRECTION = { Buy: 'BULLISH', Short: 'BEARISH', Wait: 'NEUTRAL' };
const OPPOSITE = { BULLISH: 'BEARISH', BEARISH: 'BULLISH', NEUTRAL: 'NEUTRAL' };
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const direction = (value) => {
  const text = String(value || '').toUpperCase();
  return ['BULLISH', 'BEARISH', 'NEUTRAL'].includes(text) ? text : null;
};

function riskRangeReading(market, { riskRanges, cryptoQuant }) {
  const spec = market.hedgeye.riskRange;
  if (!spec) return null;
  if (spec.product === 'crypto-quant') {
    const slot = cryptoQuant?.data?.cryptos?.[spec.ticker];
    const low = finite(slot?.buyTrade);
    const high = finite(slot?.sellTrade);
    if (low === null || high === null || low >= high) return null;
    return { low, high, trend: direction(slot.trend), ticker: spec.ticker, product: 'crypto-quant',
      date: cryptoQuant.date || null, fit: spec.fit };
  }
  const row = riskRanges?.ranges?.[spec.ticker];
  const low = finite(row?.lrr);
  const high = finite(row?.hrr);
  if (!row || low === null || high === null || low >= high) return null;
  return { low, high, trend: direction(row.trend), ticker: spec.ticker, product: 'risk-ranges',
    date: row.date || riskRanges?.manifest?.publicationDate || null, fit: spec.fit };
}

function tickReading(market, hedgai) {
  const spec = market.hedgeye.tick;
  if (!spec) return null;
  const row = hedgai?.book?.rows?.find((item) => String(item.ticker).toUpperCase() === spec.ticker);
  if (!row || !TICK_DIRECTION[row.position]) return null;
  const raw = TICK_DIRECTION[row.position];
  return {
    position: row.position, ticker: spec.ticker, inverse: spec.inverse === true, fit: spec.fit,
    // Price-ETF signals (SHY, UST) move opposite to the yield the market settles on.
    direction: spec.inverse === true ? OPPOSITE[raw] : raw,
    date: row.publicationDate || null, status: row.status || null,
  };
}

// A snapshot known only by its date carries UTC midnight, which is not a send time.
const sendTime = (value) => (value && !/T00:00:00(?:\.000)?(?:Z|\+00:00)$/.test(String(value)) ? value : null);

function tradeReading(market, securityIntelligence, marketDate, publishedStatements) {
  const spec = market.hedgeye.trade;
  // Spot metals settle on their published spot reference, which no security shares.
  if (spec?.reference) {
    const reading = publishedStatements && selectLatestPublishedTrade(publishedStatements.references,
      { ticker: spec.reference, asOf: marketDate, reference: true });
    if (reading?.status !== 'available') return null;
    return { direction: reading.value, ticker: reading.sourceTicker, date: reading.date,
      publishedAt: sendTime(reading.publishedAt),
      source: reading.sourceLabel || reading.sourceProduct, sourceUrl: reading.sourceUrl,
      instrument: reading.sourceInstrument || null, reference: true };
  }
  if (!spec?.ticker || !securityIntelligence) return null;
  const read = (ticker) => {
    const trade = canonicalTradeResearch(securityIntelligence, ticker, { date: marketDate });
    if (trade.status !== 'available') return null;
    return { direction: trade.direction, ticker: trade.ticker, date: trade.sourceDate,
      publishedAt: trade.sourcePublishedAt || null,
      source: trade.sourceLabel || trade.source, sourceUrl: trade.sourceUrl };
  };
  const own = read(spec.ticker);
  // Hedgeye states the Nasdaq's Trade on QQQ, not the index: the ETF's signal stands in,
  // labelled as QQQ, unless the index has its own at least as recent (user-specified 2026-11-23).
  const proxy = spec.proxy ? read(spec.proxy) : null;
  if (proxy && (!own || String(proxy.date || '') > String(own.date || ''))) return { ...proxy, proxy: true };
  return own;
}

/** The unrounded mark when the quote carries one; `price` is the same reading rounded for display. */
const quotePrice = (quote) => finite(quote?.mark) ?? finite(quote?.price);

function priceReading(symbol, label, fit, quotes) {
  const quote = quotes?.[symbol];
  const value = quotePrice(quote);
  if (value === null) return null;
  return { value, symbol, label, fit, asOf: quote.timestamp || quote.asOf || null, source: quote.source || null };
}

/** Section volatility gauge from the dashboard's verified volatility snapshot or quotes. */
function volatilityReading(market, { volatility, quotes, riskRanges }, spec = market.volatility) {
  if (!spec) return null;
  let value = null;
  let changePct = null;
  let d15 = null;
  let m1 = null;
  let w1 = null;
  let yearPercentile = null;
  let asOf = null;
  // A configured gauge without a usable reading still holds its row, shown as unavailable.
  const unavailable = { symbol: spec.symbol, label: spec.label, value: null, regimeKey: spec.regimeKey || null, unavailable: true };
  if (spec.source === 'volatility-snapshot') {
    const row = volatility?.[spec.key];
    // Verified session closes ("historical") and last-verified display readings ("reference",
    // e.g. MOVE while its refresh is delayed) stay visible with their own date.
    if (!['available', 'historical', 'reference'].includes(row?.availability)) return unavailable;
    value = finite(row.lastPx);
    changePct = finite(row.dayChangePct);
    d15 = finite(row.fifteenDayChangePct);
    m1 = finite(row.monthChangePct);
    w1 = finite(row.weekChangePct);
    yearPercentile = finite(row.yearPercentile);
    asOf = row.asOf || null;
  } else {
    const quote = quotes?.[spec.key];
    value = quotePrice(quote);
    changePct = finite(quote?.changePercent);
    asOf = quote?.observedAt || quote?.timestamp || null;
  }
  if (value === null) return unavailable;
  const range = spec.riskRangeTicker ? riskRanges?.ranges?.[spec.riskRangeTicker] : null;
  return { symbol: spec.symbol, label: spec.label, value, changePct, d15, m1, ...(w1 === null ? {} : { w1 }), ...(yearPercentile === null ? {} : { yearPercentile }), asOf, regimeKey: spec.regimeKey || null,
    ...(range && finite(range.lrr) !== null && finite(range.hrr) !== null
      ? { low: finite(range.lrr), high: finite(range.hrr), trend: direction(range.trend), rangeDate: range.date || null } : {}) };
}

/** US Dollar Index level with its Hedgeye Trend, Risk Range and published Trade. */
function usdReading({ quotes, riskRanges, securityIntelligence, usdPeriods, hedgai, marketDate }) {
  const spec = UNIVERSE.usd;
  const quote = quotes?.[spec.symbol];
  const value = quotePrice(quote);
  const range = riskRanges?.ranges?.[spec.riskRangeTicker];
  const trade = securityIntelligence ? canonicalTradeResearch(securityIntelligence, spec.tradeTicker, { date: marketDate }) : null;
  if (value === null && !range) return null;
  return { label: spec.label, value, changePct: finite(quote?.changePercent),
    d15: finite(usdPeriods?.fifteenDayChangePct), m1: finite(usdPeriods?.monthChangePct),
    asOf: quote?.observedAt || quote?.timestamp || null,
    trend: direction(range?.trend), low: finite(range?.lrr), high: finite(range?.hrr), rangeDate: range?.date || null,
    trade: trade?.status === 'available' ? { direction: trade.direction, date: trade.sourceDate, publishedAt: trade.sourcePublishedAt || null, source: trade.sourceLabel || null } : null,
    tick: tickReading({ hedgeye: { tick: { ticker: spec.tickTicker, fit: 'proxy' } } }, hedgai) };
}

/** The same day one calendar month earlier, held to that month's last day (Mar 31 → Feb 28). */
function monthBefore(day) {
  const [year, month, date] = String(day || '').split('-').map(Number);
  if (!year || !month || !date) return null;
  const lastDay = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 2, Math.min(date, lastDay))).toISOString().slice(0, 10);
}
/** A signal published over a month before the market date is dropped, so it reads N/A everywhere (user-specified 2026-12-18). */
const unexpired = (marketDate) => {
  const oldest = monthBefore(marketDate);
  return (reading) => (oldest && reading?.date && String(reading.date).slice(0, 10) < oldest ? null : reading);
};

// A published Trade or Trend whose Alpha Code line the price has crossed since reads
// Neutral until the price is back on its side. The call it replaced is kept beside it.
const easternDate = value => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
function alphaCodeBreaks(watch, symbol, { trade, trend, trendDate }) {
  if (!watch || !symbol) return { trade, trend };
  const alphaBreaks = {};
  const breakOf = (line, published) => ({ level: line.level, side: line.side, since: line.since, price: line.price, priceAt: line.priceAt,
    product: line.product || null, productLabel: line.productLabel || null, published });
  const tradeLine = trade && brokenAlphaCodeLine(watch, symbol, 'trade', { value: trade.direction, date: trade.date });
  if (tradeLine) {
    alphaBreaks.trade = breakOf(tradeLine, { value: trade.direction, date: trade.date || null, ...(trade.publishedAt ? { publishedAt: trade.publishedAt } : {}), source: trade.source || null });
    trade = { ...trade, direction: 'NEUTRAL', date: easternDate(tradeLine.since), publishedAt: null, source: `Alpha Code ${tradeLine.level}` };
  }
  const trendLine = trend && brokenAlphaCodeLine(watch, symbol, 'trend', { value: trend, date: trendDate });
  if (trendLine) {
    alphaBreaks.trend = breakOf(trendLine, { value: trend, date: trendDate || null, source: 'Risk Ranges' });
    trend = 'NEUTRAL';
  }
  return { trade, trend, ...(Object.keys(alphaBreaks).length ? { alphaBreaks } : {}) };
}

/** Each market's rolling correlation with the US Dollar from the dashboard's USD correlation table. */
function usdCorrelationReading(market, usdCorrelations) {
  const row = market.usdCorrelationKey ? usdCorrelations?.correlations?.[market.usdCorrelationKey] : null;
  const d15 = finite(row?.['15D']);
  const d30 = finite(row?.['30D']);
  const d60 = finite(row?.['60D']);
  const d90 = finite(row?.['90D']);
  if (d15 === null && d30 === null && d60 === null && d90 === null) return null;
  return { key: market.usdCorrelationKey, d15, d30, d60, d90, calculationDate: usdCorrelations?.calculationDate || null };
}

// Higher highs and higher lows are counted over this many session-to-session comparisons.
const STRUCTURE_SESSIONS = 10;
const STEP = { 1: '+', '-1': '-', 0: '=' };

/**
 * Same-direction run ending at the latest value. An unchanged session neither
 * adds to nor ends a run: published ranges often repeat at their rounding.
 */
function structureLeg(values) {
  const steps = values.slice(1).map((value, index) => Math.sign(value - values[index]));
  let direction = 0;
  let run = 0;
  for (const step of [...steps].reverse()) {
    if (step === 0) continue;
    if (direction === 0) direction = step;
    if (step !== direction) break;
    run += 1;
  }
  return { steps: steps.map((step) => STEP[step]).join(''), direction, run };
}

/** Prior publications of a market's own range, oldest first, as { date, low, high }. */
function rangeHistory(market, { riskRangeHistory, cryptoQuantHistory }) {
  const spec = market.hedgeye.riskRange;
  if (spec?.product === 'crypto-quant') {
    return (cryptoQuantHistory || []).map((snapshot) => {
      const slot = snapshot?.data?.cryptos?.[spec.ticker];
      return { date: snapshot?.date, low: finite(slot?.buyTrade), high: finite(slot?.sellTrade) };
    });
  }
  return (riskRangeHistory || []).map((publication) => {
    const row = publication?.ranges?.[spec?.ticker];
    return { date: publication?.date, low: finite(row?.lrr), high: finite(row?.hrr) };
  });
}

/**
 * Today's Risk Range against its previous publications: consecutive higher/lower
 * highs and lows, and whether the range top clears the instrument's all-time high.
 */
function structureReading(range, history, allTimeHigh) {
  const today = String(range?.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  // One reading per earlier weekday publication (weekends are not traded); a malformed or inverted range is skipped.
  const prior = [...new Map((history || [])
    .map((item) => ({ ...item, date: String(item?.date || '').slice(0, 10) }))
    .filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && item.date < today
      && new Date(`${item.date}T12:00:00Z`).getUTCDay() % 6 !== 0
      && item.low !== null && item.high !== null && item.low < item.high)
    .map((item) => [item.date, item])).values()]
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(-STRUCTURE_SESSIONS);
  if (!prior.length) return null;
  const sessions = [...prior, { date: today, low: range.low, high: range.high }];
  const ath = finite(allTimeHigh?.value);
  return {
    sessions: sessions.length - 1,
    since: sessions[0].date,
    // The ranges behind the steps, oldest first: one more than the steps that compare them.
    ranges: sessions.map(({ date, low, high }) => ({ date, low, high })),
    high: structureLeg(sessions.map((item) => item.high)),
    low: structureLeg(sessions.map((item) => item.low)),
    allTimeHigh: ath === null ? null : { value: ath, date: allTimeHigh.date || null, symbol: allTimeHigh.symbol || null,
      rangeTopAbove: range.high > ath },
  };
}

// The latest session's volume against the prior session and the sessions in the 15, 30 and 90 calendar
// days before it: about 10, 21 and 62 sessions, Hedgeye's 10-day, 1-month and 3-month averages.
const VOLUME_WINDOWS = { d15: 15, d30: 30, d90: 90 };

/** Volume of the latest completed session of the market's ETF; a session without a close is still trading. */
function volumeReading(symbol, bars) {
  const sessions = (bars || [])
    .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(String(bar?.date || '')) && finite(bar.volume) > 0 && finite(bar.rawClose) !== null)
    .sort((left, right) => left.date.localeCompare(right.date));
  if (sessions.length < 2) return null;
  const latest = sessions.at(-1);
  const prior = sessions.at(-2);
  const versus = (volume) => (volume > 0 ? ((latest.volume / volume) - 1) * 100 : null);
  const windowed = Object.fromEntries(Object.entries(VOLUME_WINDOWS).map(([key, days]) => {
    const start = new Date(`${latest.date}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - days);
    const window = sessions.slice(0, -1).filter((bar) => bar.date > start.toISOString().slice(0, 10));
    return [key, window.length ? versus(window.reduce((sum, bar) => sum + bar.volume, 0) / window.length) : null];
  }));
  return { symbol, date: latest.date, volume: latest.volume, d1: versus(prior.volume), ...windowed,
    changePct: ((latest.rawClose / prior.rawClose) - 1) * 100 };
}

const Z_SCORE_SESSIONS = 20;
const etDay = (value) => (Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : null);

/** How many standard deviations the price sits from its mean over the 20 daily closes before the quote's day. */
function zScoreReading(price, history) {
  if (!Number.isFinite(price?.value)) return null;
  const day = etDay(price.asOf);
  const closes = (history || [])
    .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(String(bar?.date || '')) && finite(bar.close) !== null && (!day || bar.date < day))
    .sort((left, right) => left.date.localeCompare(right.date)).slice(-Z_SCORE_SESSIONS);
  if (closes.length < Z_SCORE_SESSIONS) return null;
  const mean = closes.reduce((sum, bar) => sum + bar.close, 0) / closes.length;
  const sd = Math.sqrt(closes.reduce((sum, bar) => sum + (bar.close - mean) ** 2, 0) / (closes.length - 1));
  if (!(sd > 0)) return null;
  return { value: (price.value - mean) / sd, sessions: closes.length, through: closes.at(-1).date };
}

/**
 * The price against the last close before the quote's day (d1) and the last closes 15, 30 and 90 calendar days
 * before that day: the same windows as volume, as percent changes.
 */
function priceChangeReading(price, history) {
  if (!Number.isFinite(price?.value)) return null;
  const day = etDay(price.asOf);
  const closes = (history || [])
    .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(String(bar?.date || '')) && finite(bar.close) !== null && (!day || bar.date < day))
    .sort((left, right) => left.date.localeCompare(right.date));
  if (!closes.length) return null;
  const versus = (bar) => (bar && bar.close > 0 ? ((price.value / bar.close) - 1) * 100 : null);
  const windowed = Object.fromEntries(Object.entries(VOLUME_WINDOWS).map(([key, days]) => {
    const start = new Date(`${day || closes.at(-1).date}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - days);
    return [key, versus(closes.filter((bar) => bar.date <= start.toISOString().slice(0, 10)).at(-1))];
  }));
  return { d1: versus(closes.at(-1)), ...windowed, through: closes.at(-1).date };
}

/**
 * DV when the session's volume is below its 30-day (1-month) average, AV above it, read for the Trend's side.
 * A move against the Trend (a down day in a Bullish Trend, an up day in a Bearish one) on DV supports adding;
 * on AV it warns. A move with the Trend on AV confirms it; on DV it says nothing either way.
 * The direction is the day's move in what the Trend describes (a yield for bond ETFs).
 */
function volumeSignal(volume, trend) {
  if (!volume || volume.d30 === null) return null;
  const move = volume.d30 < 0 ? 'DV' : 'AV';
  const direction = volume.changePct > 0 ? 'up' : volume.changePct < 0 ? 'down' : null;
  const side = !direction || !['BULLISH', 'BEARISH'].includes(trend) ? null
    : (trend === 'BULLISH') === (direction === 'up') ? 'with' : 'against';
  const tone = side === 'against' ? (move === 'DV' ? 'supports' : 'warns') : side === 'with' && move === 'AV' ? 'confirms' : null;
  return { move, tone, direction, side };
}

/** Position of price within [low, high]: 0 = low end, 1 = high end. */
function rangePosition(price, range) {
  if (!price || !range) return null;
  return (price.value - range.low) / (range.high - range.low);
}

/**
 * A setup needs the published Trade and the Trend pointing the same way, and price in that side's third of the
 * Risk Range. Tick is not required: it only adjusts the size.
 */
const CONTRACT_MONTH_CODES = 'FGHJKMNQUVXZ';
const CONTRACT_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];
const ROLL_QUOTE_MAX_LAG_MS = 24 * 60 * 60 * 1000;

/** The three nearest delivery months of a market whose futures roll monthly (catalog `roll`), as provider symbols. */
function rollContracts(market, now = new Date()) {
  const spec = market.roll;
  const date = new Date(now);
  if (!spec || Number.isNaN(date.getTime())) return [];
  return [1, 2, 3].map((ahead) => {
    const month = date.getUTCMonth() + ahead;
    const year = String(date.getUTCFullYear() + Math.floor(month / 12)).slice(2);
    return { symbol: `${spec.root}${CONTRACT_MONTH_CODES[month % 12]}${year}${spec.suffix}`, month: CONTRACT_MONTHS[month % 12] };
  });
}

/**
 * Which contract month a published Risk Range sits on and which one is trading at `reference` (Kalshi's
 * own centre, or without lines the quoted price). The trading contract is the month priced nearest the
 * reference. The range was drawn on the prior close and lags the roll, so its contract is the trading month
 * or an earlier one, whichever has the previous close nearest the range midpoint. A mismatch is two
 * different months priced at least `minGapPct` apart.
 */
function contractRoll(market, range, quotes, reference, { now, source = 'price' } = {}) {
  if (!market.roll || !range || !Number.isFinite(reference)) return null;
  const listed = rollContracts(market, now).map((contract) => {
    const quote = quotes?.[contract.symbol];
    return { ...contract, price: quotePrice(quote), previousClose: finite(quote?.previousClose),
      at: Date.parse(quote?.timestamp || quote?.asOf) };
  }).filter((contract) => contract.price !== null && contract.previousClose !== null);
  // An expired month keeps its last price for days; only months quoted together are compared.
  const newest = Math.max(...listed.map((contract) => contract.at).filter(Number.isFinite));
  const live = listed.filter((contract) => !Number.isFinite(newest) || !Number.isFinite(contract.at)
    || newest - contract.at < ROLL_QUOTE_MAX_LAG_MS);
  if (live.length < 2) return null;
  const nearest = (value, key) => live.reduce((best, contract) =>
    (Math.abs(contract[key] - value) < Math.abs(best[key] - value) ? contract : best));
  const trading = nearest(reference, 'price');
  // A range lags the roll and never leads it, so its month is the trading month or an earlier one.
  const ranged = live.slice(0, live.indexOf(trading) + 1).reduce((best, contract) => {
    const middle = (range.low + range.high) / 2;
    return Math.abs(contract.previousClose - middle) < Math.abs(best.previousClose - middle) ? contract : best;
  });
  const gapPct = (trading.price / ranged.price - 1) * 100;
  const pick = ({ symbol, month, price }) => ({ symbol, month, price });
  return { range: pick(ranged), trading: pick(trading), gapPct, source,
    mismatch: ranged.symbol !== trading.symbol && Math.abs(gapPct) >= (market.roll.minGapPct ?? 2) };
}

/** Record a row's contract months; a range on a month that is not the one trading gives no position and no setup. */
function applyContractRoll(row, roll) {
  if (!roll) return;
  row.roll = roll;
  if (!roll.mismatch) return;
  row.position = null;
  row.setup = { side: null, reason: `Risk Range is on the ${roll.range.month} contract; ${roll.trading.month} is trading` };
  delete row.sizing;
}

function evaluateSetup({ trend, trade, position }, rule = UNIVERSE.setupRule) {
  if (position === null || position === undefined) return { side: null, reason: 'No comparable range position' };
  if (position < 0 || position > 1) return { side: null, reason: position < 0 ? 'Below range' : 'Above range' };
  const agreed = trade?.direction === trend ? trend : null;
  const side = agreed === 'BULLISH' && position <= rule.bottomThird ? 'LONG'
    : agreed === 'BEARISH' && position >= rule.topThird ? 'SHORT' : null;
  return { side, reason: null };
}

const WEEKDAY = (ticker) => {
  const key = eventSortKey(ticker);
  return key ? new Date(Date.UTC(2000 + Number(key.slice(0, 2)), Number(key.slice(2, 4)) - 1, Number(key.slice(4, 6)))).getUTCDay() : null;
};

/**
 * The market's weekly event: the earliest open 5 PM event of its weekly series, or for a series that lists every day
 * (Bitcoin, Ethereum) its next Friday 5 PM event. None when that is the daily event itself.
 */
function selectWeeklyEvent(market, eventsBySeries, dailyTicker = null) {
  const weekly = market.kalshi?.weekly;
  if (!weekly) return null;
  const event = (eventsBySeries?.[weekly.series] || [])
    .filter((item) => item?.event_ticker && EVENT_FILTERS['5pm'](item.event_ticker) && (!weekly.friday || WEEKDAY(item.event_ticker) === 5))
    .sort((left, right) => eventSortKey(left.event_ticker).localeCompare(eventSortKey(right.event_ticker)))[0];
  return event && event.event_ticker !== dailyTicker ? { series: weekly.series, eventTicker: event.event_ticker, title: event.title || null } : null;
}

function eventSortKey(ticker) {
  const match = String(ticker).match(/-(\d{2})([A-Z]{3})(\d{2})?(?:H?(\d{2})(\d{2})?)?/);
  if (!match || !MONTHS[match[2]]) return null;
  const [, year, month, day = '00', hour = '00', minute = '00'] = match;
  return `${year}${String(MONTHS[month]).padStart(2, '0')}${day}${hour}${minute}`;
}

const EVENT_FILTERS = {
  '5pm': (ticker) => /-\d{2}[A-Z]{3}\d{2}17$/.test(ticker),
  close: (ticker) => /H1600$/.test(ticker),
  daily: (ticker) => /-\d{2}[A-Z]{3}\d{4}$/.test(ticker),
  any: () => true,
};

function eventFilter(market) {
  if (['gold', 'silver', 'copper', 'brent', 'natgas', 'bitcoin', 'ethereum', 'solana', 'xrp'].includes(market.id)) return EVENT_FILTERS['5pm'];
  if (['sp500', 'nasdaq100'].includes(market.id)) return EVENT_FILTERS.close;
  if (market.id === 'wti') return EVENT_FILTERS.daily;
  return EVENT_FILTERS.any;
}

/** Earliest open event of each series that matches the market's selection rule. */
function selectEvents(market, eventsBySeries) {
  const series = Array.isArray(market.kalshi.series) ? market.kalshi.series : [market.kalshi.series];
  const accept = eventFilter(market);
  return series.map((name) => {
    const events = (eventsBySeries?.[name] || [])
      .filter((event) => event?.event_ticker && accept(event.event_ticker) && eventSortKey(event.event_ticker))
      .sort((left, right) => eventSortKey(left.event_ticker).localeCompare(eventSortKey(right.event_ticker)));
    const event = events[0];
    return event ? { series: name, eventTicker: event.event_ticker, title: event.title || null,
      subTitle: event.sub_title || null } : { series: name, eventTicker: null };
  });
}

function cpiForecast(nowcast, event, month = null) {
  const reportMonth = month || eventMonth(event?.eventTicker);
  const forecasts = nowcast?.data?.forecasts || [];
  const forecast = forecasts.find((row) => row?.reportMonth === reportMonth);
  const scenarios = forecast?.scenarios || {};
  const values = ['lower', 'base', 'upper'].map((key) => finite(scenarios[key]));
  if (!forecast || values.some((value) => value === null)) return { reportMonth, available: false };
  return { reportMonth, available: true, lower: values[0], base: values[1], upper: values[2],
    publishedAt: forecast.publishedAt || nowcast.publishedAt || null, nowcastReleaseDate: forecast.releaseDate || null };
}

const eventMonth = (ticker) => {
  const month = String(ticker || '').match(/-(\d{2})([A-Z]{3})$/);
  return month && MONTHS[month[2]] ? `20${month[1]}-${String(MONTHS[month[2]]).padStart(2, '0')}` : null;
};

/**
 * Every month in the latest nowcast that BLS has not released yet, plus any from the current Kalshi
 * release on, each with its Kalshi event when one is listed. Kalshi may not list the next print.
 */
function cpiForecasts(nowcast, currentEvent, eventsBySeries, asOf, cpiConsensus) {
  const listed = new Map((eventsBySeries?.KXCPIYOY || []).map((event) => [eventMonth(event?.event_ticker), event.event_ticker]));
  const firstMonth = eventMonth(currentEvent?.eventTicker);
  const now = Date.parse(asOf);
  const upcoming = (row) => {
    const release = Date.parse(row?.releaseAt || (row?.releaseDate && `${row.releaseDate}T23:59:59Z`));
    return Number.isFinite(release) && Number.isFinite(now) ? release > now : null;
  };
  const months = [...new Set((nowcast?.data?.forecasts || [])
    .filter((row) => /^\d{4}-\d{2}$/.test(String(row?.reportMonth || '')))
    .filter((row) => upcoming(row) ?? (!firstMonth || row.reportMonth >= firstMonth))
    .map((row) => row.reportMonth).concat(listed.has(firstMonth) ? [firstMonth] : []))].sort();
  // Boards captured with the survey consensus carry it on every month, null until it is published.
  const consensus = (month) => (cpiConsensus
    ? { consensus: finite(cpiConsensus.releases?.find((row) => row?.reportMonth === month)?.consensus) } : {});
  return months.map((month) => ({ ...cpiForecast(nowcast, { eventTicker: listed.get(month) || null }, month),
    eventTicker: listed.get(month) || null, ...consensus(month) }));
}

/** The quarter a Kalshi GDP event settles on: named in its title, else the quarter before its release month. */
function gdpEventQuarter(event) {
  const named = `${event?.title || ''} ${event?.sub_title || ''}`.match(/\bQ([1-4]) (\d{4})\b/);
  if (named) return `${named[2]}-Q${named[1]}`;
  const key = eventSortKey(event?.event_ticker);
  if (!key) return null;
  const ended = new Date(Date.UTC(2000 + Number(key.slice(0, 2)), Number(key.slice(2, 4)) - 2, 1));
  return `${ended.getUTCFullYear()}-Q${Math.floor(ended.getUTCMonth() / 3) + 1}`;
}

/**
 * One row per quarter Kalshi lists a GDP event for, earliest first, each with Hedgeye's published figure and
 * the consensus printed beside it. Hedgeye prints one figure per quarter, so there is no low or high.
 */
function gdpForecasts(outlook, eventsBySeries) {
  const published = new Map((outlook?.quarters || []).map((row) => [row?.quarter, row]));
  return (eventsBySeries?.KXGDP || []).filter((event) => event?.event_ticker && eventSortKey(event.event_ticker))
    .sort((left, right) => eventSortKey(left.event_ticker).localeCompare(eventSortKey(right.event_ticker)))
    .map((event) => {
      const reportQuarter = gdpEventQuarter(event);
      const base = finite(published.get(reportQuarter)?.base);
      return { reportQuarter, eventTicker: event.event_ticker, available: base !== null,
        ...(base === null ? {} : { base, publishedAt: outlook.publishedAt || null }),
        consensus: finite(published.get(reportQuarter)?.consensus) };
    }).filter((row) => row.reportQuarter);
}

/**
 * What the market date's Hedgeye products say about each market, checked
 * against the live prices on this board. Saved boards without morning
 * products keep their original shape.
 */
// A product that prints no send time (Market Structure) shows when the dashboard read it.
const readAt = (snapshot) => emailPublishedAt(snapshot) || (Number.isFinite(Date.parse(snapshot?.scrapedAt)) ? snapshot.scrapedAt : null);

function morningResearch({ morningSnapshots, latestEditions, structureHistory, structureSeries, cryptoQuant, rows, usd, quotes, marketDate }) {
  if (!morningSnapshots) return null;
  const references = {};
  const prices = {};
  for (const row of rows) {
    const value = row.price?.value ?? (row.range ? (row.range.low + row.range.high) / 2 : null);
    if (Number.isFinite(value)) references[row.id] = value;
    if (Number.isFinite(row.price?.value)) prices[row.id] = row.price.value;
    if (row.id === 'nasdaq100' && Number.isFinite(row.rangePrice?.value)) references.compq = row.rangePrice.value;
  }
  if (Number.isFinite(usd?.value)) {
    references.usd = usd.value;
    prices.usd = usd.value;
  }
  for (const ticker of PROXY_TICKERS) {
    const value = quotePrice(quotes?.[ticker]);
    if (value !== null) references[ticker] = value;
  }
  const riskRangeTickers = Object.fromEntries(UNIVERSE.markets.filter((market) => market.hedgeye.riskRange?.product === 'risk-ranges')
    .map((market) => [market.hedgeye.riskRange.ticker, market.id]).concat([[UNIVERSE.usd.riskRangeTicker, 'usd']]));
  return buildMorningResearch({ snapshots: { ...morningSnapshots, 'crypto-quant': morningSnapshots['crypto-quant'] || cryptoQuant },
    marketDate, references, prices, riskRangeTickers, publishedAt: readAt, latestEditions, structureHistory, structureSeries });
}

// The instrument a market's range is drawn against, whose all-time high the range top is checked with.
const allTimeHighSymbol = (market) => market.hedgeye.riskRange?.priceSymbol || market.price?.symbol || null;

function buildSetupBoard({ riskRanges, cryptoQuant, hedgai, securityIntelligence, nowcast, quotes, volatility, usdCorrelations,
  usdPeriods, eventsBySeries, morningSnapshots, latestEditions, structureHistory, structureSeries, riskRangeHistory, cryptoQuantHistory, allTimeHighs, volumeHistory,
  priceHistory, intradayBars, cpiConsensus, gdpOutlook, publishedStatements, alphaCodeWatch, marketDate, asOf = new Date().toISOString() } = {}) {
  // Saved boards from before volume keep their original shape.
  // Bond ETFs (SHY, IEF, TLT) move opposite to the yield their Trend describes.
  const volumeFor = ({ symbol, inverse } = {}, trend) => {
    const reading = symbol ? volumeReading(symbol, volumeHistory[symbol]) : null;
    if (!reading) return null;
    const signal = volumeSignal({ ...reading, changePct: inverse ? -reading.changePct : reading.changePct }, trend);
    return { ...reading, ...(inverse ? { inverse: true } : {}), signal };
  };
  // Saved boards from before range history keep their original shape.
  const withStructure = Boolean(riskRangeHistory || cryptoQuantHistory);
  const structureFor = (market, range) => (withStructure && range ? structureReading(range,
    rangeHistory(market, { riskRangeHistory, cryptoQuantHistory }), allTimeHighs?.[allTimeHighSymbol(market)]) : null);
  const current = unexpired(marketDate);
  const rows = UNIVERSE.markets.map((market) => {
    const events = selectEvents(market, eventsBySeries);
    const weeklyEvent = selectWeeklyEvent(market, eventsBySeries, events[0]?.eventTicker);
    if (market.id === 'cpi') {
      return { id: market.id, label: market.label, group: market.group, cadence: market.cadence,
        events, forecast: cpiForecast(nowcast, events[0]),
        forecasts: cpiForecasts(nowcast, events[0], eventsBySeries, asOf, cpiConsensus) };
    }
    if (market.id === 'gdp') {
      return { id: market.id, label: market.label, group: market.group, cadence: market.cadence,
        events, forecasts: gdpForecasts(gdpOutlook, eventsBySeries) };
    }
    const range = riskRangeReading(market, { riskRanges, cryptoQuant });
    const price = priceReading(market.price.symbol, market.price.label, market.price.fit, quotes);
    // Compare a range only with its own instrument (Nasdaq Composite range → Composite price).
    const rangePrice = market.hedgeye.riskRange?.priceSymbol
      ? priceReading(market.hedgeye.riskRange.priceSymbol, market.hedgeye.riskRange.priceLabel, 'exact', quotes)
      : price;
    // A price far from its own published range is a different instrument (e.g. a stock sharing the
    // ticker), never a reading to position: withhold it instead of reporting a nonsense location.
    const mismatch = rangePrice && range
      && (rangePrice.value < (range.low + range.high) / 4 || rangePrice.value > (range.low + range.high));
    const position = mismatch ? null : rangePosition(rangePrice, range);
    const tick = current(tickReading(market, hedgai));
    const broken = alphaCodeBreaks(alphaCodeWatch, market.price?.symbol, {
      trade: current(tradeReading(market, securityIntelligence, marketDate, publishedStatements)),
      trend: current(range)?.trend || null, trendDate: range?.date });
    const { trade, trend } = broken;
    return {
      id: market.id, label: market.label, group: market.group, cadence: market.cadence, events,
      price: mismatch && rangePrice === price ? null : price,
      rangePrice: rangePrice === price || mismatch ? null : rangePrice, range, position,
      ...(mismatch ? { priceRejected: { symbol: rangePrice.symbol, value: rangePrice.value } } : {}),
      volatility: volatilityReading(market, { volatility, quotes, riskRanges }),
      usdCorrelation: usdCorrelationReading(market, usdCorrelations),
      tick, trade, trend, setup: evaluateSetup({ trend, trade, position }),
      ...(weeklyEvent ? { weeklyEvent } : {}),
      ...(broken.alphaBreaks ? { alphaBreaks: broken.alphaBreaks } : {}),
      ...(withStructure ? { structure: structureFor(market, range) } : {}),
      ...(volumeHistory ? { volume: volumeFor(market.volume, trend) } : {}),
      // Saved boards from before price history keep their original shape.
      ...(priceHistory ? { zScore: zScoreReading(mismatch && rangePrice === price ? null : price, priceHistory[market.price.symbol]),
        priceChange: priceChangeReading(mismatch && rangePrice === price ? null : price, priceHistory[market.price.symbol]),
        // The last month's realized volatility of the market's own price, for the implied premium and expected moves.
        realizedVol: realizedVolReading(price, priceHistory[market.price.symbol], market.group) } : {}),
      // Annualized volatility from every angle: the options indices, and the price's own last 24 hours, 7 days and 30 days.
      ...(intradayBars ? { volWindows: volatilityWindows({ group: market.group, price, now: asOf,
        gauges: [market.volatility, market.volatilityAlso].filter(Boolean).map((spec) => volatilityReading(market, { volatility, quotes, riskRanges }, spec)),
        history: priceHistory?.[market.price.symbol], bars: barsFor(intradaySymbolsFor(market, new Date(asOf)), intradayBars, price) }) } : {}),
    };
  });
  const usd = usdReading({ quotes, riskRanges, securityIntelligence, usdPeriods, hedgai, marketDate });
  if (usd) {
    Object.assign(usd, { trade: current(usd.trade), tick: current(usd.tick), trend: current({ date: usd.rangeDate }) && usd.trend });
    const broken = alphaCodeBreaks(alphaCodeWatch, UNIVERSE.usd.symbol, { trade: usd.trade, trend: usd.trend, trendDate: usd.rangeDate });
    Object.assign(usd, { trade: broken.trade, trend: broken.trend }, broken.alphaBreaks ? { alphaBreaks: broken.alphaBreaks } : {});
  }
  if (usd && volumeHistory) usd.volume = volumeFor({ symbol: UNIVERSE.usd.volumeSymbol }, usd.trend);
  if (usd && priceHistory) {
    usd.zScore = zScoreReading({ value: usd.value, asOf: usd.asOf }, priceHistory[UNIVERSE.usd.symbol]);
    usd.priceChange = priceChangeReading({ value: usd.value, asOf: usd.asOf }, priceHistory[UNIVERSE.usd.symbol]);
  }
  if (usd && withStructure) {
    usd.structure = usd.low !== null && usd.high !== null
      ? structureFor({ hedgeye: { riskRange: { product: 'risk-ranges', ticker: UNIVERSE.usd.riskRangeTicker } }, price: UNIVERSE.usd },
        { low: usd.low, high: usd.high, date: usd.rangeDate || riskRanges?.manifest?.publicationDate || null })
      : null;
  }
  // Futures that roll monthly: a range still on the expiring month is not compared with the month now trading.
  for (const row of rows) {
    const market = UNIVERSE.markets.find((item) => item.id === row.id);
    if (market?.roll && !row.priceRejected) applyContractRoll(row, contractRoll(market, row.range, quotes, row.price?.value, { now: asOf }));
  }
  // A setup's size in % of the Kalshi account, scored against the finished dollar reading.
  for (const row of rows) {
    if (!row.setup?.side || !sizedMarket(row.id)) continue;
    row.sizing = scoreConviction({ side: row.setup.side, tick: row.tick, zScore: row.zScore,
      usdCorrelation: row.usdCorrelation, usd, volatility: row.volatility, volume: row.volume });
  }
  const research = morningResearch({ morningSnapshots, latestEditions, structureHistory, structureSeries, cryptoQuant, rows, usd, quotes, marketDate });
  if (research) {
    for (const row of rows) row.research = research.markets[row.id] || { findings: [] };
    if (usd) usd.research = research.markets.usd || { findings: [] };
  }
  return { version: 1, asOf, marketDate: marketDate || null, rule: UNIVERSE.setupRule, sizing: UNIVERSE.sizing,
    sections: UNIVERSE.sections, ...(withStructure ? { structureSessions: STRUCTURE_SESSIONS } : {}),
    ...(volumeHistory ? { volumeWindows: VOLUME_WINDOWS } : {}),
    usd,
    ...(research ? { research: { version: research.version, marketDate: research.marketDate, products: research.products } } : {}),
    sources: {
      riskRanges: riskRanges?.publishedAt || riskRanges?.manifest?.publicationDate || null,
      cryptoQuant: emailPublishedAt(cryptoQuant) || cryptoQuant?.date || null,
      hedgai: hedgai?.asOf || null,
      inflationNowcast: nowcast?.publishedAt || nowcast?.date || null,
      ...(cpiConsensus ? { cpiConsensus: cpiConsensus.observedAt || null } : {}),
      ...(gdpOutlook ? { gdpOutlook: gdpOutlook.publishedAt || null, gdpOutlookLabel: gdpOutlook.source?.label || null } : {}),
    },
    rows };
}

/** Hedgeye's quarterly GDP path as last transcribed, read fresh so a replaced file shows on the next board. */
const GDP_OUTLOOK_PATH = path.join(__dirname, '../../data/research/gdp/hedgeye-outlook-v1.json');
function readGdpOutlook() {
  try {
    const outlook = JSON.parse(fs.readFileSync(GDP_OUTLOOK_PATH, 'utf8'));
    return Array.isArray(outlook?.quarters) ? outlook : null;
  } catch {
    return null;
  }
}

const seriesNames = () => [...new Set(UNIVERSE.markets.flatMap((market) =>
  (Array.isArray(market.kalshi.series) ? market.kalshi.series : [market.kalshi.series]).concat(market.kalshi.weekly?.series || [])))];
// ETF prices check levels the research prints for a market's proxy (QQQ, GLD, SPY …).
const priceSymbols = (now = new Date()) => [...new Set(UNIVERSE.markets.flatMap((market) =>
  [market.price?.symbol, market.hedgeye.riskRange?.priceSymbol, ...rollContracts(market, now).map((contract) => contract.symbol)])
  .concat(UNIVERSE.usd.symbol, PROXY_TICKERS).filter(Boolean))];
const volumeSymbols = () => [...new Set(UNIVERSE.markets.map((market) => market.volume?.symbol)
  .concat(UNIVERSE.usd.volumeSymbol).filter(Boolean))];
const zScoreSymbols = () => [...new Set(UNIVERSE.markets.map((market) => market.price?.symbol)
  .concat(UNIVERSE.usd.symbol).filter(Boolean))];
/** Where a market's five-minute prices come from: each near delivery month where futures roll, or none (the 2Y yield). */
const intradaySymbolsFor = (market, now = new Date()) => (market.roll ? rollContracts(market, now).map((contract) => contract.symbol)
  : [market.intraday === undefined ? market.price?.symbol : market.intraday]).filter(Boolean);
const intradaySymbols = (now = new Date()) => [...new Set(UNIVERSE.markets.filter((market) => !['inflation', 'growth'].includes(market.group))
  .flatMap((market) => intradaySymbolsFor(market, now)))];
const allTimeHighSymbols = () => [...new Set(UNIVERSE.markets.filter((market) => market.hedgeye.riskRange)
  .map(allTimeHighSymbol).concat(UNIVERSE.usd.symbol).filter(Boolean))];
const tradeTickers = () => [...new Set(UNIVERSE.markets.flatMap((market) => [market.hedgeye.trade?.ticker, market.hedgeye.trade?.proxy])
  .concat(UNIVERSE.usd.tradeTicker).filter(Boolean))];

/**
 * Load every input independently; one failed source leaves its cells empty. With a researchDate, only what an
 * earlier market day's morning research needs: that day's products, read against the current ranges and prices.
 */
function createSetupBoardLoader({ loadRiskRanges, loadCryptoQuant, loadHedgai, loadSecurityIntelligence,
  loadNowcast, loadQuotes, loadVolatility, loadUsdCorrelations, loadPeriodReturns, loadKalshiEvents, loadMorningProducts, loadLatestEditions, loadStructureHistory, loadStructureSeries,
  loadRiskRangeHistory, loadCryptoQuantHistory, loadAllTimeHighs, loadVolumeHistory, loadPriceHistory, loadIntradayBars, loadCpiConsensus,
  loadGdpOutlook = readGdpOutlook, loadPublishedStatements, loadAlphaCodeWatch, loadKalshiMarkets, loadKalshiBalance, loadKalshiPositions, loadKalshiOrderbook,
  marketDateFor, orderbookTtlMs = 30_000, rollHighFile = null }) {
  // Order books read in the last orderbookTtlMs, by line ticker, so back-to-back board reads do not re-read them.
  const bookCache = new Map();
  const readBooks = async (tickers, now) => {
    const books = new Map();
    const due = [];
    for (const ticker of tickers) {
      const cached = bookCache.get(ticker);
      if (cached && now.getTime() - cached.at < orderbookTtlMs) books.set(ticker, cached.book);
      else due.push(ticker);
    }
    let failed = 0;
    // Three at a time keeps a full board (13 markets × 15 lines) well inside Kalshi's read limit.
    for (let index = 0; index < due.length; index += 3) {
      await Promise.all(due.slice(index, index + 3).map((ticker) => Promise.resolve().then(() => loadKalshiOrderbook(ticker))
        .then((book) => { if (book) { books.set(ticker, book); bookCache.set(ticker, { at: now.getTime(), book }); } })
        .catch(() => { failed += 1; })));
    }
    for (const [ticker, cached] of bookCache) if (now.getTime() - cached.at >= orderbookTtlMs) bookCache.delete(ticker);
    return { books, failed };
  };
  return async function loadSetupBoard({ now = new Date(), researchDate = null } = {}) {
    const marketDate = researchDate || marketDateFor(now);
    const settle = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));
    const full = (load) => (researchDate ? Promise.resolve(null) : Promise.resolve().then(load));
    const loadedRanges = settle(loadRiskRanges({ now }));
    const optional = (load, args) => (load && !researchDate ? settle(Promise.resolve().then(() => load(args))) : Promise.resolve(null));
    // An earlier day reads its own Crypto Quant; the current one would put today's call on that date.
    const products = MORNING_PRODUCTS.map((product) => product.key).filter((key) => researchDate || key !== 'crypto-quant');
    const loadedMorning = settle(loadMorningProducts ? loadMorningProducts({ marketDate, products }) : Promise.resolve(null));
    const [riskRanges, cryptoQuant, hedgai, securityIntelligence, nowcast, quotes, volatility, usdCorrelations, usdPeriods,
      events, morning, latestEditions, riskRangeHistory, cryptoQuantHistory, allTimeHighs, volumeHistory, priceHistory, cpiConsensus,
      publishedStatements, gdpOutlook, intradayBars, structureHistory, structureSeries] = await Promise.all([
      loadedRanges,
      settle(loadCryptoQuant()),
      settle(full(() => loadHedgai({ now }))),
      settle(full(() => loadSecurityIntelligence({ symbols: tradeTickers(), now }))),
      settle(full(() => loadNowcast())),
      settle(loadQuotes(priceSymbols(now))),
      settle(full(() => loadVolatility())),
      settle(full(() => loadUsdCorrelations())),
      settle(full(() => (loadPeriodReturns ? loadPeriodReturns(UNIVERSE.usd.symbol) : null))),
      settle(full(() => Promise.all(seriesNames().map((name) => loadKalshiEvents(name)
        .then((list) => [name, list], () => [name, []]))))),
      loadedMorning,
      // Products with nothing yet today, so Sources can date them by their newest edition received.
      loadedMorning.then((result) => optional(loadLatestEditions, { products: products.filter((key) => !result.value?.[key]) })),
      // Earlier publications than the one on the board, oldest first.
      loadedRanges.then((ranges) => optional(loadRiskRangeHistory, { before: ranges.value?.manifest?.publicationDate || null,
        sessions: STRUCTURE_SESSIONS, now })),
      optional(loadCryptoQuantHistory, { sessions: STRUCTURE_SESSIONS + 1 }),
      optional(loadAllTimeHighs, allTimeHighSymbols()),
      optional(loadVolumeHistory, volumeSymbols()),
      optional(loadPriceHistory, zScoreSymbols()),
      optional(loadCpiConsensus),
      // The day's archived statements: spot-reference Trade for the metals.
      optional(loadPublishedStatements, { date: marketDate }),
      // Hedgeye's quarterly GDP path, for the GDP row beside CPI.
      optional(loadGdpOutlook),
      // Five-minute prices for each market's realized volatility over the last 24 hours and 7 days.
      optional(loadIntradayBars, intradaySymbols(now)),
      // Earlier Market Structure editions, to rank the day's chart readings; an earlier day's research reads them too.
      loadedMorning.then((result) => (loadStructureHistory && result.value?.['market-structure']
        ? settle(Promise.resolve().then(() => loadStructureHistory({ before: marketDate }))) : null)),
      loadedMorning.then((result) => (loadStructureSeries && result.value?.['market-structure']
        ? settle(Promise.resolve().then(() => loadStructureSeries())) : null)),
    ]);
    if (researchDate && morning.value) morning.value = { 'crypto-quant': {}, ...morning.value };
    const board = buildSetupBoard({
      riskRanges: riskRanges.value, cryptoQuant: cryptoQuant.value, hedgai: hedgai.value,
      securityIntelligence: securityIntelligence.value, nowcast: nowcast.value, quotes: quotes.value,
      volatility: volatility.value, usdCorrelations: usdCorrelations.value, usdPeriods: usdPeriods.value,
      eventsBySeries: Object.fromEntries(events.value || []), marketDate, asOf: now.toISOString(),
      morningSnapshots: loadMorningProducts ? (morning.value || {}) : undefined,
      latestEditions: latestEditions?.value || {},
      structureHistory: structureHistory?.value || [],
      structureSeries: structureSeries?.value || {},
      // With a history loader, a failed load still yields a board with structure marked unavailable.
      ...(riskRangeHistory ? { riskRangeHistory: riskRangeHistory.value || [], cryptoQuantHistory: cryptoQuantHistory?.value || [],
        allTimeHighs: allTimeHighs?.value || {} } : {}),
      // A failed volume load still yields a board whose volume reads unavailable.
      ...(volumeHistory ? { volumeHistory: volumeHistory.value || {} } : {}),
      // A failed load still yields a board whose Z-scores and CPI consensus read unavailable.
      ...(priceHistory ? { priceHistory: priceHistory.value || {} } : {}),
      ...(intradayBars ? { intradayBars: intradayBars.value || {} } : {}),
      ...(cpiConsensus ? { cpiConsensus: cpiConsensus.value || { releases: [] } } : {}),
      ...(gdpOutlook?.value ? { gdpOutlook: gdpOutlook.value } : {}),
      ...(publishedStatements?.value ? { publishedStatements: publishedStatements.value } : {}),
      // Today's board reads the live Alpha Code watch; an earlier day's research never does.
      ...(loadAlphaCodeWatch && !researchDate ? { alphaCodeWatch: await Promise.resolve().then(loadAlphaCodeWatch).catch(() => null) } : {}),
    });
    board.sourceStatus = Object.fromEntries(Object.entries({ riskRanges, cryptoQuant, hedgai, securityIntelligence,
      nowcast, quotes, volatility, usdCorrelations, kalshi: events, ...(loadMorningProducts ? { morningResearch: morning } : {}),
      ...(riskRangeHistory ? { riskRangeHistory } : {}), ...(cryptoQuantHistory ? { cryptoQuantHistory } : {}),
      ...(allTimeHighs ? { allTimeHighs } : {}), ...(volumeHistory ? { volumeHistory } : {}),
      ...(priceHistory ? { priceHistory } : {}), ...(intradayBars ? { intradayBars } : {}), ...(cpiConsensus ? { cpiConsensus } : {}),
      ...(publishedStatements ? { publishedStatements } : {}), ...(structureHistory ? { structureHistory } : {}) })
      .map(([key, result]) => [key, result.error ? 'failed' : 'ready']));
    if (loadKalshiMarkets && !researchDate) {
      // Account and positions are read once; every event is read once and shared by the sizing tickets,
      // the graded lines and the held lines. Without a balance, tickets carry shares of the account only.
      const [balance, positions] = await Promise.all([loadKalshiBalance, loadKalshiPositions]
        .map((load) => (load ? Promise.resolve().then(load).catch(() => null) : null)));
      const account = kalshiAccountValue(balance);
      const heldEvents = (positions?.market_positions || []).filter((item) => Number(item.position_fp ?? item.position))
        .map((item) => eventOf(item.ticker));
      // Every market's selected event, so each one can show its ladder, plus the events of held lines.
      const boardEvents = board.rows.flatMap((row) => [row.events?.[0]?.eventTicker, row.sizing ? row.weeklyEvent?.eventTicker : null]);
      const tickers = [...new Set([...boardEvents, ...heldEvents].filter(Boolean))];
      const read = await Promise.all(tickers.map((ticker) => settle(Promise.resolve().then(() => loadKalshiMarkets(ticker)))));
      const marketsByEvent = new Map(tickers.map((ticker, index) => [ticker, Array.isArray(read[index].value) ? read[index].value : null]));
      // A daily ladder with no line at even odds gives no curve: its weekly event is read to stand in for it.
      const weeklyFor = board.rows.filter((row) => row.weeklyEvent?.eventTicker && !marketsByEvent.has(row.weeklyEvent.eventTicker)
        && offPrice(ladderLines(marketsByEvent.get(row.events?.[0]?.eventTicker)))).map((row) => row.weeklyEvent.eventTicker);
      const weeklyRead = await Promise.all(weeklyFor.map((ticker) => settle(Promise.resolve().then(() => loadKalshiMarkets(ticker)))));
      weeklyFor.forEach((ticker, index) => marketsByEvent.set(ticker, Array.isArray(weeklyRead[index].value) ? weeklyRead[index].value : null));
      // The contract Kalshi's own lines centre on decides the roll check, ahead of the quoted price.
      for (const row of board.rows) {
        const market = UNIVERSE.markets.find((item) => item.id === row.id);
        const centre = market?.roll ? fitLadder((marketsByEvent.get(row.events?.[0]?.eventTicker) || []).map(kalshiLine))?.centre : null;
        if (!Number.isFinite(centre) || row.priceRejected) continue;
        const roll = contractRoll(market, row.range, quotes.value, centre, { now, source: 'kalshi' });
        // A mismatch already found against the quoted price stands when Kalshi's lines agree with the range.
        if (roll?.mismatch || !row.roll?.mismatch) applyContractRoll(row, roll);
      }
      // The roll against its bankroll limits, from what is held now: a ticket is cut to the room left for its market
      // and settlement date. The limits halve while the roll is below its high, which a local file keeps.
      const rollHigh = trackRollHigh(rollHighFile, account);
      const closeByTicker = new Map([...marketsByEvent.values()].flat().filter(Boolean).map((market) => [market.ticker, market.close_time || null]));
      const strikeByTicker = new Map([...marketsByEvent.values()].flat().filter(Boolean).map((market) => [market.ticker, market.strike_type || null]));
      const roll = bankroll({ account, rollHigh, held: heldPositions(positions).map((line) => ({ ...line,
        marketId: marketIdForTicker(line.ticker), closeTime: closeByTicker.get(line.ticker) || null,
        direction: heldDirection(strikeByTicker.get(line.ticker), line.side) })) });
      // Each sized setup gets a ticket for its daily event and, where one is listed, its weekly event.
      const ticketFor = (row, event) => {
        const markets = marketsByEvent.get(event);
        if (!markets) return { event, lines: [], reason: 'Kalshi lines unavailable' };
        // Unread positions are not an empty book: a ticket sized as if nothing were held would be kept as the day's record.
        if (loadKalshiPositions && !positions) return { event, lines: [], reason: 'Kalshi positions unavailable' };
        const rangePrice = (row.rangePrice || row.price)?.value;
        const closes = markets.find((market) => market.close_time)?.close_time || null;
        const room = ticketRoom(roll, { marketId: row.id, day: settleDay(closes), side: row.sizing.side });
        const cap = room.pct < row.sizing.pct ? { cap: { pct: room.pct, reason: room.reason } } : {};
        const stamp = { event, closes, quotedAt: now.toISOString(), ...cap };
        if (room.pct < 0.05) return { pct: 0, lines: [], reason: `No room: ${room.reason}`, ...stamp };
        return { ...allocateLines({ side: row.sizing.side, pct: Math.min(row.sizing.pct, room.pct), wide: row.sizing.wide, lines: markets.map(kalshiLine),
          bankroll: account, range: row.range ? { low: row.range.low, high: row.range.high, price: rangePrice } : null }), ...stamp };
      };
      for (const row of board.rows.filter((item) => item.sizing && item.events?.[0]?.eventTicker)) {
        const weekly = row.weeklyEvent?.eventTicker ? ticketFor(row, row.weeklyEvent.eventTicker) : null;
        row.sizing = { ...row.sizing, scorePct: row.sizing.pct, ...ticketFor(row, row.events[0].eventTicker), account: account === null ? null : { value: account },
          ...(weekly ? { weekly } : {}) };
      }
      if (tickers.length) board.sourceStatus.kalshiLines = read.some((result) => result.error) ? 'failed' : 'ready';
      if (loadKalshiPositions) board.sourceStatus.kalshiPositions = positions ? 'ready' : 'failed';
      // Order books for each market's lines nearest even odds, so every line is priced at what its bet would fill at.
      let orderbooks = null;
      if (loadKalshiOrderbook && account > 0) {
        const candidates = [...new Set(board.rows.flatMap((row) => [row.events?.[0]?.eventTicker, ...(weeklyFor.includes(row.weeklyEvent?.eventTicker) ? [row.weeklyEvent.eventTicker] : [])]
          .flatMap((event) => bookCandidates(marketsByEvent.get(event)))))];
        const { books, failed } = await readBooks(candidates, now);
        orderbooks = books;
        if (candidates.length) board.sourceStatus.kalshiOrderbooks = failed === candidates.length ? 'failed' : 'ready';
      }
      applyLineMonitor(board, { balance, positions, marketsByEvent, now, orderbooks, rollHigh,
        settlementDaysFile: rollHighFile ? path.join(path.dirname(rollHighFile), 'settlement-days.json') : null });
      // The raw lines read for each event, for the contract snapshots; not enumerable, so never sent to the browser.
      Object.defineProperty(board, 'kalshiMarkets', { value: marketsByEvent, enumerable: false });
    }
    return board;
  };
}

/** Cboe indices the dashboard snapshot does not carry but a market's gauge needs (e.g. VXSLV). */
const extraCboeSeries = () => UNIVERSE.markets.map((market) => market.volatility)
  .filter((spec) => spec?.cboeSymbol).map((spec) => ({ name: spec.key, symbol: spec.cboeSymbol }));

/** Deribit's options indices, which Cboe does not publish: Ether's gauge, and Bitcoin's second reading beside BITVX. */
const deribitSeries = () => UNIVERSE.markets.flatMap((market) => [market.volatility, market.volatilityAlso])
  .filter((spec) => spec?.deribitCurrency).map((spec) => ({ name: spec.key, currency: spec.deribitCurrency }));

module.exports = { contractRoll, rollContracts, gdpEventQuarter, gdpForecasts, readGdpOutlook, allTimeHighSymbols, alphaCodeBreaks, volumeSymbols, zScoreSymbols, buildSetupBoard, extraCboeSeries, deribitSeries, intradaySymbols, createSetupBoardLoader, emailPublishedAt, evaluateSetup, eventSortKey, selectEvents, selectWeeklyEvent,
  priceSymbols, seriesNames, tradeTickers,
  // Shared with the Options Review board (src/services/optionsReviewBoard.cjs).
  riskRangeReading, tickReading, tradeReading, volumeReading, rangeHistory, structureReading, STRUCTURE_SESSIONS };
