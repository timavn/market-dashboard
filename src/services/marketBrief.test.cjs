const test = require('node:test');
const assert = require('node:assert/strict');
const CATALOG = require('../constants/marketBriefCatalog.json');
const { SECTION_IDS, buildGauge, buildRow, createMarketBriefHandler, createMarketBriefLoader, etfProListing, publishedMarket } = require('./marketBrief.cjs');

const NOW = new Date('2026-12-29T20:30:00Z');
const DAY = '2026-12-29';
const rowSpec = (id) => CATALOG.sections.flatMap((section) => section.groups).flatMap((group) => group.rows).find((row) => row.id === id);
const range = (lrr, hrr, trend, date = DAY) => ({ lrr, hrr, trend, date });
const inputs = (extra = {}) => ({ now: NOW, marketDate: DAY, quotes: {}, own: {}, periods: {}, riskRanges: { ranges: {} }, ...extra });
const tick = (ticker, position, publicationDate = DAY) => ({ book: { rows: [{ ticker, position, publicationDate }] } });

test('the sections run in the order asked for, and no row repeats within one', () => {
  assert.deepEqual(SECTION_IDS, ['usd', 'vol', 'rates', 'eq', 'msr', 'cmd', 'cry']);
  for (const section of CATALOG.sections) {
    const ids = section.groups.flatMap((group) => group.rows).map((row) => row.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const row of section.groups.flatMap((group) => group.rows)) {
      assert.ok(row.quote || row.own || row.spread, row.id);
      if (row.futures || row.market) assert.ok(row.futures === '6S' || row.futures === '6M' || publishedMarket(row), row.id);
    }
  }
});

test('a yield changes in basis points and is placed in its published range', () => {
  const row = buildRow(rowSpec('UST10Y'), inputs({ quotes: { UST10Y: { symbol: 'UST10Y', price: '5.066', changePercent: '0.60', dayChangeBps: 3, monthChangeBps: 12.8 } },
    riskRanges: { ranges: { UST10Y: range(4.84, 5.11, 'BULLISH') } } }));
  assert.equal(row.price.value, 5.066);
  assert.equal(row.changes.d1, 3);
  assert.equal(row.changes.m1, 12.8);
  assert.equal(row.changes.ytd, null);
  assert.equal(row.trend.direction, 'BULLISH');
  assert.ok(Math.abs(row.range.position - 0.837) < 0.001);
});

test('the Canadian dollar reads the way its range is published', () => {
  const row = buildRow(rowSpec('CADUSD'), inputs({ quotes: { USDCAD: { symbol: 'USDCAD', price: '1.4408', changePercent: '1' } },
    riskRanges: { ranges: { 'CAD/USD': range(0.69, 0.699, 'BEARISH') } } }));
  assert.ok(Math.abs(row.price.value - 0.69406) < 0.0001);
  assert.ok(Math.abs(row.changes.d1 + 0.990099) < 0.0001);
  assert.ok(row.range.position > 0 && row.range.position < 1);
});

test('the high-yield Tick follows the fund HedgAI lists, not the other way round', () => {
  const quotes = { own: { HYG: { price: '76.2' } } };
  assert.equal(buildRow(rowSpec('HYG'), inputs({ ...quotes, hedgai: tick('UJB', 'Buy') })).tick.direction, 'BULLISH');
  assert.equal(buildRow(rowSpec('UST10Y'), inputs({ hedgai: tick('UST', 'Buy') })).tick.direction, 'BEARISH');
});

test('a signal more than a calendar month old reads as missing', () => {
  assert.equal(buildRow(rowSpec('XLI'), inputs({ hedgai: tick('XLI', 'Buy', '2026-11-28') })).tick, null);
  assert.equal(buildRow(rowSpec('XLI'), inputs({ hedgai: tick('XLI', 'Buy', '2026-11-29') })).tick.direction, 'BULLISH');
});

test('a missing price, an empty reading and a price on another scale never become a number', () => {
  const empty = buildRow(rowSpec('GC'), inputs());
  assert.equal(empty.price, null);
  assert.deepEqual(Object.values(empty.changes), [null, null, null, null, null]);
  const far = buildRow(rowSpec('GC'), inputs({ quotes: { GC: { symbol: 'GC', price: '355.6' } }, riskRanges: { ranges: { GLD: range(3548, 3699, 'BEARISH') } } }));
  assert.equal(far.range.position, null);
});

test('the long end of the curve is the 30-year less the 10-year', () => {
  const row = buildRow(rowSpec('CURVE_10s30s'), inputs({ quotes: { UST10Y: { symbol: 'UST10Y', price: '5.066', dayChangeBps: 3 }, UST30Y: { symbol: 'UST30Y', price: '5.460', dayChangeBps: 2 } } }));
  assert.ok(Math.abs(row.price.value - 39.4) < 1e-9);
  assert.equal(row.changes.d1, -1);
  assert.equal(row.changes.m1, null);
});

