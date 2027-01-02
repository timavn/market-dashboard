const test = require('node:test');
const assert = require('node:assert/strict');
const UNIVERSE = require('../constants/optionsReviewUniverse.json');
const { buildOptionsBoard, completedVolumeBars, createOptionsBoardLoader, equalDollarExample, optionLeg, putSpread, rangedSecurities, skewReading } = require('./optionsReviewBoard.cjs');

const chain = (symbol, price, strike, call, put, changes = {}) => ({ symbol, status: 'ready', reason: null,
  underlying: { value: price, basis: 'last', asOf: '2026-12-10T18:53:00Z', dataType: 'live' },
  volatility: { asOf: '2026-12-10', impliedVol: 0.105, realizedVol: 0.131, windowDays: 21, premiumPct: -19.847, weekAgoPct: -16.21,
    monthAgoPct: 3.3, quarterAgoPct: 41.26, zScore: -1.8349, observations: 230 },
  terms: [
    { id: 'short', status: 'ready', reason: null, expiry: '2027-01-15', daysToExpiry: 36, monthly: true, strike, realizedVol: 0.129, realizedDays: 25,
      call: { bid: call[0], ask: call[1], impliedVol: call[2], asOf: '2026-12-10T18:54:00Z', dataType: 'live' },
      put: { bid: put[0], ask: put[1], impliedVol: put[2], asOf: '2026-12-10T18:54:00Z', dataType: 'live' } },
    { id: 'mid', status: 'no-options', reason: 'No listed expiry in reach', expiry: null, daysToExpiry: null, monthly: null,
      strike: null, call: null, put: null },
    { id: 'long', status: 'partial', reason: 'IBKR sent no two-sided quote', expiry: '2027-03-19', daysToExpiry: 99, monthly: true, strike, realizedVol: 0.1, realizedDays: 68,
      call: { bid: call[0] * 2, ask: call[1] * 2, impliedVol: call[2] }, put: { bid: null, ask: put[1] * 2, impliedVol: put[2] } },
  ], ...changes });
const inputs = (changes = {}) => ({
  marketDate: '2026-12-10', asOf: '2026-12-10T18:55:00.000Z',
  riskRanges: { publishedAt: '2026-12-10T12:23:00.000Z', ranges: {
    HYG: { lrr: 75.7, hrr: 76.29, trend: 'BEARISH', date: '2026-12-10' }, LQD: { lrr: 102.9, hrr: 104.3, trend: 'BULLISH', date: '2026-12-10' },
    UST30Y: { lrr: 5.18, hrr: 5.34, trend: 'BEARISH', date: '2026-12-10' }, 'EUR/USD': { lrr: 1.07, hrr: 1.088, trend: 'BEARISH', date: '2026-12-10' } } },
  cryptoQuant: { date: '2026-12-10', data: { cryptos: { BTC: { buyTrade: 44007, sellTrade: 50123, trend: 'BEARISH' } },
    stocks: { IBIT: { buyTrade: 23.15, sellTrade: 29.06, trend: 'BEARISH' } } } },
  etfPro: new Map([['TLT', { lrr: 79.8, hrr: 82.28, asOf: '2026-12-06', side: 'Long' }], ['FXE', { lrr: 98, hrr: 101, asOf: '2026-12-06', side: 'Short' }]]),
  securityIntelligence: null,
  volumeHistory: { TLT: [['2026-12-08', 300], ['2026-12-09', 100], ['2026-12-10', 120]].map(([date, volume]) => ({ date, volume, rawClose: 81 })) },
  hedgai: { book: { rows: [{ ticker: 'PFIX', position: 'Short', publicationDate: '2026-12-09', status: 'current' },
    { ticker: 'YCS', position: 'Buy', publicationDate: '2026-12-08' }, { ticker: 'UUP', position: 'Wait', publicationDate: '2026-12-08' }] } },
  chains: { ok: true, asOf: '2026-12-10T18:54:30Z', rows: [chain('TLT', 81.45, 81, [1.38, 1.4, 0.1095], [0.89, 0.91, 0.1095]),
    chain('FXE', 99.35, 99, [0.5, 0.85, 0.0807], [0.4, 0.65, 0.0807]),
    { symbol: 'COIN', status: 'no-options', reason: 'No IBKR option chain', underlying: { value: 8.2, basis: 'last' }, terms: [] }] },
  ...changes });
