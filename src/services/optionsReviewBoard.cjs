const UNIVERSE = require('../constants/optionsReviewUniverse.json');
const { riskRangeReading, tickReading, tradeReading, emailPublishedAt } = require('./predictionSetupBoard.cjs');
const { buildOptionsBook } = require('./optionsBook.cjs');

// Options Review board: one row per watchlist security. The range and Trend are the ones Hedgeye publishes on that
// security itself (Risk Ranges, Crypto Quant or ETF Pro); Trade comes from its underlying and Tick from HedgAI, each
// naming what it was published on. The option side is IBKR's own quote for one call and one put at each of three
// expiries (about three weeks, about three months, one between), and `book` is what the account holds in options.
// Nothing here sizes, recommends or places a trade.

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

function buildOptionsBoard({ riskRanges, cryptoQuant, etfPro, hedgai, securityIntelligence, publishedStatements, chains, portfolio, marketDate, asOf = new Date().toISOString() } = {}) {
  const chainBySymbol = new Map((chains?.rows || []).map((row) => [row.symbol, row]));
  const perSection = new Map();
  const rows = UNIVERSE.underlyings.filter((item) => {
    const count = perSection.get(item.section) || 0;
    perSection.set(item.section, count + 1);
    return count < UNIVERSE.maxPerSection;
  }).map((item) => {
    const inverse = item.inverse === true;
    const trade = tradeReading(item, securityIntelligence, marketDate, publishedStatements);
    const tick = tickReading(item, hedgai);
    const chain = chainBySymbol.get(item.symbol) || null;
    const price = positive(chain?.underlying?.value);
    return { symbol: item.symbol, section: item.section, inverse,
      tradable: { symbol: item.symbol, price, basis: chain?.underlying?.basis || null,
        asOf: chain?.underlying?.asOf || null, dataType: chain?.underlying?.dataType || null },
      benchmark: { ...item.benchmark }, own: ownReading(item, { riskRanges, cryptoQuant, etfPro, price }),
      // direction is the ETF's read; published is HedgAI's own word on the instrument named in ticker.
      tick: tick ? { direction: tick.direction, published: tick.inverse ? OPPOSITE[tick.direction] : tick.direction,
        date: tick.date, ticker: tick.ticker, status: tick.status, ...(tick.inverse ? { inverse: true } : {}) } : null,
      trade: trade ? { direction: trade.direction, date: trade.date, publishedAt: trade.publishedAt || null,
        source: trade.source || null, ticker: trade.ticker || null, ...(trade.proxy ? { proxy: true } : {}) } : null,
      // What the published Trade means for the security itself.
      proxy: { trade: proxyDirection(trade?.direction, inverse) },
      volatility: volatilityReading(chain?.volatility), option: optionReading(chain) };
  });
  const exampleRow = rows.find((row) => row.symbol === UNIVERSE.example?.symbol);
  return { version: 3, asOf, marketDate: marketDate || null, sections: UNIVERSE.sections, selection: UNIVERSE.option,
    premium: PREMIUM, rows, example: equalDollarExample(exampleRow), optionsAsOf: chains?.asOf || null, book: buildOptionsBook(portfolio),
    sources: { riskRanges: riskRanges?.publishedAt || riskRanges?.manifest?.publicationDate || null,
      cryptoQuant: emailPublishedAt(cryptoQuant) || cryptoQuant?.date || null,
      etfPro: [...(etfPro?.values?.() || [])][0]?.asOf || null, hedgai: hedgai?.asOf || null,
      optionChains: chains?.asOf || null } };
}

const tradeTickers = () => [...new Set(UNIVERSE.underlyings.flatMap((item) => [item.hedgeye.trade?.ticker, item.hedgeye.trade?.proxy])
  .filter(Boolean))];
const optionSymbols = () => UNIVERSE.underlyings.map((item) => item.symbol);

function createOptionsBoardLoader({ loadRiskRanges, loadCryptoQuant, loadEtfPro, loadHedgai, loadSecurityIntelligence,
  loadPublishedStatements, loadOptionChains, loadPortfolio, marketDateFor }) {
  return async function loadOptionsBoard({ now = new Date() } = {}) {
    const marketDate = marketDateFor(now);
    const settle = (load) => Promise.resolve().then(load).then((value) => ({ value }), (error) => ({ error }));
    // An empty read of these two is a failed one: the account always has a net value and ETF Pro always lists ranges.
    const filled = (load, has) => settle(async () => {
      const value = await load();
      if (!has(value)) throw new Error('empty read');
      return value;
    });
    const [riskRanges, cryptoQuant, etfPro, hedgai, securityIntelligence, publishedStatements, chains, optionPositions] = await Promise.all([
      settle(() => loadRiskRanges({ now })),
      settle(() => loadCryptoQuant()),
      filled(() => loadEtfPro(), (value) => value?.size > 0),
      settle(() => loadHedgai({ now })),
      settle(() => loadSecurityIntelligence({ symbols: tradeTickers(), now })),
      settle(() => loadPublishedStatements({ date: marketDate })),
      settle(() => loadOptionChains({ symbols: optionSymbols() })),
      filled(() => loadPortfolio(), (value) => buildOptionsBook(value) !== null),
    ]);
    const board = buildOptionsBoard({ riskRanges: riskRanges.value, cryptoQuant: cryptoQuant.value, etfPro: etfPro.value,
      hedgai: hedgai.value, securityIntelligence: securityIntelligence.value, publishedStatements: publishedStatements.value,
      chains: chains.value, portfolio: optionPositions.value, marketDate, asOf: now.toISOString() });
    const chainsReady = !chains.error && chains.value?.ok === true
      && board.rows.some((row) => row.option.terms.some((term) => term.status === 'ready'));
    board.sourceStatus = { ...Object.fromEntries(Object.entries({ riskRanges, cryptoQuant, etfPro, hedgai, securityIntelligence, optionPositions })
      .map(([key, result]) => [key, result.error ? 'failed' : 'ready'])), optionChains: chainsReady ? 'ready' : 'failed' };
    if (!chainsReady) board.optionsReason = chains.value?.message || chains.value?.status || 'IBKR option chains unavailable';
    return board;
  };
}

module.exports = { buildOptionsBoard, createOptionsBoardLoader, equalDollarExample, optionLeg, optionSymbols, tradeTickers };
