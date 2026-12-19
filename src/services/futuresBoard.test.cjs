const test = require('node:test');
const assert = require('node:assert/strict');
const CATALOG = require('../constants/futuresCatalog.json');
const { activeContract, buildFuturesBoard, contractCandidates, createFuturesBoardLoader, liveCandidates, priceChanges, rangeSymbols,
  volatilityStats } = require('./futuresBoard.cjs');
const { fetchYahooSparkQuotes } = require('./providers/yahooSparkQuotes.cjs');

const NOW = new Date('2026-12-18T15:00:00Z');
const AT = '2026-12-18T14:50:00.000Z';
const contract = (root) => CATALOG.groups.flatMap((group) => group.contracts).find((item) => item.root === root);
const quote = (mark, volume = 1000, extra = {}) => ({ mark, previousClose: mark, volume, timestamp: AT, ...extra });
/** Weekday bars ending on `last`, each a point above the one before unless `close` says otherwise. */
const bars = (count, { last = '2026-12-17', close = () => 100, range = 2, volume = 1000 } = {}) => {
  const out = [];
  for (let day = new Date(`${last}T00:00:00Z`); out.length < count; day.setUTCDate(day.getUTCDate() - 1)) {
    if (day.getUTCDay() % 6 === 0) continue;
    const value = close(out.length);
    out.push({ date: day.toISOString().slice(0, 10), rawClose: value, rawHigh: value + range / 2, rawLow: value - range / 2, volume });
  }
  return out.reverse();
};
const ranges = (entries) => ({ ranges: Object.fromEntries(Object.entries(entries).map(([ticker, [lrr, hrr, trend]]) =>
  [ticker, { lrr, hrr, trend, date: '2026-12-18' }])), manifest: { publicationDate: '2026-12-18' } });
const row = (board, id) => board.rows.find((item) => item.id === id);

test('every contract has the fields the sheet needs and no root repeats', () => {
  const all = CATALOG.groups.flatMap((group) => group.contracts);
  assert.equal(all.length, 55);
  assert.equal(new Set(all.map((item) => item.root)).size, 55);
  for (const item of all) {
    assert.ok(item.pointValue > 0, item.root);
    assert.match(item.months, /^[FGHJKMNQUVXZ]+$/, item.root);
    assert.ok(Number.isInteger(item.format.digits) || [1, 2, 4, 8].includes(item.format.thirtySeconds), item.root);
    if (item.cftc) assert.match(item.cftc.code, /^[0-9A-Z]{6}$/, item.root);
  }
  assert.ok(rangeSymbols().includes('UST10Y'));
});

test('a crypto micro reads its own contract and the same Hedgeye range as the coin, and says where its history comes from', async () => {
  const micros = { MBT: 0.1, MET: 0.1, MSL: 25, MXP: 2500, MLN: 250, MXL: 12500 };
  for (const [root, pointValue] of Object.entries(micros)) {
    assert.equal(contract(root).pointValue, pointValue, root);
    assert.equal(contract(root).history, 'ibkr', root);
  }
  // Full-size coins read the same source, so a micro and its parent never show two different ATRs.
  for (const root of ['BTC', 'ETH']) assert.equal(contract(root).history, 'ibkr', root);
  const asked = [];
  const none = async () => null;
  const load = createFuturesBoardLoader({
    loadContractQuotes: async () => ({ quotes: { 'METZ26.CME': quote(1490, 25000), 'ETHZ26.CME': quote(1489, 9000), 'MLNZ26.CME': quote(7.785, 92) }, failed: [] }),
    loadHistory: async (symbol, item) => { asked.push([symbol, item.history || 'yahoo']); return { bars: bars(30, { close: () => 1400, range: 100 }) }; },
    loadQuotes: async () => ({ 'ETH-USD': { mark: 1488, timestamp: AT } }), loadRiskRanges: none, loadHedgai: none, loadSecurityIntelligence: none,
    loadCryptoQuant: async () => ({ date: '2026-12-18', data: { cryptos: { ETH: { buyTrade: 1324, sellTrade: 1511, trend: 'BEARISH' } } } }),
    loadPublishedStatements: none, loadAlphaCodeWatch: none, loadVolatility: none, loadCftc: none, marketDateFor: () => '2026-12-18' });
  const board = await load({ now: NOW });
  assert.deepEqual(asked.sort(), [['ETHZ26.CME', 'ibkr'], ['METZ26.CME', 'ibkr'], ['MLNZ26.CME', 'ibkr']]);
  assert.equal(row(board, 'MET').perContract.notional, 149);
  assert.equal(row(board, 'MET').perContract.atr, 10);
  assert.deepEqual(row(board, 'MET').range, row(board, 'ETH').range);
  assert.equal(row(board, 'MET').trend.direction, 'BEARISH');
  // Hedgeye publishes nothing on Chainlink.
  assert.equal(row(board, 'MLN').range, null);
  assert.equal(row(board, 'MLN').setup.side, null);
});