const rowOf = (board, symbol) => board.rows.find((row) => row.symbol === symbol);

test('every security with a published range is listed, and nothing else', () => {
  const base = inputs();
  const found = rangedSecurities({ riskRanges: { ranges: { ...base.riskRanges.ranges, NVDA: {}, SPX: {}, GLD: {}, UST10Y: {}, 'EUR/USD': {}, BTAL: {}, WTIC: {} } },
    cryptoQuant: base.cryptoQuant, etfPro: new Map([['TLT', { assetClass: 'Domestic Fixed Income' }], ['FXE', { assetClass: 'Foreign Currencies' }],
      ['XLK', { assetClass: 'Domestic Equities' }], ['EWJ', { assetClass: 'International Equities' }], ['SLV', { assetClass: 'Commodities' }],
      ['IBIT', { assetClass: 'Global Equities' }]]) });
  // An index, a currency pair, a yield and a range quoted on futures are not securities with that ticker's options.
  assert.deepEqual(found.map((item) => [item.symbol, item.section, item.hedgeye.own?.product]), [
    ['HYG', 'fixed-income', 'risk-ranges'], ['LQD', 'fixed-income', 'risk-ranges'], ['NVDA', 'stocks', 'risk-ranges'], ['BTAL', 'us-equities', 'risk-ranges'],
    ['IBIT', 'crypto', 'crypto-quant'], ['TLT', 'fixed-income', 'etf-pro'], ['FXE', 'currencies', 'etf-pro'], ['XLK', 'us-equities', 'etf-pro'],
    ['EWJ', 'global-equities', 'etf-pro'], ['SLV', 'commodities', 'etf-pro'],
    // Funds listed for the range on what they follow.
    ['USO', 'commodities', undefined], ['GLD', 'commodities', undefined], ['SPY', 'us-equities', undefined]]);
  const named = Object.fromEntries(found.map((item) => [item.symbol, item]));
  assert.deepEqual([named.TLT.inverse, named.TLT.hedgeye.trade.ticker, named.TLT.hedgeye.tick.ticker], [true, 'UST30Y', 'PFIX']);
  assert.deepEqual([named.XLK.inverse, named.XLK.hedgeye.trade.ticker, named.XLK.hedgeye.tick.ticker], [false, 'XLK', 'XLK']);
  const sections = new Set(UNIVERSE.sections.map((section) => section.id));
  assert.ok(found.every((item) => sections.has(item.section)));
});

test('a name with no listed options is left out and named; the cheapest premium comes first', () => {
  const given = inputs();
  given.cryptoQuant.data.stocks.COIN = { buyTrade: 7, sellTrade: 9, trend: 'BEARISH' };
  given.chains.rows[1].volatility.premiumPct = -30;
  const board = buildOptionsBoard(given);
  assert.deepEqual(board.noOptions, ['COIN']);
  assert.deepEqual(board.rows.map((row) => row.symbol), ['FXE', 'TLT', 'HYG', 'IBIT', 'LQD']);
});

test('the range and Trend are the ones Hedgeye prints on the security, from whichever product prints them', () => {
  const board = buildOptionsBoard(inputs());
  assert.equal(board.version, 3);
  // ETF Pro prints a position: Long is a bullish Trend, Short a bearish one.
  assert.deepEqual(rowOf(board, 'TLT').own, { low: 79.8, high: 82.28, trend: 'BULLISH', date: '2026-12-06', product: 'etf-pro', ticker: 'TLT', position: 'Long',
    trendDate: '2026-12-10', trendProduct: 'risk-ranges', trendVia: 'UST 30Y Yield' });
  assert.equal(rowOf(board, 'FXE').own.trend, 'BEARISH');
  assert.deepEqual(rowOf(board, 'HYG').own, { low: 75.7, high: 76.29, trend: 'BEARISH', date: '2026-12-10', product: 'risk-ranges', ticker: 'HYG' });
  assert.deepEqual([rowOf(board, 'IBIT').own.low, rowOf(board, 'IBIT').own.product], [23.15, 'crypto-quant']);
  assert.equal(board.sources.etfPro, '2026-12-06');
});

