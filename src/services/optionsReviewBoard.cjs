const UNIVERSE = require('../constants/optionsReviewUniverse.json');
const { riskRangeReading, tickReading, tradeReading, priceReading, rangePosition, emailPublishedAt } = require('./predictionSetupBoard.cjs');

// Options Review board: one row per watchlist ETF. The research side is what Hedgeye publishes for the ETF's
// benchmark (Risk Range, Trade, Trend) and HedgAI's Tick on the ETF (or its catalogued HedgAI instrument, named); the option side is IBKR's own quote
// for one call and one put at each of three expiries (about three weeks, about three months, one between). Nothing here sizes, recommends or places a trade.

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
    weekAgoPct: pct(read.weekAgoPct), monthAgoPct: pct(read.monthAgoPct),
    zScore: finite(read.zScore) === null ? null : round(finite(read.zScore), 2), observations: finite(read.observations) };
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
    call, put };
}

function optionReading(chain) {
  const spot = positive(chain?.underlying?.value);
  const byId = new Map((chain?.terms || []).map((term) => [term.id, term]));
  return { status: chain?.status || 'unavailable', reason: chain ? chain.reason || null : 'IBKR option chains unavailable',
    terms: TERMS.map((term) => termReading(term, byId.get(term.id), spot)) };
}

/** The ETF's read of a benchmark reading: the same direction, or the opposite for an inverse ETF. */
const proxyDirection = (direction, inverse) => (direction ? (inverse ? OPPOSITE[direction] : direction) : null);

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

function buildOptionsBoard({ riskRanges, cryptoQuant, hedgai, securityIntelligence, publishedStatements, quotes, chains,
  marketDate, asOf = new Date().toISOString() } = {}) {
  const chainBySymbol = new Map((chains?.rows || []).map((row) => [row.symbol, row]));
  const perSection = new Map();
  const rows = UNIVERSE.underlyings.filter((item) => {
    const count = perSection.get(item.section) || 0;
    perSection.set(item.section, count + 1);
    return count < UNIVERSE.maxPerSection;
  }).map((item) => {
    const inverse = item.inverse === true;
    const range = riskRangeReading(item, { riskRanges, cryptoQuant });
    const quoted = priceReading(item.price.symbol, item.benchmark.label, 'exact', quotes);
    // A price far from its own published range is another instrument: withhold it, as the setup board does.
    const mismatch = quoted && range && (quoted.value < (range.low + range.high) / 4 || quoted.value > (range.low + range.high));
    const benchmarkPrice = mismatch ? null : quoted;
    const trade = tradeReading(item, securityIntelligence, marketDate, publishedStatements);
    const tick = tickReading(item, hedgai);
    const chain = chainBySymbol.get(item.symbol) || null;
    const trend = range?.trend || null;
    return { symbol: item.symbol, section: item.section, inverse,
      tradable: { symbol: item.symbol, price: positive(chain?.underlying?.value), basis: chain?.underlying?.basis || null,
        asOf: chain?.underlying?.asOf || null, dataType: chain?.underlying?.dataType || null },
      benchmark: { ...item.benchmark, price: benchmarkPrice?.value ?? null, priceAsOf: benchmarkPrice?.asOf || null,
        priceSymbol: item.price.symbol, ...(mismatch ? { priceRejected: true } : {}) },
      range: range ? { low: range.low, high: range.high, date: range.date, product: range.product, ticker: range.ticker } : null,
      position: benchmarkPrice && range ? round(rangePosition(benchmarkPrice, range)) : null,
      // direction is the ETF's read; published is HedgAI's own word on the instrument named in ticker.
      tick: tick ? { direction: tick.direction, published: tick.inverse ? OPPOSITE[tick.direction] : tick.direction,
        date: tick.date, ticker: tick.ticker, status: tick.status, ...(tick.inverse ? { inverse: true } : {}) } : null,
      trade: trade ? { direction: trade.direction, date: trade.date, publishedAt: trade.publishedAt || null,
        source: trade.source || null, ticker: trade.ticker || null, ...(trade.proxy ? { proxy: true } : {}) } : null,
      trend: trend ? { direction: trend, date: range.date, product: range.product } : null,
      // What the published Trade and Trend mean for the ETF itself.
      proxy: { trade: proxyDirection(trade?.direction, inverse), trend: proxyDirection(trend, inverse) },
      volatility: volatilityReading(chain?.volatility), option: optionReading(chain) };
  });
  const exampleRow = rows.find((row) => row.symbol === UNIVERSE.example?.symbol);
  return { version: 2, asOf, marketDate: marketDate || null, sections: UNIVERSE.sections, selection: UNIVERSE.option,
    premium: PREMIUM, rows, example: equalDollarExample(exampleRow), optionsAsOf: chains?.asOf || null,
    sources: { riskRanges: riskRanges?.publishedAt || riskRanges?.manifest?.publicationDate || null,
      cryptoQuant: emailPublishedAt(cryptoQuant) || cryptoQuant?.date || null, hedgai: hedgai?.asOf || null,
      optionChains: chains?.asOf || null } };
}

const tradeTickers = () => [...new Set(UNIVERSE.underlyings.flatMap((item) => [item.hedgeye.trade?.ticker, item.hedgeye.trade?.proxy])
  .filter(Boolean))];
const priceSymbols = () => [...new Set(UNIVERSE.underlyings.map((item) => item.price.symbol))];
const optionSymbols = () => UNIVERSE.underlyings.map((item) => item.symbol);

function createOptionsBoardLoader({ loadRiskRanges, loadCryptoQuant, loadHedgai, loadSecurityIntelligence, loadPublishedStatements,
  loadQuotes, loadOptionChains, marketDateFor }) {
  return async function loadOptionsBoard({ now = new Date() } = {}) {
    const marketDate = marketDateFor(now);
    const settle = (load) => Promise.resolve().then(load).then((value) => ({ value }), (error) => ({ error }));
    const [riskRanges, cryptoQuant, hedgai, securityIntelligence, publishedStatements, quotes, chains] = await Promise.all([
      settle(() => loadRiskRanges({ now })),
      settle(() => loadCryptoQuant()),
      settle(() => loadHedgai({ now })),
      settle(() => loadSecurityIntelligence({ symbols: tradeTickers(), now })),
      settle(() => loadPublishedStatements({ date: marketDate })),
      settle(() => loadQuotes(priceSymbols())),
      settle(() => loadOptionChains({ symbols: optionSymbols() })),
    ]);
    const board = buildOptionsBoard({ riskRanges: riskRanges.value, cryptoQuant: cryptoQuant.value, hedgai: hedgai.value,
      securityIntelligence: securityIntelligence.value, publishedStatements: publishedStatements.value, quotes: quotes.value,
      chains: chains.value, marketDate, asOf: now.toISOString() });
    const chainsReady = !chains.error && chains.value?.ok === true
      && board.rows.some((row) => row.option.terms.some((term) => term.status === 'ready'));
    board.sourceStatus = { ...Object.fromEntries(Object.entries({ riskRanges, cryptoQuant, hedgai, securityIntelligence, quotes })
      .map(([key, result]) => [key, result.error ? 'failed' : 'ready'])), optionChains: chainsReady ? 'ready' : 'failed' };
    if (!chainsReady) board.optionsReason = chains.value?.message || chains.value?.status || 'IBKR option chains unavailable';
    return board;
  };
}

module.exports = { buildOptionsBoard, createOptionsBoardLoader, equalDollarExample, optionLeg, optionSymbols, priceSymbols, tradeTickers };
