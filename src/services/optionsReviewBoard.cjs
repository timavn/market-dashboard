const UNIVERSE = require('../constants/optionsReviewUniverse.json');
const { riskRangeReading, tickReading, tradeReading, volumeReading, emailPublishedAt } = require('./predictionSetupBoard.cjs');
const { buildOptionsBook } = require('./optionsBook.cjs');
const { earningsAnswered } = require('./securityUniverse/pieces/earnings.cjs');

// Options Review board: one row per security Hedgeye publishes a range on that has listed options. The range and Trend
// are the ones printed on that security itself (Risk Ranges, Crypto Quant or ETF Pro); Trade and Tick are read under its
// own ticker, or under the underlying or related fund the universe names. The option side is IBKR's own quote for one
// call and one put at each of three expiries (about three weeks, about three months, one between), with the skew and a put spread from one lower put and one higher call, and `book` is what
// the account holds in options. Nothing here sizes, recommends or places a trade.

const OPPOSITE = { BULLISH: 'BEARISH', BEARISH: 'BULLISH', NEUTRAL: 'NEUTRAL' };
const CONTRACT_SHARES = 100;

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const positive = (value) => { const number = finite(value); return number !== null && number > 0 ? number : null; };
const round = (value, digits = 4) => (value === null ? null : Number(value.toFixed(digits)));

/** One option leg as the board shows it: break-even at expiry and the premium a buyer can lose, from the ask. */
function optionLeg(leg, right, strike, spot) {
  if (!leg) return null;
  const bid = positive(leg.bid);
  const ask = positive(leg.ask);
  const breakEven = ask === null || strike === null ? null : round(right === 'call' ? strike + ask : strike - ask);
  return { right, bid, ask, impliedVol: round(positive(leg.impliedVol)), impliedVolSource: leg.impliedVolSource || null,
    delta: finite(leg.delta), breakEven,
    breakEvenPct: breakEven === null || spot === null ? null : round((breakEven / spot - 1) * 100, 2),
    premium: ask === null ? null : round(ask * CONTRACT_SHARES, 2),
    dataType: leg.dataType || null, asOf: leg.asOf || null, localSymbol: leg.localSymbol || null };
}

const TERMS = UNIVERSE.option.terms;
const PREMIUM = UNIVERSE.premium;

/** Implied over realized, less one, in percent; and what that says about buying the premium. */
const premiumPct = (implied, realized) => (implied === null || realized === null ? null : round((implied / realized - 1) * 100, 1));
const premiumRead = (pct) => (pct === null ? null : pct <= PREMIUM.cheapAtOrBelow ? 'cheap' : pct >= PREMIUM.expensiveAtOrAbove ? 'expensive' : 'neutral');

/** The underlying's 30-day reading from IBKR's daily history: now, a week and a month ago, and its one-year z-score. */
function volatilityReading(read) {
  const premium = finite(read?.premiumPct);
  if (!read || premium === null) return null;
  const pct = (value) => { const number = finite(value); return number === null ? null : round(number, 1); };
  return { asOf: read.asOf || null, impliedVol: round(positive(read.impliedVol)), realizedVol: round(positive(read.realizedVol)),
    windowDays: finite(read.windowDays), premiumPct: round(premium, 1), read: premiumRead(round(premium, 1)),
    weekAgoPct: pct(read.weekAgoPct), monthAgoPct: pct(read.monthAgoPct), quarterAgoPct: pct(read.quarterAgoPct),
    zScore: finite(read.zScore) === null ? null : round(finite(read.zScore), 2), observations: finite(read.observations) };
}

// Yahoo leaves a session's close empty for hours after the bell while its volume is already whole.
const VOLUME_SETTLE_MS = 20 * 60_000;

/** Daily bars with the latest session marked complete once it was read well after the bell, close or no close. */
function completedVolumeBars({ bars, fetchedAt, regularSession } = {}) {
  const end = (regularSession?.end || 0) * 1000;
  if (!end || !(Date.parse(fetchedAt) >= end + VOLUME_SETTLE_MS)) return bars || [];
  const day = new Date(end).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  return (bars || []).map((bar) => (bar.date === day && finite(bar.rawClose) === null ? { ...bar, complete: true } : bar));
}