test('a newer Portfolio Solutions listing gives the Trend its date; the range keeps its own', () => {
  const listed = (trend) => ({ bySymbol: { TLT: { products: { 'portfolio-solutions': { status: 'available',
    fields: { trend: { value: 'BULLISH', marketDate: '2026-12-10', matchType: 'direct', ...trend } } } } } } });
  const own = (trend) => rowOf(buildOptionsBoard(inputs({ securityIntelligence: listed(trend) })), 'TLT').own;
  assert.deepEqual([own().trend, own().trendDate, own().trendProduct, own().date], ['BULLISH', '2026-12-10', 'portfolio-solutions', '2026-12-06']);
  for (const unusable of [{ marketDate: '2026-12-05' }, { marketDate: '2026-12-11' }, { matchType: 'alias' }, { value: null }]) {
    assert.equal(own(unusable).trendProduct, 'risk-ranges');
  }
});

test('without its own range today a security carries today\'s range on what it follows, in that instrument\'s prices', () => {
  const given = (changes = {}) => {
    const value = inputs({ quotes: { UST30Y: { price: 5.24, timestamp: '2026-12-10T18:50:00Z' }, 'EURUSD=X': { price: 99, timestamp: '2026-12-10T18:50:00Z' } }, ...changes });
    value.riskRanges.ranges.UST30Y = { lrr: 5.18, hrr: 5.34, trend: 'BEARISH', date: '2026-12-10' };
    value.riskRanges.ranges['EUR/USD'] = { lrr: 1.07, hrr: 1.088, trend: 'BEARISH', date: '2026-12-10' };
    return value;
  };
  const board = buildOptionsBoard(given());
  const tlt = rowOf(board, 'TLT');
  assert.deepEqual(tlt.underlying, { ticker: 'UST30Y', label: 'UST 30Y Yield', low: 5.18, high: 5.34, trend: 'BEARISH', date: '2026-12-10', product: 'risk-ranges',
    price: 5.24, priceAsOf: '2026-12-10T18:50:00Z', decimals: 2, unit: '%', inverse: true });
  // A bearish yield is a bullish Trend for the fund; the fund's own old range is left as printed.
  assert.deepEqual([tlt.own.trend, tlt.own.trendDate, tlt.own.trendVia, tlt.own.low, tlt.own.date], ['BULLISH', '2026-12-10', 'UST 30Y Yield', 79.8, '2026-12-06']);
  // A price in another unit is withheld, never placed on the range.
  assert.equal(rowOf(board, 'FXE').underlying.price, null);
  assert.equal(rowOf(board, 'HYG').underlying, undefined);
  // Yesterday's close is a price before the open and an old one after it.
  const close = { quotes: { UST30Y: { price: 5.24, timestamp: '2026-12-09T21:00:00Z' } } };
  assert.equal(rowOf(buildOptionsBoard(given(close)), 'TLT').underlying.price, null);
  assert.equal(rowOf(buildOptionsBoard(given({ ...close, asOf: '2026-12-10T13:00:00Z' })), 'TLT').underlying.price, 5.24);
  // A Trend printed on the fund the same day stands; yesterday's underlying range does not.
  const listed = { bySymbol: { TLT: { products: { 'portfolio-solutions': { status: 'available', fields: { trend: { value: 'BULLISH', marketDate: '2026-12-10', matchType: 'direct' } } } } } } };
  assert.equal(rowOf(buildOptionsBoard(given({ securityIntelligence: listed })), 'TLT').own.trendProduct, 'portfolio-solutions');
  const old = given();
  old.riskRanges.ranges.UST30Y.date = '2026-12-09';
  assert.equal(rowOf(buildOptionsBoard(old), 'TLT'), undefined);
});

