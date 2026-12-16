const test = require('node:test');
const assert = require('node:assert/strict');
const UNIVERSE = require('../constants/optionsReviewUniverse.json');
const { buildOptionsBoard, createOptionsBoardLoader, equalDollarExample, optionLeg, optionSymbols } = require('./optionsReviewBoard.cjs');

const chain = (symbol, price, strike, call, put, changes = {}) => ({ symbol, status: 'ready', reason: null,
  underlying: { value: price, basis: 'last', asOf: '2026-12-10T18:53:00Z', dataType: 'live' },
  volatility: { asOf: '2026-12-10', impliedVol: 0.105, realizedVol: 0.131, windowDays: 21, premiumPct: -19.847, weekAgoPct: -16.21,
    monthAgoPct: 3.3, zScore: -1.8349, observations: 230 },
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
    HYG: { lrr: 75.7, hrr: 76.29, trend: 'BEARISH', date: '2026-12-10' }, LQD: { lrr: 102.9, hrr: 104.3, trend: 'BULLISH', date: '2026-12-10' } } },
  cryptoQuant: { date: '2026-12-10', data: { cryptos: { BTC: { buyTrade: 44007, sellTrade: 50123, trend: 'BEARISH' } },
    stocks: { IBIT: { buyTrade: 23.15, sellTrade: 29.06, trend: 'BEARISH' } } } },
  etfPro: new Map([['TLT', { lrr: 79.8, hrr: 82.28, asOf: '2026-12-06', side: 'Long' }], ['FXE', { lrr: 98, hrr: 101, asOf: '2026-12-06', side: 'Short' }]]),
  securityIntelligence: null,
  hedgai: { book: { rows: [{ ticker: 'PFIX', position: 'Short', publicationDate: '2026-12-09', status: 'current' },
    { ticker: 'YCS', position: 'Buy', publicationDate: '2026-12-08' }, { ticker: 'UUP', position: 'Wait', publicationDate: '2026-12-08' }] } },
  chains: { ok: true, asOf: '2026-12-10T18:54:30Z', rows: [chain('TLT', 81.45, 81, [1.38, 1.4, 0.1095], [0.89, 0.91, 0.1095]),
    chain('FXE', 99.35, 99, [0.5, 0.85, 0.0807], [0.4, 0.65, 0.0807]),
    { symbol: 'COIN', status: 'no-options', reason: 'No IBKR option chain', underlying: { value: 8.2, basis: 'last' }, terms: [] }] },
  ...changes });
const rowOf = (board, symbol) => board.rows.find((row) => row.symbol === symbol);

test('the watchlist keeps its asset-class order, three to start and never more than five a class', () => {
  assert.deepEqual(UNIVERSE.sections.map((section) => section.label), ['Currencies', 'Fixed Income', 'Equities', 'Commodities', 'Crypto']);
  assert.deepEqual(optionSymbols(), ['UUP', 'FXE', 'TLT', 'HYG', 'LQD', 'QQQ', 'IWM', 'XLV', 'SLV', 'CPER', 'PALL', 'IBIT', 'ETHA', 'COIN']);
  // Every name carries Hedgeye's range on itself, never on an underlying or a related fund.
  assert.ok(UNIVERSE.underlyings.every((item) => item.hedgeye.own?.ticker === item.symbol));
  for (const section of UNIVERSE.sections) {
    assert.ok(UNIVERSE.underlyings.filter((item) => item.section === section.id).length <= UNIVERSE.maxPerSection);
  }
  assert.deepEqual(UNIVERSE.underlyings.filter((item) => item.inverse).map((item) => item.symbol), ['TLT']);
});

test('the range and Trend are the ones Hedgeye prints on the security, from whichever product prints them', () => {
  const board = buildOptionsBoard(inputs());
  assert.equal(board.version, 3);
  // ETF Pro prints a position: Long is a bullish Trend, Short a bearish one.
  assert.deepEqual(rowOf(board, 'TLT').own, { low: 79.8, high: 82.28, trend: 'BULLISH', date: '2026-12-06', product: 'etf-pro', ticker: 'TLT', position: 'Long' });
  assert.equal(rowOf(board, 'FXE').own.trend, 'BEARISH');
  assert.deepEqual(rowOf(board, 'HYG').own, { low: 75.7, high: 76.29, trend: 'BEARISH', date: '2026-12-10', product: 'risk-ranges', ticker: 'HYG' });
  assert.deepEqual([rowOf(board, 'IBIT').own.low, rowOf(board, 'IBIT').own.product], [23.15, 'crypto-quant']);
  assert.equal(board.sources.etfPro, '2026-12-06');
});