/** The latest completed session's share volume against the prior session and its 15-, 30- and 90-day averages, in percent. */
function shareVolume(symbol, bars) {
  // The shared reading skips a session without a close; only the volume is used here, so a placeholder stands in.
  const read = volumeReading(symbol, (bars || []).map((bar) => (bar.complete ? { ...bar, rawClose: 1 } : bar)));
  if (!read) return null;
  const pct = (value) => (value === null ? null : round(value, 0));
  return { date: read.date, volume: read.volume, d1: pct(read.d1), d15: pct(read.d15), d30: pct(read.d30), d90: pct(read.d90) };
}

/**
 * How much more the put about one implied move below the price costs than the call as far above it, in volatility points
 * (positive: the puts are dearer). Both volatilities are IBKR's own; one missing side leaves no skew.
 */
function skewReading(wings, lowerPut, upperCall) {
  const put = positive(lowerPut?.impliedVol);
  const call = positive(upperCall?.impliedVol);
  return { points: put === null || call === null ? null : round((put - call) * 100, 1), putVol: round(put), callVol: round(call),
    putStrike: positive(lowerPut?.strike), callStrike: positive(upperCall?.strike), impliedMove: round(positive(wings?.impliedMove), 2) };
}

/**
 * The put at the price against the same put with the lower one sold: bought at the ask, sold at the bid, at expiry, per share.
 * Under `putBetterBelow` the put alone ends worth more; above it the spread does, by what the sold put brought in.
 */
function putSpread(put, strike, lowerPut, spot) {
  const sold = positive(lowerPut?.strike);
  const credit = positive(lowerPut?.bid);
  if (!put || put.ask === null || strike === null || sold === null || credit === null || sold >= strike) return null;
  const cost = put.ask - credit;
  const maxGain = strike - sold - cost;
  // Quotes this wide apart describe no spread anyone would buy.
  if (cost <= 0 || maxGain <= 0) return null;
  const breakEven = strike - cost;
  return { soldStrike: sold, credit: round(credit), cost: round(cost), breakEven: round(breakEven),
    breakEvenPct: spot === null ? null : round((breakEven / spot - 1) * 100, 2), maxGain: round(maxGain), putBetterBelow: round(sold - credit),
    savedPct: round((credit / put.ask) * 100, 0) };
}

/** One expiry of a row: its call and put, or why there is none. Every row carries every term, in order. */
function termReading(term, read, spot) {
  const strike = positive(read?.strike);
  const call = optionLeg(read?.call, 'call', strike, spot);
  const put = optionLeg(read?.put, 'put', strike, spot);
  // The expiry's own implied volatility against realized over as many trading days as it has left.
  const impliedVol = [call?.impliedVol, put?.impliedVol].find((value) => value !== null && value !== undefined) ?? null;
  const realizedVol = round(positive(read?.realizedVol));
  const premium = premiumPct(impliedVol, realizedVol);
  return { id: term.id, label: term.label, horizon: term.horizon || null, impliedVol, realizedVol,
    realizedDays: finite(read?.realizedDays), premiumPct: premium, read: premiumRead(premium),
    status: read?.status || 'unavailable', reason: read?.reason || (read ? null : 'IBKR sent no quote'),
    expiry: read?.expiry || null, daysToExpiry: finite(read?.daysToExpiry), monthly: read?.monthly === true, strike,
    call, put,
    // Absent from reviews saved before the outer strikes were read.
    ...(read?.wings === undefined ? {} : { skew: skewReading(read.wings, read.wings?.lowerPut, read.wings?.upperCall),
      putSpread: putSpread(put, strike, read.wings?.lowerPut, spot), wingsReason: read.wings?.reason || null }) };
}

function optionReading(chain) {
  const spot = positive(chain?.underlying?.value);
  const byId = new Map((chain?.terms || []).map((term) => [term.id, term]));
  return { status: chain?.status || 'unavailable', reason: chain ? chain.reason || null : 'IBKR option chains unavailable',
    terms: TERMS.map((term) => termReading(term, byId.get(term.id), spot)) };
}