test('a name IBKR did not price takes the dashboard quote for its range, never for its options', () => {
  const at = '2026-12-10T21:00:00Z';
  const priced = (quote) => rowOf(buildOptionsBoard(inputs({ chains: null, asOf: '2026-12-10T22:00:00Z', quotes: { HYG: quote } })), 'HYG');
  assert.deepEqual(priced({ price: '76.08', timestamp: at, source: 'yahoo' }).tradable,
    { symbol: 'HYG', price: 76.08, basis: 'quote', asOf: at, dataType: null, source: 'yahoo' });
  assert.equal(priced({ price: 76.08, timestamp: at }).option.terms[0].call, null);
  // Yesterday's price, or one from another instrument, is withheld and the card stays.
  assert.equal(priced({ price: 76.08, timestamp: '2026-12-09T21:00:00Z' }).tradable.price, null);
  assert.equal(priced({ price: 760, timestamp: at }).tradable.price, null);
  // IBKR's own price comes first.
  assert.equal(rowOf(buildOptionsBoard(inputs({ quotes: { TLT: { price: 81, timestamp: at } } })), 'TLT').tradable.price, 81.45);
});

test('a name with no range printed today has no card and is never asked about', async () => {
  const base = inputs();
  base.etfPro.set('XLK', { lrr: 148, hrr: 167, asOf: '2026-12-06', side: 'Short' });
  assert.deepEqual(buildOptionsBoard(base).rows.map((row) => row.symbol).sort(), ['FXE', 'HYG', 'IBIT', 'LQD', 'TLT']);
  const asked = [];
  const board = await createOptionsBoardLoader({ loadRiskRanges: async () => base.riskRanges, loadCryptoQuant: async () => base.cryptoQuant,
    loadEtfPro: async () => base.etfPro, marketDateFor: () => '2026-12-11',
    loadOptionChains: async ({ symbols }) => { asked.push(...symbols); return base.chains; } })({ now: new Date('2026-12-11T10:00:00Z') });
  // Before the morning's Risk Ranges arrive, yesterday's do not stand in.
  assert.deepEqual([board.rows, asked], [[], []]);
});

test('a name its product stopped listing leaves the board, and so does a range from another instrument', () => {
  assert.equal(rowOf(buildOptionsBoard(inputs({ etfPro: new Map() })), 'TLT'), undefined);
  const far = new Map([['TLT', { lrr: 798, hrr: 822, asOf: '2026-12-06', side: 'Long' }]]);
  assert.equal(rowOf(buildOptionsBoard(inputs({ etfPro: far })), 'TLT'), undefined);
});

test('Tick names its HedgAI instrument, read opposite where that fund moves the other way', () => {
  const board = buildOptionsBoard(inputs());
  // PFIX rises with yields: HedgAI's Short on it reads Bullish for TLT, with the published word kept beside it.
  assert.deepEqual(rowOf(board, 'TLT').tick, { direction: 'BULLISH', published: 'BEARISH', date: '2026-12-09', ticker: 'PFIX', status: 'current', inverse: true });
  assert.equal(rowOf(board, 'LQD').tick, null);
});

test('break-even and premium at risk come from the ask; a missing side stays empty', () => {
  const board = buildOptionsBoard(inputs());
  const { option, tradable } = rowOf(board, 'TLT');
  assert.equal(tradable.price, 81.45);
  // Every row carries the three expiries in order: 3 weeks (Trade), in between, 3 months (Trend).
  assert.deepEqual(option.terms.map((term) => [term.id, term.label, term.horizon, term.status, term.expiry]), [
    ['short', '3 weeks', 'Trade', 'ready', '2027-01-15'], ['mid', 'In between', null, 'no-options', null],
    ['long', '3 months', 'Trend', 'partial', '2027-03-19']]);
  const [short, mid, long] = option.terms;
  assert.deepEqual([short.expiry, short.daysToExpiry, short.monthly, short.strike], ['2027-01-15', 36, true, 81]);
  assert.deepEqual([short.call.breakEven, short.call.breakEvenPct, short.call.premium], [82.4, 1.17, 140]);
  assert.deepEqual([short.put.breakEven, short.put.breakEvenPct, short.put.premium], [80.09, -1.67, 91]);
  assert.deepEqual([mid.call, mid.put, mid.reason], [null, null, 'No listed expiry in reach']);
  assert.deepEqual([long.call.premium, long.put.bid, long.put.premium, long.daysToExpiry], [280, null, 182, 99]);
  assert.deepEqual(optionLeg({ bid: 0, ask: null }, 'call', 81, 81.45), { right: 'call', bid: null, ask: null, impliedVol: null,
    impliedVolSource: null, delta: null, breakEven: null, breakEvenPct: null, premium: null, dataType: null, asOf: null, localSymbol: null });
});