test('delivery months start at the current month and cross the year end', () => {
  assert.deepEqual(contractCandidates(contract('ES'), NOW).map((item) => item.symbol), ['ESZ26.CME', 'ESH27.CME', 'ESM27.CME', 'ESU27.CME']);
  assert.deepEqual(contractCandidates(contract('CL'), NOW).map((item) => item.month), ['Dec 26', 'Jan 27', 'Feb 27', 'Mar 27', 'Apr 27']);
});

test('the month shown is the one with the most volume over three sessions, and an expired month never counts', () => {
  const quotes = { 'ZSF27.CBT': quote(1269, 27000), 'ZSH27.CBT': quote(1266, 33000), 'ZSK27.CBT': quote(1280, 100) };
  const live = liveCandidates(contract('ZS'), quotes, NOW);
  assert.equal(activeContract(live, { 'ZSF27.CBT': bars(5, { volume: 130000 }), 'ZSH27.CBT': bars(5, { volume: 120000 }) }).symbol, 'ZSF27.CBT');
  // Volume so far today only decides when no history could be read.
  assert.equal(activeContract(live, {}).symbol, 'ZSH27.CBT');
  const expired = { 'ESZ26.CME': quote(7200, 900000, { timestamp: '2026-12-15T21:00:00.000Z' }), 'ESH27.CME': quote(7260, 500) };
  assert.deepEqual(liveCandidates(contract('ES'), expired, NOW).map((item) => item.symbol), ['ESH27.CME']);
});

test('changes use the same delivery month: prior close, 15 sessions, then calendar months', () => {
  const history = bars(140, { close: (back) => (back === 14 ? 80 : back < 14 ? 90 : 50) });
  const changes = priceChanges({ mark: 100, previousClose: 90, timestamp: AT }, history);
  assert.equal(Math.round(changes.day * 100) / 100, 11.11);
  assert.equal(changes.d15, 25);
  assert.equal(changes.m1, 100);
  assert.equal(changes.m6, 100);
  // A contract listed four months ago has no six-month change rather than one from its first close.
  assert.equal(priceChanges({ mark: 100, previousClose: 90, timestamp: AT }, bars(80)).m6, null);
});

test('ATR and realized volatility read completed sessions and keep the precision of a small price', () => {
  const yen = bars(40, { close: (back) => 0.0062 + (back % 2) * 0.00001, range: 0.00004 });
  const stats = volatilityStats(yen);
  assert.ok(stats.atr > 0.00003 && stats.atr < 0.00005, String(stats.atr));
  assert.ok(stats.realized > 0);
  assert.equal(volatilityStats(bars(10)).atr, null);
});