/** The security's read of its underlying's call: the same direction, or the opposite for an inverse ETF. */
const proxyDirection = (direction, inverse) => (direction ? (inverse ? OPPOSITE[direction] : direction) : null);

// ETF Pro prints a position, not a word: a Long is a bullish Trend and a Short a bearish one.
const POSITION_TREND = { long: 'BULLISH', short: 'BEARISH' };

/**
 * The range and Trend Hedgeye prints on the security itself. Null when its product no longer lists it, or when the
 * security trades nowhere near the range (another instrument under the same ticker). Never estimated.
 */
function ownReading(item, { riskRanges, cryptoQuant, etfPro, price }) {
  const spec = item.hedgeye.own;
  if (!spec) return null;
  let read;
  if (spec.product === 'etf-pro') {
    const row = etfPro?.get?.(spec.ticker);
    read = row && { low: row.lrr, high: row.hrr, date: row.asOf || null, position: row.side || null,
      trend: POSITION_TREND[String(row.side || '').toLowerCase()] || null };
  } else {
    read = riskRangeReading({ hedgeye: { riskRange: spec } },
      { riskRanges, cryptoQuant: { date: cryptoQuant?.date, data: { cryptos: cryptoQuant?.data?.stocks } } });
  }
  if (!read) return null;
  if (price !== null && (price < (read.low + read.high) / 4 || price > read.low + read.high)) return null;
  return { low: read.low, high: read.high, trend: read.trend, date: read.date, product: spec.product, ticker: spec.ticker,
    ...(read.position ? { position: read.position } : {}) };
}

/**
 * ETF Pro is a Sunday sheet; Portfolio Solutions lists some of the same funds every day. The newer print on the security
 * itself gives the Trend, under its own name and date. The range keeps the date it was printed.
 */
function withNewestTrend(own, securityIntelligence, symbol, marketDate) {
  const product = securityIntelligence?.bySymbol?.[symbol]?.products?.['portfolio-solutions'];
  const field = product?.status === 'available' ? product.fields?.trend : null;
  const date = String(field?.marketDate || '');
  if (!own || field?.matchType !== 'direct' || !OPPOSITE[field.value] || date <= String(own.date || '') || (marketDate && date > marketDate)) return own;
  return { ...own, trend: field.value, trendDate: date, trendProduct: 'portfolio-solutions' };
}

const etParts = (value) => {
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) return null;
  return { day: at.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }),
    time: at.toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }) };
};
/** An earlier day's price stands only until the session has opened; after that it is old. */
function pricedToday(quote, marketDate, asOf) {
  const quoted = etParts(quote?.timestamp || quote?.asOf);
  const now = etParts(asOf);
  if (!quoted || !now) return false;
  return quoted.day >= marketDate || now.day < marketDate || (now.day === marketDate && now.time < '09:45');
}

/** The dashboard's own quote beside a range. Withheld when it is old, or so far from the range that it is another instrument's or unit's. */
function quotedPrice(quote, range, { marketDate, asOf }) {
  const value = positive(quote?.mark) ?? positive(quote?.price);
  const usable = value !== null && pricedToday(quote, marketDate, asOf)
    && (!range || (value >= (range.low + range.high) / 4 && value <= range.low + range.high));
  return usable ? { price: value, asOf: quote.timestamp || quote.asOf, source: quote.source || null } : { price: null, asOf: null, source: null };
}

/**
 * Today's range on what the security follows (silver for SLV), for a security with no range of its own today. It stays
 * in the underlying's own prices, beside the underlying's own price: never restated for the security.
 */
function underlyingReading(item, own, { riskRanges, quotes, marketDate, asOf }) {
  const spec = item.hedgeye.range;
  if (!spec || own?.date === marketDate) return null;
  const read = riskRangeReading({ hedgeye: { riskRange: { product: 'risk-ranges', ticker: spec.ticker } } }, { riskRanges });
  if (!read || read.date !== marketDate) return null;
  const { price, asOf: priceAsOf } = quotedPrice(quotes?.[spec.priceSymbol], read, { marketDate, asOf });
  return { ticker: spec.ticker, label: spec.label, low: read.low, high: read.high, trend: read.trend, date: read.date, product: read.product,
    price, priceAsOf, decimals: spec.decimals, unit: spec.unit || '', inverse: spec.inverse === true };
}