test('IVOL premium is implied over realized: cheap at -10% or lower, expensive at +10% or higher', () => {
  const board = buildOptionsBoard(inputs());
  assert.deepEqual(board.premium.cheapAtOrBelow, -10);
  const tlt = rowOf(board, 'TLT');
  assert.deepEqual(tlt.volatility, { asOf: '2026-12-10', impliedVol: 0.105, realizedVol: 0.131, windowDays: 21, premiumPct: -19.8, read: 'cheap',
    weekAgoPct: -16.2, monthAgoPct: 3.3, quarterAgoPct: 41.3, zScore: -1.83, observations: 230 });
  // Each expiry sets its own implied volatility against realized over the trading days it has left.
  const [short, mid, long] = tlt.option.terms;
  assert.deepEqual([short.impliedVol, short.realizedVol, short.realizedDays, short.premiumPct, short.read], [0.1095, 0.129, 25, -15.1, 'cheap']);
  assert.deepEqual([long.premiumPct, long.read], [9.5, 'neutral']);
  assert.deepEqual([mid.impliedVol, mid.realizedVol, mid.premiumPct, mid.read], [null, null, null, null]);
  // No history, no reading: never a zero.
  assert.equal(rowOf(board, 'HYG').volatility, null);
  const rich = inputs();
  rich.chains.rows[0].volatility.premiumPct = 10;
  assert.equal(rowOf(buildOptionsBoard(rich), 'TLT').volatility.read, 'expensive');
  rich.chains.rows[0].volatility.premiumPct = -9.94;
  assert.equal(rowOf(buildOptionsBoard(rich), 'TLT').volatility.read, 'neutral');
});

test('volume sets the latest completed session against the prior one and its averages', () => {
  const board = buildOptionsBoard(inputs());
  assert.deepEqual(rowOf(board, 'TLT').volume, { date: '2026-12-10', volume: 120, d1: 20, d15: -40, d30: -40, d90: -40 });
  assert.equal(rowOf(board, 'HYG').volume, null);
  // After the bell the session counts though its close is not printed yet; during it, it does not.
  const bars = [{ date: '2026-12-09', volume: 100, rawClose: 81 }, { date: '2026-12-10', volume: 100, rawClose: 82 }, { date: '2026-12-11', volume: 50, rawClose: null }];
  const regularSession = { end: Date.parse('2026-12-11T21:00:00Z') / 1000 };
  const read = (fetchedAt) => rowOf(buildOptionsBoard(inputs({ volumeHistory: { TLT: completedVolumeBars({ bars, fetchedAt, regularSession }) } })), 'TLT').volume;
  assert.deepEqual([read('2026-12-11T22:00:00Z').date, read('2026-12-11T22:00:00Z').d1], ['2026-12-11', -50]);
  assert.equal(read('2026-12-11T20:00:00Z').date, '2026-12-10');
});

test('a row without a chain reads unavailable and keeps its research', () => {
  const board = buildOptionsBoard(inputs());
  const hyg = rowOf(board, 'HYG');
  assert.deepEqual([hyg.option.status, hyg.option.reason], ['unavailable', 'IBKR option chains unavailable']);
  assert.deepEqual(hyg.option.terms.map((term) => [term.id, term.status, term.call]), [['short', 'unavailable', null], ['mid', 'unavailable', null], ['long', 'unavailable', null]]);
  assert.equal(hyg.own.trend, 'BEARISH');
});

test('the TLT example spends the same dollars on shares and on calls', () => {
  const { example } = buildOptionsBoard(inputs());
  assert.deepEqual([example.symbol, example.right, example.strike, example.spot, example.ask], ['TLT', 'call', 81, 81.45, 1.4]);
  assert.deepEqual([example.term, example.termLabel, example.expiry, example.daysToExpiry], ['short', '3 weeks', '2027-01-15', 36]);
  assert.deepEqual(example.shares, { count: 100, dollars: 8145, breakEven: 81.45, maxLoss: 8145, short: false });
  assert.deepEqual(example.options, { contracts: 58, dollars: 8120, sharesControlled: 5800, breakEven: 82.4, breakEvenPct: 1.17, maxLoss: 8120 });
  assert.deepEqual([example.impliedMove, example.impliedMovePct], [2.801, 3.44]);
  const [against, flat, breakEven, oneFor] = example.scenarios;
  assert.deepEqual([against.label, against.price, against.options, against.optionsPct, against.oneContract],
    ['1 implied move against', 78.65, -8120, -100, -140]);
  assert.deepEqual([flat.shares, flat.options, flat.oneContract], [0, -5510, -95]);
  assert.deepEqual([breakEven.price, breakEven.shares, breakEven.options, breakEven.oneContract], [82.4, 95, 0, 0]);
  assert.ok(oneFor.options > 10000 && oneFor.shares === 280.1);
});