test('a setup on a yield is turned to the side of the contract; one on the index is not', () => {
  const { extractPublishedStatements } = require('../utils/publishedResearchSignals.cjs');
  const { buildSecurityIntelligenceV2 } = require('../utils/securityIntelligenceV2.cjs');
  const statements = extractPublishedStatements({ date: '2026-12-18', snapshotType: 'early-look', source: 'gmail-html', publishedAt: '2026-12-18T00:00:00+00:00',
    htmlSource: 'hedgeye-email/messages/2026-12-18/early-look/original.html', article: { feedUrl: 'https://app.hedgeye.com/feed_items/189309', bodyText: [
      '12/18/2026 07:27 AM EST', 'UST 10yr Yield down -3 basis points and already signaling Bearish TRADE and TREND', 'SPX remains Bearish TRADE and TREND'].join('\n') } });
  const securityIntelligence = buildSecurityIntelligenceV2({ symbols: ['UST10Y', 'SPX'], marketDate: '2026-12-18', historyDays: 0, now: NOW,
    publishedTradeReadings: statements.trade.map((reading) => ({ ...reading, sourceProduct: 'early-look', sourceLabel: 'Early Look', qualityStatus: 'validated' })) });
  const build = (extra) => buildFuturesBoard({ now: NOW, marketDate: '2026-12-18',
    quotes: { 'ZNH27.CBT': quote(106.156), UST10Y: { price: '4.99', timestamp: AT }, 'ESH27.CME': quote(7260), '^GSPC': { mark: 7213, timestamp: AT } },
    histories: { 'ZNH27.CBT': bars(30), 'ESH27.CME': bars(30) },
    riskRanges: ranges({ UST10Y: [4.78, 5.02, 'BEARISH'], SPX: [6831, 7253, 'BEARISH'] }), ...extra });
  const board = build({ securityIntelligence });
  // The yield is a Short near the top of its range, which is a Long in the note.
  assert.equal(row(board, 'ZN').setup.side, 'LONG');
  assert.deepEqual(row(board, 'ZN').published, { label: '10Y yield', inverse: true });
  assert.equal(row(board, 'ZN').trade.direction, 'BEARISH');
  assert.equal(row(board, 'ZN').trend.direction, 'BEARISH');
  assert.equal(row(board, 'ES').setup.side, 'SHORT');
  // Without a published Trade there is no setup.
  assert.equal(row(build({}), 'ZN').setup.side, null);
  assert.equal(row(build({}), 'ES').setup.side, null);
});

test('a range on an earlier delivery month is measured on that month and gives no setup across a real gap', () => {
  const inputs = (active) => ({ now: NOW, marketDate: '2026-12-18',
    quotes: { 'NGF27.NYM': quote(3.6, active === 'F' ? 9000 : 100, { previousClose: 3.61 }), 'NGG27.NYM': quote(3.14, active === 'G' ? 9000 : 2000), 'NGH27.NYM': quote(2.9, 300) },
    histories: { 'NGF27.NYM': bars(30, { volume: active === 'F' ? 9000 : 100 }), 'NGG27.NYM': bars(30, { volume: 2500 }) },
    riskRanges: ranges({ NATGAS: [3.42, 4.14, 'BULLISH'] }) });
  const january = row(buildFuturesBoard(inputs('F')), 'NG');
  assert.equal(january.contract.month, 'Jan 27');
  assert.equal(january.published.label, 'Jan contract');
  assert.equal(january.rangePrice.symbol, 'NGF27.NYM');
  const february = row(buildFuturesBoard(inputs('G')), 'NG');
  assert.equal(february.contract.month, 'Feb 27');
  assert.equal(february.published.label, 'Jan contract');
  assert.equal(february.rangePrice.symbol, 'NGF27.NYM');
  assert.equal(february.setup.side, null);
  assert.match(february.setup.reason, /January contract; February is trading/);
});

test('Micro natural gas and Micro Russell read the full-size contract\'s range, at a tenth of its size', () => {
  const months = (root, first) => ({ [`${root}F27.NYM`]: quote(3.6, first, { previousClose: 3.61 }), [`${root}G27.NYM`]: quote(3.14, 2000), [`${root}H27.NYM`]: quote(2.9, 300) });
  const inputs = (first) => ({ now: NOW, marketDate: '2026-12-18', histories: {},
    quotes: { ...months('NG', 9000), ...months('MNG', first), 'RTYH27.CME': quote(2709), 'M2KH27.CME': quote(2709), '^RUT': quote(2687) },
    riskRanges: ranges({ NATGAS: [3.42, 4.14, 'BULLISH'], RUT: [2546, 2707, 'BEARISH'] }) });
  const board = buildFuturesBoard(inputs(9000));
  for (const [micro, full] of [['MNG', 'NG'], ['M2K', 'RTY']]) {
    assert.equal(row(board, micro).perContract.notional * 10, row(board, full).perContract.notional, micro);
    assert.deepEqual(row(board, micro).range, row(board, full).range, micro);
    assert.ok(row(board, micro).position > 0, micro);
    assert.equal(row(board, micro).position, row(board, full).position, micro);
    assert.deepEqual(row(board, micro).published, row(board, full).published, micro);
  }
  assert.equal(row(board, 'MNG').rangePrice.symbol, 'MNGF27.NYM');
  // Once February trades, the micro's range stays on its own January contract and gives no setup.
  const february = row(buildFuturesBoard(inputs(100)), 'MNG');
  assert.equal(february.contract.month, 'Feb 27');
  assert.equal(february.rangePrice.symbol, 'MNGF27.NYM');
  assert.match(february.setup.reason, /January contract; February is trading/);
});