/** The underlying's Trend, read for the security, when it was printed after the newest one on the security itself. */
function withUnderlyingTrend(own, underlying) {
  const trend = proxyDirection(underlying?.trend, underlying?.inverse);
  // A fund Hedgeye prints nothing on (USO) has only its underlying's Trend.
  if (!own) return trend ? { low: null, high: null, trend, date: null, product: null, ticker: null, trendDate: underlying.date, trendProduct: underlying.product, trendVia: underlying.label } : null;
  if (!trend || underlying.date <= String(own.trendDate || own.date || '')) return own;
  return { ...own, trend, trendDate: underlying.date, trendProduct: underlying.product, trendVia: underlying.label };
}

/**
 * One call (or put) against shares for the same dollars, at expiry. Prices step by the option's own implied move
 * (price × IV × √(days/365)), so the comparison is in the terms the premium was priced in.
 */
function equalDollarExample(row, spec = UNIVERSE.example) {
  if (!row || !spec) return null;
  const right = spec.right === 'put' ? 'put' : 'call';
  const term = (row.option?.terms || []).find((item) => item.id === (spec.term || 'short'));
  const leg = term?.[right];
  const spot = positive(row.tradable?.price);
  const strike = positive(term?.strike);
  if (!leg || leg.ask === null || spot === null || strike === null) return null;
  const shares = spec.shares || CONTRACT_SHARES;
  const dollars = shares * spot;
  const contracts = Math.floor(dollars / leg.premium);
  if (contracts < 1) return null;
  const cost = contracts * leg.premium;
  const days = term.daysToExpiry;
  const move = leg.impliedVol !== null && days ? spot * leg.impliedVol * Math.sqrt(days / 365) : null;
  const direction = right === 'call' ? 1 : -1;
  const step = move === null ? spot * 0.03 : move;
  const stepLabel = move === null ? '3%' : 'implied move';
  const points = [
    { label: `1 ${stepLabel} against`, price: spot - direction * step },
    { label: 'Flat', price: spot },
    { label: 'Break-even', price: leg.breakEven },
    { label: `1 ${stepLabel} for`, price: spot + direction * step },
    { label: `2 ${stepLabel}s for`, price: spot + direction * 2 * step },
  ];
  const payoff = (price) => Math.max(direction * (price - strike), 0) * CONTRACT_SHARES;
  // A put is weighed against the same dollars sold short.
  const sharePnl = (price) => direction * shares * (price - spot);
  return { symbol: row.symbol, right, term: term.id, termLabel: term.label, expiry: term.expiry, daysToExpiry: days, strike, spot: round(spot),
    ask: leg.ask, impliedVol: leg.impliedVol, impliedMove: move === null ? null : round(move),
    impliedMovePct: move === null ? null : round((move / spot) * 100, 2),
    shares: { count: shares, dollars: round(dollars, 2), breakEven: round(spot), maxLoss: round(dollars, 2), short: right === 'put' },
    options: { contracts, dollars: round(cost, 2), sharesControlled: contracts * CONTRACT_SHARES, breakEven: leg.breakEven,
      breakEvenPct: leg.breakEvenPct, maxLoss: round(cost, 2) },
    scenarios: points.map(({ label, price }) => {
      const shareValue = sharePnl(price);
      const optionValue = contracts * payoff(price) - cost;
      return { label, price: round(price, 2), movePct: round((price / spot - 1) * 100, 2),
        shares: round(shareValue, 2), sharesPct: round((shareValue / dollars) * 100, 1),
        options: round(optionValue, 2), optionsPct: round((optionValue / cost) * 100, 1),
        oneContract: round(payoff(price) - leg.premium, 2) };
    }) };
}

/**
 * When the stock next reports, from the security record. Null for a fund, which reports nothing; a stock without a usable
 * date keeps a null date and the reason, so it never reads as having no report ahead.
 */