test('no example without an ask, and a put is weighed against shares sold short', () => {
  const row = rowOf(buildOptionsBoard(inputs()), 'TLT');
  const noAsk = row.option.terms.map((term) => (term.id === 'short' ? { ...term, call: { ...term.call, ask: null } } : term));
  assert.equal(equalDollarExample({ ...row, option: { ...row.option, terms: noAsk } }), null);
  // The example can be pointed at another expiry.
  assert.equal(equalDollarExample(row, { symbol: 'TLT', right: 'call', shares: 100, term: 'long' }).expiry, '2027-03-19');
  const put = equalDollarExample(row, { symbol: 'TLT', right: 'put', shares: 100 });
  assert.equal(put.shares.short, true);
  assert.equal(put.scenarios[0].price > put.spot, true);
  assert.equal(put.scenarios[0].shares < 0, true);
  assert.equal(put.scenarios[3].shares > 0, true);
});

test('the loader reports each input and marks option chains failed when IBKR quoted nothing', async () => {
  const base = inputs();
  const loaders = { loadRiskRanges: async () => base.riskRanges, loadCryptoQuant: async () => base.cryptoQuant,
    loadHedgai: async () => base.hedgai, loadSecurityIntelligence: async () => { throw new Error('down'); },
    loadPublishedStatements: async () => null, loadEtfPro: async () => base.etfPro, loadVolumeHistory: async () => base.volumeHistory,
    loadQuotes: async (symbols) => { assert.deepEqual(symbols.filter((symbol) => !['TLT', 'FXE'].includes(symbol)), ['HYG', 'LQD', 'IBIT', 'UST30Y', 'EURUSD=X']); return { UST30Y: { price: 5.24 } }; },
    loadEarnings: async (symbols) => Object.fromEntries(symbols.map((symbol) => [symbol, { next: { status: 'unavailable', value: null, reason: 'not-a-stock' } }])),
    loadPortfolio: async () => ({ holdings: [], accountSummary: { netLiquidation: 200000 } }), marketDateFor: () => '2026-12-10' };
  const now = new Date('2026-12-10T18:55:00Z');
  const ready = await createOptionsBoardLoader({ ...loaders, loadOptionChains: async ({ symbols }) => {
    assert.deepEqual(symbols, ['HYG', 'LQD', 'IBIT', 'TLT', 'FXE']);
    return base.chains;
  } })({ now });
  assert.deepEqual(ready.sourceStatus, { riskRanges: 'ready', cryptoQuant: 'ready', etfPro: 'ready', hedgai: 'ready', securityIntelligence: 'failed',
    optionPositions: 'ready', volume: 'ready', quotes: 'ready', optionChains: 'ready', earnings: 'ready' });
  assert.deepEqual([ready.book.netLiquidation, ready.book.lines], [200000, []]);
  assert.equal(ready.sources.optionChains, '2026-12-10T18:54:30Z');
  const down = await createOptionsBoardLoader({ ...loaders, loadEtfPro: async () => new Map(), loadPortfolio: async () => ({ empty: true }),
    loadEarnings: async () => ({ HYG: { next: { status: 'unavailable', value: null, reason: 'piece-unavailable' } } }),
    loadOptionChains: async () => ({ ok: false, status: 'disconnected', message: 'IB Gateway is not connected', rows: [] }) })({ now });
  assert.deepEqual([down.sourceStatus.optionChains, down.sourceStatus.earnings], ['failed', 'failed']);
  assert.equal(down.optionsReason, 'IB Gateway is not connected');
  assert.equal(down.example, null);
  assert.deepEqual([down.sourceStatus.etfPro, down.sourceStatus.optionPositions, down.book], ['failed', 'failed', null]);
  assert.equal(rowOf(down, 'HYG').own.trend, 'BEARISH');
});