test('a name its product stopped listing has no range, and nothing is estimated in its place', () => {
  assert.equal(rowOf(buildOptionsBoard(inputs({ etfPro: new Map() })), 'TLT').own, null);
  assert.equal(rowOf(buildOptionsBoard(inputs()), 'ETHA').own, null);
  // A range nowhere near the price is another instrument's.
  const far = new Map([['TLT', { lrr: 798, hrr: 822, asOf: '2026-12-06', side: 'Long' }]]);
  assert.equal(rowOf(buildOptionsBoard(inputs({ etfPro: far })), 'TLT').own, null);
});

test('Tick names its HedgAI instrument, read opposite where that fund moves the other way', () => {
  const board = buildOptionsBoard(inputs());
  // PFIX rises with yields: HedgAI's Short on it reads Bullish for TLT, with the published word kept beside it.
  assert.deepEqual(rowOf(board, 'TLT').tick, { direction: 'BULLISH', published: 'BEARISH', date: '2026-12-09', ticker: 'PFIX', status: 'current', inverse: true });
  const { tick } = rowOf(board, 'UUP');
  assert.deepEqual([tick.direction, tick.published, tick.ticker, tick.inverse], ['NEUTRAL', 'NEUTRAL', 'UUP', undefined]);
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
    weekAgoPct: -16.2, monthAgoPct: 3.3, zScore: -1.83, observations: 230 });
  // Each expiry sets its own implied volatility against realized over the trading days it has left.
  const [short, mid, long] = tlt.option.terms;
  assert.deepEqual([short.impliedVol, short.realizedVol, short.realizedDays, short.premiumPct, short.read], [0.1095, 0.129, 25, -15.1, 'cheap']);
  assert.deepEqual([long.premiumPct, long.read], [9.5, 'neutral']);
  assert.deepEqual([mid.impliedVol, mid.realizedVol, mid.premiumPct, mid.read], [null, null, null, null]);
  // No history, no reading: never a zero.
  assert.equal(rowOf(board, 'COIN').volatility, null);
  assert.equal(rowOf(board, 'UUP').volatility, null);
  const rich = inputs();
  rich.chains.rows[0].volatility.premiumPct = 10;
  assert.equal(rowOf(buildOptionsBoard(rich), 'TLT').volatility.read, 'expensive');
  rich.chains.rows[0].volatility.premiumPct = -9.94;
  assert.equal(rowOf(buildOptionsBoard(rich), 'TLT').volatility.read, 'neutral');
});

test('a row without a chain reads unavailable and keeps its research', () => {
  const board = buildOptionsBoard(inputs());
  const hyg = rowOf(board, 'HYG');
  assert.deepEqual([hyg.option.status, hyg.option.reason], ['unavailable', 'IBKR option chains unavailable']);
  assert.deepEqual(hyg.option.terms.map((term) => [term.id, term.status, term.call]), [['short', 'unavailable', null], ['mid', 'unavailable', null], ['long', 'unavailable', null]]);
  assert.equal(hyg.own.trend, 'BEARISH');
  const coin = rowOf(board, 'COIN');
  assert.equal(coin.option.status, 'no-options');
  assert.equal(coin.option.terms.length, 3);
  assert.equal(coin.option.terms[0].call, null);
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
    loadPublishedStatements: async () => null, loadEtfPro: async () => base.etfPro,
    loadPortfolio: async () => ({ holdings: [], accountSummary: { netLiquidation: 200000 } }), marketDateFor: () => '2026-12-10' };
  const now = new Date('2026-12-10T18:55:00Z');
  const ready = await createOptionsBoardLoader({ ...loaders, loadOptionChains: async ({ symbols }) => {
    assert.equal(symbols.length, 14);
    return base.chains;
  } })({ now });
  assert.deepEqual(ready.sourceStatus, { riskRanges: 'ready', cryptoQuant: 'ready', etfPro: 'ready', hedgai: 'ready', securityIntelligence: 'failed',
    optionPositions: 'ready', optionChains: 'ready' });
  assert.deepEqual([ready.book.netLiquidation, ready.book.lines], [200000, []]);
  assert.equal(ready.sources.optionChains, '2026-12-10T18:54:30Z');
  const down = await createOptionsBoardLoader({ ...loaders, loadEtfPro: async () => new Map(), loadPortfolio: async () => ({ empty: true }),
    loadOptionChains: async () => ({ ok: false, status: 'disconnected', message: 'IB Gateway is not connected', rows: [] }) })({ now });
  assert.equal(down.sourceStatus.optionChains, 'failed');
  assert.equal(down.optionsReason, 'IB Gateway is not connected');
  assert.equal(down.example, null);
  assert.deepEqual([down.sourceStatus.etfPro, down.sourceStatus.optionPositions, down.book], ['failed', 'failed', null]);
  assert.equal(rowOf(down, 'HYG').own.trend, 'BEARISH');
});