function earningsReading(record, section, marketDate) {
  const next = record?.next;
  if (next?.reason === 'not-a-stock') return null;
  if (next?.status === 'available' && (next.value.endDate || next.value.date) >= (marketDate || '')) {
    return { ...next.value, source: next.source || null, asOf: next.asOf || null };
  }
  // An unread name is known to be a stock only by its section.
  if (!earningsAnswered(record) || next.reason === 'provider-returned-no-quote') return section === 'stocks' ? { date: null, reason: 'Earnings date unavailable' } : null;
  return { date: null, reason: 'Yahoo Finance lists no next earnings date' };
}

const ETF_PRO_SECTIONS = [[/currenc/i, 'currencies'], [/fixed income/i, 'fixed-income'], [/commodit/i, 'commodities'],
  [/crypto/i, 'crypto'], [/domestic equit/i, 'us-equities'], [/./, 'global-equities']];
const etfProSection = (assetClass) => ETF_PRO_SECTIONS.find(([pattern]) => pattern.test(assetClass || 'Global Equities'))[1];

/** Every security with a published range, whatever its date. A name in two products takes the daily one; ETF Pro is weekly. */
function rangedSecurities({ riskRanges, cryptoQuant, etfPro } = {}) {
  const found = new Map();
  const add = (ticker, product, section) => {
    const symbol = String(ticker).toUpperCase();
    if (found.has(symbol) || !/^[A-Z]{1,5}$/.test(symbol)) return;
    const named = UNIVERSE.published[symbol] || {};
    found.set(symbol, { symbol, section, inverse: named.inverse === true, benchmark: named.benchmark || { label: symbol },
      hedgeye: { own: product ? { product, ticker } : null, trade: named.trade || { source: 'published-trade', ticker: symbol },
        tick: named.tick || { product: 'hedgai-signals', ticker: symbol, inverse: false }, range: named.range || null } });
  };
  const { sections, notSecurities } = UNIVERSE.riskRanges;
  for (const ticker of Object.keys(riskRanges?.ranges || {})) {
    if (!notSecurities.includes(ticker)) add(ticker, 'risk-ranges', sections[ticker] || 'stocks');
  }
  for (const ticker of Object.keys(cryptoQuant?.data?.stocks || {})) add(ticker, 'crypto-quant', 'crypto');
  for (const [ticker, row] of etfPro || []) add(ticker, 'etf-pro', etfProSection(row.assetClass));
  // Last, the funds listed only for the range on what they follow (USO on WTI).
  for (const [symbol, named] of Object.entries(UNIVERSE.published)) {
    if (named.section && riskRanges?.ranges?.[named.range.ticker]) add(symbol, null, named.section);
  }
  return [...found.values()];
}

// The cheapest options against how much the name has been moving come first; a name with no reading comes last.
const byPremium = (a, b) => (a.volatility?.premiumPct ?? Infinity) - (b.volatility?.premiumPct ?? Infinity) || a.symbol.localeCompare(b.symbol);

