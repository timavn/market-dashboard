const test = require('node:test');
const assert = require('node:assert/strict');
const UNIVERSE = require('../constants/optionsReviewUniverse.json');
const { buildOptionsBoard, createOptionsBoardLoader, equalDollarExample, optionLeg, optionSymbols, priceSymbols } = require('./optionsReviewBoard.cjs');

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
    UST30Y: { lrr: 5.26, hrr: 5.46, trend: 'BEARISH', date: '2026-12-10' },
    'USD/YEN': { lrr: 159.56, hrr: 162, trend: 'BULLISH', date: '2026-12-10' },
    SPX: { lrr: 7157, hrr: 7457, trend: 'BEARISH', date: '2026-12-10' } } },
  cryptoQuant: { date: '2026-12-10', data: { cryptos: { SOL: { buyTrade: 55, sellTrade: 66, trend: 'BEARISH' } } } },
  hedgai: { book: { rows: [{ ticker: 'PFIX', position: 'Short', publicationDate: '2026-12-09', status: 'current' },
    { ticker: 'YCS', position: 'Buy', publicationDate: '2026-12-08' }, { ticker: 'UUP', position: 'Wait', publicationDate: '2026-12-08' }] } },
  quotes: { UST30Y: { price: 5.301, timestamp: '2026-12-10T18:40:00Z' }, 'JPY=X': { price: 161.2 }, '^GSPC': { price: 81 },
    'SOL-USD': { price: 58.98 } },
  chains: { ok: true, asOf: '2026-12-10T18:54:30Z', rows: [chain('TLT', 81.45, 81, [1.38, 1.4, 0.1095], [0.89, 0.91, 0.1095]),
    chain('FXY', 56.71, 57, [0.5, 0.85, 0.0807], [0.4, 0.65, 0.0807]),
    { symbol: 'BSOL', status: 'no-options', reason: 'No IBKR option chain', underlying: { value: 8.2, basis: 'last' }, terms: [] }] },
  ...changes });
const rowOf = (board, symbol) => board.rows.find((row) => row.symbol === symbol);

test('the watchlist keeps its asset-class order, three to start and never more than five a class', () => {
  assert.deepEqual(UNIVERSE.sections.map((section) => section.label), ['Currencies', 'Fixed Income', 'Equities', 'Commodities', 'Crypto']);
  assert.deepEqual(optionSymbols(), ['UUP', 'FXE', 'FXY', 'IEF', 'TLT', 'HYG', 'SPY', 'QQQ', 'IWM', 'GLD', 'SLV', 'USO', 'IBIT', 'ETHA', 'BSOL']);
  for (const section of UNIVERSE.sections) {
    assert.ok(UNIVERSE.underlyings.filter((item) => item.section === section.id).length <= UNIVERSE.maxPerSection);
  }
  assert.deepEqual(UNIVERSE.underlyings.filter((item) => item.inverse).map((item) => item.symbol), ['FXY', 'IEF', 'TLT']);
  assert.ok(priceSymbols().includes('DX-Y.NYB'));
});

test('an inverse ETF shows the published reading and the opposite read for the ETF; Tick names its HedgAI instrument', () => {
  const tlt = rowOf(buildOptionsBoard(inputs()), 'TLT');
  assert.equal(tlt.inverse, true);
  assert.deepEqual(tlt.benchmark, { label: 'UST 30Y Yield', code: 'UST30Y', decimals: 2, unit: '%', price: 5.301,
    priceAsOf: '2026-12-10T18:40:00Z', priceSymbol: 'UST30Y' });
  assert.deepEqual(tlt.trend, { direction: 'BEARISH', date: '2026-12-10', product: 'risk-ranges' });
  assert.equal(tlt.proxy.trend, 'BULLISH');
  // PFIX rises with yields: HedgAI's Short on it reads Bullish for TLT, with the published word kept beside it.
  assert.deepEqual(tlt.tick, { direction: 'BULLISH', published: 'BEARISH', date: '2026-12-09', ticker: 'PFIX', status: 'current', inverse: true });
  assert.deepEqual(tlt.range, { low: 5.26, high: 5.46, date: '2026-12-10', product: 'risk-ranges', ticker: 'UST30Y' });
  assert.equal(tlt.position, 0.205);
  const fxy = rowOf(buildOptionsBoard(inputs()), 'FXY');
  assert.equal(fxy.trend.direction, 'BULLISH');
  assert.equal(fxy.proxy.trend, 'BEARISH');
  // A reciprocal-currency Tick is never inferred, even with HedgAI's yen instrument in the book.
  assert.equal(fxy.tick, null);
  const uup = rowOf(buildOptionsBoard(inputs()), 'UUP');
  assert.deepEqual([uup.tick.direction, uup.tick.published, uup.tick.ticker, uup.tick.inverse], ['NEUTRAL', 'NEUTRAL', 'UUP', undefined]);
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
  assert.equal(rowOf(board, 'BSOL').volatility, null);
  assert.equal(rowOf(board, 'SPY').volatility, null);
  const rich = inputs();
  rich.chains.rows[0].volatility.premiumPct = 10;
  assert.equal(rowOf(buildOptionsBoard(rich), 'TLT').volatility.read, 'expensive');
  rich.chains.rows[0].volatility.premiumPct = -9.94;
  assert.equal(rowOf(buildOptionsBoard(rich), 'TLT').volatility.read, 'neutral');
});

test('a benchmark price far from its own range is withheld, and a row without a chain reads unavailable', () => {
  const board = buildOptionsBoard(inputs());
  const spy = rowOf(board, 'SPY');
  assert.equal(spy.benchmark.price, null);
  assert.equal(spy.benchmark.priceRejected, true);
  assert.equal(spy.position, null);
  assert.deepEqual([spy.option.status, spy.option.reason], ['unavailable', 'IBKR option chains unavailable']);
  assert.deepEqual(spy.option.terms.map((term) => [term.id, term.status, term.call]), [['short', 'unavailable', null], ['mid', 'unavailable', null], ['long', 'unavailable', null]]);
  const bsol = rowOf(board, 'BSOL');
  assert.equal(bsol.option.status, 'no-options');
  assert.equal(bsol.option.terms.length, 3);
  assert.equal(bsol.option.terms[0].call, null);
  assert.deepEqual(bsol.range, { low: 55, high: 66, date: '2026-12-10', product: 'crypto-quant', ticker: 'SOL' });
  assert.equal(bsol.tick, null);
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
    loadPublishedStatements: async () => null, loadQuotes: async () => base.quotes, marketDateFor: () => '2026-12-10' };
  const now = new Date('2026-12-10T18:55:00Z');
  const ready = await createOptionsBoardLoader({ ...loaders, loadOptionChains: async ({ symbols }) => {
    assert.equal(symbols.length, 15);
    return base.chains;
  } })({ now });
  assert.deepEqual(ready.sourceStatus, { riskRanges: 'ready', cryptoQuant: 'ready', hedgai: 'ready', securityIntelligence: 'failed',
    quotes: 'ready', optionChains: 'ready' });
  assert.equal(ready.sources.optionChains, '2026-12-10T18:54:30Z');
  const down = await createOptionsBoardLoader({ ...loaders,
    loadOptionChains: async () => ({ ok: false, status: 'disconnected', message: 'IB Gateway is not connected', rows: [] }) })({ now });
  assert.equal(down.sourceStatus.optionChains, 'failed');
  assert.equal(down.optionsReason, 'IB Gateway is not connected');
  assert.equal(down.example, null);
  assert.equal(rowOf(down, 'TLT').trend.direction, 'BEARISH');
});