test('a price from another instrument is never placed in a range', () => {
  const board = buildFuturesBoard({ now: NOW, quotes: { 'ESH27.CME': quote(7260), '^GSPC': { mark: 72, timestamp: AT } },
    histories: {}, riskRanges: ranges({ SPX: [6831, 7253, 'BEARISH'] }) });
  assert.equal(row(board, 'ES').position, null);
  assert.equal(row(board, 'ES').rangePrice, null);
});

test('a next month that barely trades, and a contract with nothing loaded, show no reading', () => {
  const board = buildFuturesBoard({ now: NOW, quotes: { 'GCG27.CMX': quote(3650), 'GCJ27.CMX': quote(3680, 50) }, histories: {} });
  assert.equal(row(board, 'GC').next, null);
  assert.equal(row(board, 'GC').perContract.notional, 365000);
  const empty = row(board, 'KC');
  assert.equal(empty.price, null);
  assert.equal(empty.contract, null);
  assert.deepEqual(empty.changes, { day: null, d15: null, m1: null, m3: null, m6: null });
  assert.equal(empty.perContract.notional, null);
  assert.equal(empty.perContract.point, 375);
});

test('the loader keeps the last prices with their own time through a failed read, and names what failed', async () => {
  let fail = false;
  const histories = [];
  const load = createFuturesBoardLoader({
    loadContractQuotes: async () => { if (fail) throw new Error('down'); return { quotes: { 'ESH27.CME': quote(7260) }, failed: [] }; },
    loadHistory: async (symbol) => { histories.push(symbol); return { bars: bars(30) }; },
    loadQuotes: async () => ({}), loadRiskRanges: async () => { throw new Error('no ranges'); }, loadCryptoQuant: async () => null,
    loadHedgai: async () => null, loadSecurityIntelligence: async () => null, loadPublishedStatements: async () => null,
    loadAlphaCodeWatch: () => null, loadVolatility: async () => ({ VIX: { availability: 'available', lastPx: 31.2 } }), loadCftc: async () => null,
    marketDateFor: () => '2026-12-18' });
  const first = await load({ now: NOW });
  assert.equal(first.sourceStatus.riskRanges, 'failed');
  assert.equal(first.sourceStatus.contractQuotes, 'ready');
  assert.equal(row(first, 'ES').volatility.implied.value, 31.2);
  fail = true;
  const second = await load({ now: new Date(NOW.getTime() + 60_000) });
  assert.equal(second.sourceStatus.contractQuotes, 'failed');
  assert.deepEqual(row(second, 'ES').price, { value: 7260, asOf: AT });
  // One history read an hour, only for the months that could be the active one.
  assert.deepEqual(histories, ['ESH27.CME']);
});

test('bulk quotes go twenty at a time, skip unknown symbols and report a failed request', async () => {
  const calls = [];
  const httpClient = { get: async (url, { params }) => {
    const symbols = params.symbols.split(',');
    calls.push(symbols.length);
    if (symbols.includes('S20')) throw new Error('timeout');
    return { data: { spark: { result: symbols.filter((symbol) => symbol !== 'S1').map((symbol) => ({ symbol,
      response: [{ meta: { regularMarketPrice: 10, regularMarketTime: 1797604333, chartPreviousClose: 9, regularMarketVolume: 5 } }] })) } } };
  } };
  const symbols = Array.from({ length: 25 }, (_, index) => `S${index}`);
  const { quotes, failed } = await fetchYahooSparkQuotes({ symbols, httpClient });
  assert.deepEqual(calls, [20, 5]);
  assert.equal(quotes.S1, undefined);
  assert.deepEqual(quotes.S0, { mark: 10, previousClose: 9, volume: 5, timestamp: '2026-12-18T14:32:13.000Z', source: 'yahoo' });
  assert.equal(failed.length, 5);
  await assert.rejects(fetchYahooSparkQuotes({ symbols: ['S20'], httpClient }), /timeout/);
});