function buildOptionsBoard({ riskRanges, cryptoQuant, etfPro, hedgai, securityIntelligence, publishedStatements, chains, portfolio, volumeHistory, quotes, earnings, marketDate, asOf = new Date().toISOString() } = {}) {
  const chainBySymbol = new Map((chains?.rows || []).map((row) => [row.symbol, row]));
  const noOptions = [];
  const rows = rangedSecurities({ riskRanges, cryptoQuant, etfPro }).map((item) => {
    const { inverse } = item;
    const trade = tradeReading(item, securityIntelligence, marketDate, publishedStatements);
    const tick = tickReading(item, hedgai);
    const chain = chainBySymbol.get(item.symbol) || null;
    if (chain?.status === 'no-options') {
      noOptions.push(item.symbol);
      return null;
    }
    const price = positive(chain?.underlying?.value);
    const printed = withNewestTrend(ownReading(item, { riskRanges, cryptoQuant, etfPro, price }), securityIntelligence, item.symbol, marketDate);
    // No usable range, or one that is another instrument's: not a name Hedgeye backs.
    if (!printed && item.hedgeye.own) return null;
    const underlying = underlyingReading(item, printed, { riskRanges, quotes, marketDate, asOf });
    // Only a range printed for this session can be traded on (user-specified 2026-12-16): without one there is no card.
    if (printed?.date !== marketDate && !underlying) return null;
    const own = withUnderlyingTrend(printed, underlying);
    // IBKR prices the card; while it sends nothing, the dashboard's quote does. The option figures stay IBKR's alone.
    const backup = price === null ? quotedPrice(quotes?.[item.symbol], printed, { marketDate, asOf }) : null;
    return { symbol: item.symbol, section: item.section, inverse,
      tradable: { symbol: item.symbol, ...(backup?.price ? { price: backup.price, basis: 'quote', asOf: backup.asOf, dataType: null, source: backup.source }
        : { price, basis: chain?.underlying?.basis || null, asOf: chain?.underlying?.asOf || null, dataType: chain?.underlying?.dataType || null }) },
      benchmark: { ...item.benchmark }, own, ...(underlying ? { underlying } : {}),
      // direction is the ETF's read; published is HedgAI's own word on the instrument named in ticker.
      tick: tick ? { direction: tick.direction, published: tick.inverse ? OPPOSITE[tick.direction] : tick.direction,
        date: tick.date, ticker: tick.ticker, status: tick.status, ...(tick.inverse ? { inverse: true } : {}) } : null,
      trade: trade ? { direction: trade.direction, date: trade.date, publishedAt: trade.publishedAt || null,
        source: trade.source || null, ticker: trade.ticker || null, ...(trade.proxy ? { proxy: true } : {}) } : null,
      // What the published Trade means for the security itself.
      proxy: { trade: proxyDirection(trade?.direction, inverse) },
      volatility: volatilityReading(chain?.volatility), volume: shareVolume(item.symbol, volumeHistory?.[item.symbol]),
      earnings: earningsReading(earnings?.[item.symbol], item.section, marketDate), option: optionReading(chain) };
  }).filter(Boolean).sort(byPremium);
  const exampleRow = rows.find((row) => row.symbol === UNIVERSE.example?.symbol);
  return { version: 3, asOf, marketDate: marketDate || null, sections: UNIVERSE.sections, selection: UNIVERSE.option,
    premium: PREMIUM, rows, noOptions: noOptions.sort(), example: equalDollarExample(exampleRow), optionsAsOf: chains?.asOf || null, book: buildOptionsBook(portfolio),
    sources: { riskRanges: riskRanges?.publishedAt || riskRanges?.manifest?.publicationDate || null,
      cryptoQuant: emailPublishedAt(cryptoQuant) || cryptoQuant?.date || null,
      etfPro: [...(etfPro?.values?.() || [])][0]?.asOf || null, hedgai: hedgai?.asOf || null,
      optionChains: chains?.asOf || null } };
}

/** Whether the security, or what it follows, has a range printed for this session; only those names are asked about. */
function hasRangeToday(item, { riskRanges, cryptoQuant, etfPro, marketDate }) {
  const own = ownReading(item, { riskRanges, cryptoQuant, etfPro, price: null });
  return Boolean(own || !item.hedgeye.own) && (own?.date === marketDate || underlyingReading(item, own, { riskRanges, marketDate }) !== null);
}

const tradeTickers = (securities) => [...new Set(securities.flatMap((item) => [item.hedgeye.trade?.ticker, item.hedgeye.trade?.proxy])
  .filter(Boolean))];

// The IBKR sidecar reads at most this many names a request (option_chain.py MAX_SYMBOLS).
const CHAIN_BATCH = 80;

/** One batch at a time, so the read never crowds out the dashboard's own quotes. A failed batch costs only its names. */
async function loadChains(loadOptionChains, symbols) {
  const rows = [];
  let asOf = null;
  let failure = null;
  for (let index = 0; index < symbols.length; index += CHAIN_BATCH) {
    let batch;
    try {
      batch = await loadOptionChains({ symbols: symbols.slice(index, index + CHAIN_BATCH) });
    } catch (error) {
      failure = { message: error.message };
      continue;
    }
    if (batch?.ok !== true) {
      // IBKR is not connected: the next batch would say the same.
      failure = { message: batch?.message || batch?.status || null };
      break;
    }
    rows.push(...(batch.rows || []));
    asOf = batch.asOf || asOf;
  }
  return { ok: rows.length > 0, asOf, rows, message: failure?.message || null };
}