test('the list is read eighty names at a time, and a failed batch costs only its own names', async () => {
  const base = inputs();
  const tickers = Array.from({ length: 170 }, (_, index) => `A${String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26))}`);
  const asked = [];
  const board = await createOptionsBoardLoader({ loadRiskRanges: async () => base.riskRanges, loadCryptoQuant: async () => null, loadHedgai: async () => null,
    loadSecurityIntelligence: async () => null, loadPublishedStatements: async () => null, loadPortfolio: async () => null, marketDateFor: () => '2026-12-10',
    loadEtfPro: async () => new Map(tickers.map((ticker) => [ticker, { lrr: 80, hrr: 90, asOf: '2026-12-10', side: 'Long' }])),
    loadOptionChains: async ({ symbols }) => {
      asked.push(symbols.length);
      if (asked.length === 2) throw new Error('timed out');
      return { ok: true, asOf: '2026-12-10T18:54:30Z', rows: symbols.map((symbol) => chain(symbol, symbol.length === 3 && symbol.startsWith('A') ? 85 : 76, 85, [1, 1.1, 0.2], [1, 1.1, 0.2])) };
    } })({ now: new Date('2026-12-10T18:55:00Z') });
  assert.deepEqual(asked, [80, 80, 12]);
  assert.equal(board.rows.filter((row) => row.option.status === 'ready').length >= 85, true);
  assert.equal(board.rows.filter((row) => row.option.reason === 'IBKR option chains unavailable').length, 80);
  assert.equal(board.sourceStatus.optionChains, 'ready');
});

test('a fund Hedgeye prints no range on is listed by its underlying\'s range, in that instrument\'s prices', () => {
  const given = inputs();
  given.riskRanges.ranges.WTIC = { lrr: 75.01, hrr: 83.16, trend: 'BEARISH', date: '2026-12-10' };
  given.chains.rows.push(chain('USO', 135.6, 136, [8.3, 8.7, 0.366], [8, 8.35, 0.366]));
  given.quotes = { 'CL=F': { price: '80.46', timestamp: '2026-12-10T18:50:00Z', source: 'yahoo' } };
  const row = rowOf(buildOptionsBoard(given), 'USO');
  assert.deepEqual([row.section, row.underlying.label, row.underlying.low, row.underlying.high, row.underlying.price], ['commodities', 'WTI Crude', 75.01, 83.16, 80.46]);
  assert.deepEqual([row.own.low, row.own.trend, row.own.trendVia], [null, 'BEARISH', 'WTI Crude']);
  assert.equal(row.tradable.price, 135.6);
  given.riskRanges.ranges.WTIC.date = '2026-12-09';
  assert.equal(rowOf(buildOptionsBoard(given), 'USO'), undefined);
});

test('TLT and ZROZ both take the 30-year yield\'s Trade, the opposite way round', () => {
  const given = inputs();
  given.etfPro.set('ZROZ', { lrr: 57, hrr: 60.4, asOf: '2026-12-06', side: 'Long' });
  const found = Object.fromEntries(rangedSecurities(given).map((item) => [item.symbol, item]));
  for (const symbol of ['TLT', 'ZROZ']) {
    assert.deepEqual([found[symbol].inverse, found[symbol].hedgeye.trade.ticker, found[symbol].hedgeye.tick.ticker], [true, 'UST30Y', 'PFIX'], symbol);
  }
});

test('skew is the lower put\'s volatility less the higher call\'s, and needs both', () => {
  const wings = { impliedMove: 41.234 };
  assert.deepEqual(skewReading(wings, { strike: 640, impliedVol: 0.226 }, { strike: 720, impliedVol: 0.151 }),
    { points: 7.5, putVol: 0.226, callVol: 0.151, putStrike: 640, callStrike: 720, impliedMove: 41.23 });
  assert.equal(skewReading(wings, { strike: 640, impliedVol: 0.15 }, { strike: 720, impliedVol: 0.17 }).points, -2);
  assert.equal(skewReading(wings, { strike: 640, impliedVol: null }, { strike: 720, impliedVol: 0.17 }).points, null);
  assert.equal(skewReading(null, undefined, undefined).points, null);
});