test('a volatility index gives its one-day move and its premium to realized', () => {
  const history = Array.from({ length: 30 }, (_, index) => ({ date: new Date(Date.UTC(2026, 10, 20 + index)).toISOString().slice(0, 10), close: 100 + (index % 2) }));
  const gauge = buildGauge({ key: 'VIX', name: 'VIX', market: 'S&P 500', group: 'equity', history: '^GSPC', riskRange: 'VIX' }, { now: NOW, histories: { '^GSPC': history },
    volatility: { VIX: { availability: 'available', lastPx: 15.55, dayChangePct: 0.78, yearPercentile: 19 } }, riskRanges: { ranges: { VIX: range(14.32, 25.92, 'BULLISH') } } });
  assert.ok(Math.abs(gauge.dayMove - 0.98) < 0.001);
  assert.ok(Math.abs(gauge.premium - (15.55 / gauge.realized - 1) * 100) < 1e-9);
  assert.equal(gauge.range.trend, 'BULLISH');
  assert.equal(buildGauge({ key: 'OVX', group: 'energy' }, { now: NOW, volatility: { OVX: { availability: 'unavailable', lastPx: 40 } } }).level, null);
});

test('an ETF added today is listed before it has a range, and a withheld list reads the last verified one', () => {
  const rows = [{ ticker: 'XLU', call: 'Long', dateAdded: '2026-12-29' }, { ticker: 'UUP', call: 'Long', trendLowEnd: 29.48, trendHighEnd: 29.99, dateAdded: '2026-10-13' }];
  const utilities = buildRow(rowSpec('XLU'), inputs({ quotes: { XLU: { symbol: 'XLU', price: '43.6' } }, etfPro: etfProListing({ available: true, current: true, rows }) }));
  assert.deepEqual(utilities.fund, { ticker: 'XLU', side: 'Long', low: null, high: null, added: '2026-12-29' });
  assert.equal(etfProListing({ available: false, rows, lastKnownGood: { referenceOnly: true, rows: rows.slice(1) } }).size, 1);
  assert.equal(etfProListing({ available: false, rows }).size, 0);
});

const loaders = (calls = {}, extra = {}) => {
  const count = (key, value) => async (args) => { (calls[key] ||= []).push(args); return typeof value === 'function' ? value(args) : value; };
  return { loadRegions: count('regions', {}), loadQuotes: count('quotes', {}), loadPeriodReturns: count('periods', null), loadPriceHistory: count('history', {}),
    loadRiskRanges: count('ranges', { ranges: {} }), loadCryptoQuant: count('cq', null), loadHedgai: count('hedgai', null), loadSecurityIntelligence: count('intel', null),
    loadPublishedStatements: count('statements', null), loadAlphaCodeWatch: count('watch', null), loadVolatility: count('vol', {}), loadUsdCorrelations: count('corr', null),
    loadNowcast: count('nowcast', null), loadCpiConsensus: count('cpi', null), loadCftc: count('cftc', null), loadEtfPro: count('etf', null), loadDaily: count('daily', null),
    loadDayProducts: count('products', []), loadLatestEditions: count('latest', {}), loadStructureHistory: count('sh', []), loadStructureSeries: count('ss', {}),
    publicStructure: (snapshot) => snapshot, marketDateFor: () => DAY, ...extra };
};

test('one section is generated on its own, reading only what it needs', async () => {
  const calls = {};
  const brief = await createMarketBriefLoader(loaders(calls))({ sections: ['cry'], now: NOW });
  assert.deepEqual(Object.keys(brief.sections), ['cry']);
  assert.deepEqual(calls.regions, [['crypto']]);
  assert.equal(calls.vol, undefined);
  assert.equal(calls.nowcast, undefined);
  assert.deepEqual(brief.failed, []);
});

test('a source that fails leaves its readings empty and the rest standing', async () => {
  const warn = console.warn;
  console.warn = () => {};
  const brief = await createMarketBriefLoader(loaders({}, { loadRegions: async () => { throw new Error('down'); }, loadDayProducts: async () => { throw new Error('down'); } }))({ now: NOW });
  console.warn = warn;
  assert.deepEqual(Object.keys(brief.sections), SECTION_IDS);
  assert.deepEqual(brief.failed.sort(), ['products', 'regions']);
  assert.ok(brief.products.every((product) => product.status === 'unread'));
  assert.equal(brief.sections.usd.groups[0].rows[0].price, null);
});

test('before today\'s Market Situation Report is out the last one stands under its own date', async () => {
  const earlier = { snapshotType: 'market-structure', date: '2026-12-28', scrapedAt: '2026-12-28T11:30:24+00:00', gmailMessageId: 'm1',
    data: { signals: [{ id: 'spxGammaExposure', label: 'SPX Gamma Exposure', value: 'Neutral', tone: 'neutral' }], blocks: [{ type: 'paragraph', text: 'Neutral gamma.' }], charts: [] } };
  const brief = await createMarketBriefLoader(loaders({}, { loadLatestEditions: async () => ({ 'market-structure': earlier }) }))({ sections: ['msr'], now: NOW });
  assert.equal(brief.sections.msr.report.date, '2026-12-28');
  assert.deepEqual(brief.sections.msr.report.paragraphs, ['Neutral gamma.']);
  assert.equal(brief.sections.msr.report.signals[0].value, 'Neutral');
});

test('the endpoint refuses an unknown section and shares a request already loading', async () => {
  let loads = 0;
  const handler = createMarketBriefHandler(async ({ sections }) => { loads += 1; await new Promise((resolve) => { setTimeout(resolve, 5); }); return { sections }; });
  const call = async (query) => {
    const res = { code: 200, set() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ query }, res);
    return res;
  };
  assert.equal((await call({ sections: 'usd,nope' })).code, 400);
  const [first, second] = await Promise.all([call({ sections: 'cry,usd' }), call({ sections: 'usd,cry' })]);
  assert.deepEqual(first.body, { sections: ['usd', 'cry'] });
  assert.equal(second.body, first.body);
  assert.equal(loads, 1);
});