function createOptionsBoardLoader({ loadRiskRanges, loadCryptoQuant, loadEtfPro, loadHedgai, loadSecurityIntelligence,
  loadPublishedStatements, loadOptionChains, loadPortfolio, loadVolumeHistory, loadQuotes, loadEarnings, marketDateFor }) {
  return async function loadOptionsBoard({ now = new Date() } = {}) {
    const marketDate = marketDateFor(now);
    const settle = (load) => Promise.resolve().then(load).then((value) => ({ value }), (error) => ({ error }));
    // An empty read of these two is a failed one: the account always has a net value and ETF Pro always lists ranges.
    const filled = (load, has) => settle(async () => {
      const value = await load();
      if (!has(value)) throw new Error('empty read');
      return value;
    });
    // What Hedgeye covers today decides which names are asked about.
    const [riskRanges, cryptoQuant, etfPro] = await Promise.all([
      settle(() => loadRiskRanges({ now })),
      settle(() => loadCryptoQuant()),
      filled(() => loadEtfPro(), (value) => value?.size > 0),
    ]);
    const published = { riskRanges: riskRanges.value, cryptoQuant: cryptoQuant.value, etfPro: etfPro.value };
    const securities = rangedSecurities(published).filter((item) => hasRangeToday(item, { ...published, marketDate }));
    const chainsRead = settle(() => loadChains(loadOptionChains, securities.map((item) => item.symbol)));
    const [hedgai, securityIntelligence, publishedStatements, chains, optionPositions, volume, quotes, earnings] = await Promise.all([
      settle(() => loadHedgai({ now })),
      settle(() => loadSecurityIntelligence({
        symbols: [...new Set([...tradeTickers(securities), ...securities.map((item) => item.symbol)])], now })),
      settle(() => loadPublishedStatements({ date: marketDate })),
      chainsRead,
      filled(() => loadPortfolio(), (value) => buildOptionsBook(value) !== null),
      filled(() => loadVolumeHistory(securities.map((item) => item.symbol)), (value) => Object.values(value || {}).some((bars) => bars?.length)),
      // Prices for the underlyings whose range stands in, and for any name IBKR did not price.
      filled(async () => {
        const priced = new Set(((await chainsRead).value?.rows || []).filter((row) => positive(row.underlying?.value) !== null).map((row) => row.symbol));
        return loadQuotes([...new Set(securities.flatMap((item) => [item.hedgeye.range?.priceSymbol, priced.has(item.symbol) ? null : item.symbol]).filter(Boolean))]);
      }, (value) => Object.keys(value || {}).length > 0),
      settle(() => loadEarnings(securities.map((item) => item.symbol))),
    ]);
    const board = buildOptionsBoard({ riskRanges: riskRanges.value, cryptoQuant: cryptoQuant.value, etfPro: etfPro.value,
      hedgai: hedgai.value, securityIntelligence: securityIntelligence.value, publishedStatements: publishedStatements.value,
      chains: chains.value, portfolio: optionPositions.value, volumeHistory: volume.value, quotes: quotes.value, earnings: earnings.value, marketDate, asOf: now.toISOString() });
    const chainsReady = !chains.error && chains.value?.ok === true
      && board.rows.some((row) => row.option.terms.some((term) => term.status === 'ready'));
    board.sourceStatus = { ...Object.fromEntries(Object.entries({ riskRanges, cryptoQuant, etfPro, hedgai, securityIntelligence, optionPositions, volume, quotes })
      .map(([key, result]) => [key, result.error ? 'failed' : 'ready'])), optionChains: chainsReady ? 'ready' : 'failed',
      earnings: !earnings.error && securities.every((item) => earningsAnswered(earnings.value?.[item.symbol])) ? 'ready' : 'failed' };
    if (!chainsReady) board.optionsReason = chains.value?.message || chains.value?.status || 'IBKR option chains unavailable';
    return board;
  };
}

module.exports = { buildOptionsBoard, completedVolumeBars, VOLUME_SETTLE_MS, createOptionsBoardLoader, equalDollarExample, optionLeg, putSpread, rangedSecurities, skewReading };