test('a put spread buys at the ask and sells at the bid, and says where the put alone does better', () => {
  const put = optionLeg({ bid: 13.8, ask: 14 }, 'put', 680, 681);
  const spread = putSpread(put, 680, { strike: 640, bid: 4, ask: 4.2 }, 681);
  assert.deepEqual(spread, { soldStrike: 640, credit: 4, cost: 10, breakEven: 670, breakEvenPct: -1.62, maxGain: 30, putBetterBelow: 636, savedPct: 29 });
  // At 636 the two are worth the same at expiry; under it the put is ahead.
  const putAt = (price) => Math.max(680 - price, 0) - 14;
  const spreadAt = (price) => Math.max(680 - price, 0) - Math.max(640 - price, 0) - 10;
  assert.equal(putAt(636), spreadAt(636));
  assert.ok(putAt(630) > spreadAt(630) && putAt(650) < spreadAt(650));
  assert.equal(spreadAt(600), spread.maxGain);
  // No bid for the put sold, no ask for the one bought, or a quote that prices the spread at nothing: no spread.
  assert.equal(putSpread(put, 680, { strike: 640, bid: null, ask: 4.2 }, 681), null);
  assert.equal(putSpread(optionLeg({ bid: 13.8, ask: null }, 'put', 680, 681), 680, { strike: 640, bid: 4 }, 681), null);
  assert.equal(putSpread(put, 680, { strike: 640, bid: 15 }, 681), null);
  assert.equal(putSpread(put, 680, { strike: 678, bid: 1 }, 681), null);
  assert.equal(putSpread(put, 680, null, 681), null);
});

test('each expiry carries its skew and put spread; a sidecar without the outer strikes adds neither', () => {
  const plain = inputs();
  const terms = rowOf(buildOptionsBoard(plain), 'TLT').option.terms;
  assert.ok(terms.every((term) => !('skew' in term) && !('putSpread' in term)));
  const tlt = plain.chains.rows.find((row) => row.symbol === 'TLT');
  const read = tlt.terms.find((term) => term.id === 'short');
  read.wings = { impliedMove: 2.14, lowerPut: { strike: read.strike - 2, bid: 0.2, ask: 0.22, impliedVol: 0.12 },
    upperCall: { strike: read.strike + 3, bid: 0.3, ask: 0.32, impliedVol: 0.1 }, reason: null };
  const short = rowOf(buildOptionsBoard(plain), 'TLT').option.terms.find((term) => term.id === 'short');
  assert.equal(short.skew.points, 2);
  assert.equal(short.putSpread.cost, Number((short.put.ask - 0.2).toFixed(4)));
});

test('a stock carries its next earnings date; a fund has none, and a missing date keeps its reason', () => {
  const given = inputs();
  for (const symbol of ['NVDA', 'JPM', 'KO', 'PEP']) given.riskRanges.ranges[symbol] = { lrr: 75, hrr: 77, trend: 'BULLISH', date: '2026-12-10' };
  const next = (value, reason = null) => ({ next: { status: value ? 'available' : 'unavailable', value, reason, source: 'Yahoo Finance', asOf: '2026-12-10T18:50:00Z' } });
  const report = { date: '2027-02-24', endDate: null, session: 'after-close', estimated: true };
  const board = buildOptionsBoard({ ...given, earnings: { NVDA: next(report), JPM: next({ ...report, date: '2026-12-09' }), KO: next(null, 'no-date-published'), HYG: next(null, 'not-a-stock') } });
  assert.deepEqual(rowOf(board, 'NVDA').earnings, { ...report, source: 'Yahoo Finance', asOf: '2026-12-10T18:50:00Z' });
  assert.equal(rowOf(board, 'HYG').earnings, null);
  // A report already out is not the next one.
  for (const symbol of ['JPM', 'KO']) assert.deepEqual(rowOf(board, symbol).earnings, { date: null, reason: 'Yahoo Finance lists no next earnings date' });
  // Not read: a name in Stocks says so; a fund elsewhere is not accused of missing one.
  assert.deepEqual(rowOf(board, 'PEP').earnings, { date: null, reason: 'Earnings date unavailable' });
  assert.equal(rowOf(board, 'TLT').earnings, null);
});
