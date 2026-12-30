'use strict';

const CATALOG = require('../constants/marketBriefCatalog.json');
const FUTURES = require('../constants/futuresCatalog.json');
const UNIVERSE = require('../constants/predictionMarketUniverse.json');
const { alphaCodeBreaks, contractRoll, riskRangeReading, rollContracts, tickReading, tradeReading } = require('./predictionSetupBoard.cjs');
const { realizedVolReading } = require('./predictionExpectedMove.cjs');
const { structuredFindings } = require('./predictionMorningResearch.cjs');
const { calendarMonthsBefore } = require('../utils/marketPeriodReturns.cjs');
const { selectCftcSeriesRow } = require('../utils/cftcSnapshot.cjs');
const { buildBriefResearch, sentAt } = require('./marketBriefResearch.cjs');

// The Brief (The Analyst): the market day in one scroll, a module per section of marketBriefCatalog.json. Every reading
// comes through the readers the Predictive Markets and Futures windows use, so the same market reads the same in each.
// A section can be generated on its own, because the day's products arrive through the morning. Read-only.

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const quotePrice = (quote) => finite(quote?.mark) ?? finite(quote?.price);
const SECTION_IDS = CATALOG.sections.map((section) => section.id);
const sectionOf = (id) => CATALOG.sections.find((section) => section.id === id);
const rowsOf = (section) => section.groups.flatMap((group) => group.rows);
const futuresContract = (root) => FUTURES.groups.flatMap((group) => group.contracts).find((contract) => contract.root === root) || null;

/** What Hedgeye publishes for a row, in the shape the shared readers take. */
function publishedMarket(row) {
  const contract = row.futures ? futuresContract(row.futures) : null;
  const marketId = row.market || contract?.published?.market;
  const market = marketId ? UNIVERSE.markets.find((item) => item.id === marketId) : null;
  const inherited = market || (contract?.published ? { hedgeye: contract.published.hedgeye || {}, price: contract.published.price || null } : null);
  if (inherited) return row.noRange ? { ...inherited, hedgeye: { ...inherited.hedgeye, riskRange: null } } : inherited;
  // A listed security is published under its own ticker by every product.
  const own = row.security ? { riskRange: row.id, trade: row.id, tick: row.id } : row.published;
  if (!own) return null;
  return { price: { symbol: row.security || row.own ? row.id : null }, hedgeye: {
    riskRange: own.riskRange ? { ticker: own.riskRange, product: 'risk-ranges', fit: 'exact' } : null,
    trade: own.trade ? { ticker: own.trade } : null,
    tick: own.tick ? { ticker: own.tick, inverse: false, fit: own.tick === row.id ? 'exact' : 'proxy' } : null } };
}

/** A signal published over a calendar month before the market date reads N/A everywhere (user-specified 2026-12-18). */
function current(reading, marketDate) {
  if (!reading?.date || !marketDate) return reading || null;
  const oldest = new Date(calendarMonthsBefore(Date.parse(`${marketDate}T00:00:00Z`), 1)).toISOString().slice(0, 10);
  return String(reading.date).slice(0, 10) < oldest ? null : reading;
}

/** A published Trend for a security with no Risk Range of its own. */
function securityTrend(securityIntelligence, ticker) {
  const trend = securityIntelligence?.bySymbol?.[ticker]?.decision?.trend;
  return trend?.status === 'available' && ['BULLISH', 'BEARISH', 'NEUTRAL'].includes(trend.value)
    ? { direction: trend.value, date: trend.sourceDate, source: trend.sourceLabel || trend.sourceId } : null;
}

const PERIODS = { d1: ['changePercent', 'dayChangeBps'], d15: ['fifteenDayChangePct', 'fifteenDayChangeBps'],
  m1: ['monthChangePct', 'monthChangeBps'], m3: ['threeMonthChangePct', 'threeMonthChangeBps'], ytd: ['ytdChangePct', 'ytdChangeBps'] };
const inverted = (pct) => (pct === null || pct <= -100 ? null : (100 / (1 + pct / 100)) - 100);

/** Price and changes: percent, or basis points for a yield, spread or curve. */
function quoteReading(row, { quotes, own, periods }) {
  if (row.spread) {
    const [short, long] = row.spread.map((symbol) => quotes[symbol]);
    const [near, far] = [quotePrice(short), quotePrice(long)];
    const gap = (key) => (finite(short?.[key]) === null || finite(long?.[key]) === null ? null : long[key] - short[key]);
    return { price: near === null || far === null ? null : { value: (far - near) * 100, asOf: long.quoteAsOf || long.timestamp || null, source: 'derived' },
      changes: Object.fromEntries(Object.entries(PERIODS).map(([key, [, bps]]) => [key, gap(bps)])) };
  }
  const quote = row.own ? { ...periods?.[row.id], ...own?.[row.id] } : quotes[row.quote];
  const value = quotePrice(quote);
  if (value === null || value <= 0 && row.unit !== 'curve') return { price: null, changes: { d1: null, d15: null, m1: null, m3: null, ytd: null } };
  const change = (key) => finite(quote[PERIODS[key][row.unit ? 1 : 0]]);
  return { price: { value: row.invertQuote ? 1 / value : value, asOf: quote.quoteAsOf || quote.observedAt || quote.timestamp || null,
    source: quote.source || null, ...(quote.availability === 'reference' ? { retained: true } : {}) },
  changes: Object.fromEntries(Object.keys(PERIODS).map((key) => [key, row.invertQuote ? inverted(change(key)) : change(key)])) };
}

function positioningReading(row, cftc) {
  const contract = row.futures ? futuresContract(row.futures) : null;
  const series = contract?.cftc ? selectCftcSeriesRow(cftc, contract.cftc) : null;
  return series ? { z: finite(series.zScore1Y), net: finite(series.latest), reportDate: series.asOf, contract: contract.name,
    cohort: contract.cftc.seriesType === 'disaggregated-managed-money-combined' ? 'Managed money' : 'Non-commercial' } : null;
}

/** One line of a sheet. */
function buildRow(row, inputs) {
  const market = publishedMarket(row);
  const { price, changes } = quoteReading(row, inputs);
  const range = market?.hedgeye?.riskRange ? riskRangeReading(market, inputs) : null;
  const fallbackTrend = row.security && !range ? current(securityTrend(inputs.securityIntelligence, row.id), inputs.marketDate) : null;
  const read = market ? alphaCodeBreaks(inputs.alphaCodeWatch, market.price?.symbol, {
    trade: current(tradeReading(market, inputs.securityIntelligence, inputs.marketDate, inputs.publishedStatements), inputs.marketDate),
    trend: range?.trend || fallbackTrend?.direction || null, trendDate: range?.date || fallbackTrend?.date }) : {};
  // Oil and gas ranges can sit on an earlier delivery month than the one trading.
  const roll = market?.roll && price ? contractRoll(market, range, inputs.own, price.value, { now: inputs.now }) : null;
  const rangePrice = roll ? roll.range.price : price?.value ?? null;
  const comparable = range && rangePrice !== null && rangePrice >= (range.low + range.high) / 4 && rangePrice <= range.low + range.high;
  const tick = market?.hedgeye?.tick ? current(tickReading(market, inputs.hedgai), inputs.marketDate) : null;
  const ticker = row.fund || (row.security ? row.id : null);
  const listing = ticker ? inputs.etfPro?.get(ticker) : null;
  return { id: row.id, name: row.name, sub: row.sub || null, unit: row.unit || 'pct', digits: row.digits ?? null, price, changes,
    tick: tick ? { source: 'HedgAI', ...tick } : null,
    trade: read.trade || null,
    trend: read.trend ? { direction: read.trend, date: range?.date || fallbackTrend?.date || null,
      source: range ? (range.product === 'crypto-quant' ? 'Crypto Quant' : 'Risk Ranges') : fallbackTrend?.source || null } : null,
    ...(read.alphaBreaks ? { alphaBreaks: read.alphaBreaks } : {}),
    range: range ? { low: range.low, high: range.high, date: range.date,
      position: comparable ? (rangePrice - range.low) / (range.high - range.low) : null,
      ...(roll?.mismatch ? { contract: roll.range.month, contractPrice: roll.range.price } : {}) } : null,
    fund: listing ? { ticker, ...listing } : null,
    cftc: positioningReading(row, inputs.cftc) };
}

/** ETF Pro's list as it stands, by ticker. An ETF added since the last full list has no range yet. */
function etfProListing(book) {
  const list = book?.available !== false && book?.current !== false ? book : book?.lastKnownGood?.referenceOnly === true ? book.lastKnownGood : null;
  return new Map((list?.rows || []).filter((row) => row?.ticker && (row.call || row.side)).map((row) => [String(row.ticker).toUpperCase(),
    { side: row.call || row.side, low: finite(row.trendLowEnd), high: finite(row.trendHighEnd), added: row.dateAdded || null }]));
}

const correlationRows = (section, usdCorrelations) => (section.correlations && usdCorrelations?.correlations
  ? { asOf: usdCorrelations.calculationDate || null, rows: section.correlations.map(([key, label]) => {
    const row = usdCorrelations.correlations[key];
    return { key, label, d15: finite(row?.['15D']), d30: finite(row?.['30D']), d90: finite(row?.['90D']), d180: finite(row?.['180D']) };
  }) } : null);

const READABLE = ['available', 'historical', 'reference'];
/** One volatility index: level, changes, year percentile, what it implies for a day, and its premium to realized. */
function buildGauge(gauge, { volatility, histories, riskRanges, now }) {
  const row = volatility?.[gauge.key];
  const level = READABLE.includes(row?.availability) ? finite(row.lastPx) : null;
  const change = (key) => (level === null ? null : finite(row[key]));
  const realized = gauge.history ? realizedVolReading({ asOf: now.toISOString() }, histories?.[gauge.history], gauge.group) : null;
  const days = gauge.group === 'crypto' ? 365 : 252;
  const range = gauge.riskRange ? riskRanges?.ranges?.[gauge.riskRange] : null;
  const [low, high] = [finite(range?.lrr), finite(range?.hrr)];
  return { key: gauge.key, name: gauge.name, market: gauge.market, unit: gauge.group === 'rates' ? 'bp' : '%', level, asOf: row?.asOf || null,
    retained: row?.availability === 'reference',
    changes: { d1: change('dayChangePct'), w1: change('weekChangePct'), d15: change('fifteenDayChangePct'), m1: change('monthChangePct'),
      m3: change('threeMonthChangePct'), ytd: change('ytdChangePct') },
    percentile: change('yearPercentile'), dayMove: level === null || gauge.index ? null : level / Math.sqrt(days),
    realized: realized?.value ?? null, realizedThrough: realized?.through ?? null,
    premium: level !== null && realized?.value > 0 ? (level / realized.value - 1) * 100 : null,
    ...(low !== null && high !== null && low < high ? { range: { low, high, date: range.date || riskRanges?.manifest?.publicationDate || null,
      position: level === null ? null : (level - low) / (high - low), trend: range.trend || null } } : {}) };
}

/** Hedgeye's CPI nowcast for each month it prints, beside the survey consensus. */
function nowcastReading(nowcast, consensus) {
  const forecasts = nowcast?.data?.forecasts?.length ? nowcast.data.forecasts : [];
  const rows = forecasts.map((item) => ({ month: item.forecastMonth, low: finite(item.scenarios?.lower), base: finite(item.scenarios?.base),
    high: finite(item.scenarios?.upper), publishedAt: item.publishedAt || nowcast.publishedAt || null, releaseAt: item.releaseAt || null,
    consensus: finite(consensus?.releases?.find((release) => release?.reportMonth === item.reportMonth)?.consensus) }));
  return rows.length ? { rows } : null;
}

/** The S&P 500's breadth and its leading and lagging sectors. */
function breadthReading(daily) {
  const breadth = daily?.breadth;
  if (!breadth || finite(breadth.advancing) === null) return null;
  const sector = (item) => (item?.name ? { name: item.name, change: finite(item.changePercent) } : null);
  return { asOf: daily.asOf || null, status: daily.quoteStatus || daily.status || null, advancing: finite(breadth.advancing), declining: finite(breadth.declining),
    above50: finite(breadth.above50Pct), above200: finite(breadth.above200Pct), highs: finite(breadth.newHighs), lows: finite(breadth.newLows),
    median: finite(breadth.medianReturn), leading: sector(daily.leadership?.leadingSector), lagging: sector(daily.leadership?.laggingSector) };
}

/** The Market Situation Report as published: its signals, levels with their ranks, words and charts. */
function situationReport(snapshot, { quotes, structureHistory, structureSeries, publicStructure }) {
  if (!snapshot) return null;
  const found = structuredFindings(snapshot, 'market-structure', { structureHistory: structureHistory || [], structureSeries: structureSeries || {} });
  const levels = found.find((item) => item.kind === 'structureLevels') || {};
  const shown = publicStructure(snapshot) || {};
  const pick = (keys) => Object.fromEntries(keys.map((key) => [key, levels[key] ?? null]));
  const spot = quotes.SPX;
  return { date: snapshot.date, publishedAt: sentAt(snapshot), messageId: snapshot.gmailMessageId || snapshot.sourceMessageId || null,
    signals: (snapshot.data?.signals || []).map(({ id, label, value, tone }) => ({ id, label, value, tone })),
    ...pick(['zeroGamma', 'lowerPvBand', 'upperPvBand', 'gammaThrottle', 'gammaThrottleRank', 'gexRank', 'realizedVolatility', 'realizedVolatilityRank']),
    strikes: levels.strikesInPlay || [], price: quotePrice(spot), priceAsOf: spot?.quoteAsOf || spot?.timestamp || null,
    paragraphs: (shown.data?.blocks || []).filter((block) => block.type !== 'chart' && block.type !== 'byline' && block.text).map((block) => block.text),
    charts: (shown.data?.charts || []).map((chart) => ({ id: chart.id, url: chart.contentUrl })) };
}

function buildSection(id, inputs) {
  const section = sectionOf(id);
  const groups = section.groups.map((group) => ({ label: group.label, rows: group.rows.map((row) => buildRow(row, inputs)) }));
  return { id, label: section.label, generatedAt: inputs.now.toISOString(), groups,
    ...(section.correlations ? { correlations: correlationRows(section, inputs.usdCorrelations) } : {}),
    ...(section.gauges ? { gauges: section.gauges.map((gauge) => buildGauge(gauge, inputs)) } : {}),
    ...(id === 'rates' ? { nowcast: nowcastReading(inputs.nowcast, inputs.cpiConsensus) } : {}),
    ...(id === 'eq' ? { breadth: breadthReading(inputs.daily) } : {}),
    ...(id === 'msr' ? { report: situationReport(inputs.structure, inputs) } : {}),
    excerpts: inputs.research.sections[id] || [] };
}

const flatten = (value, into = {}) => {
  if (Array.isArray(value)) value.forEach((item) => flatten(item, into));
  else if (value && typeof value === 'object') {
    if (value.symbol && value.price !== undefined) into[value.symbol] ||= value;
    else Object.values(value).forEach((item) => flatten(item, into));
  }
  return into;
};

function createMarketBriefLoader({ loadRegions, loadQuotes, loadPeriodReturns, loadPriceHistory, loadRiskRanges, loadCryptoQuant, loadHedgai,
  loadSecurityIntelligence, loadPublishedStatements, loadAlphaCodeWatch, loadVolatility, loadUsdCorrelations, loadNowcast, loadCpiConsensus,
  loadCftc, loadEtfPro, loadDaily, loadDayProducts, loadLatestEditions, loadStructureHistory, loadStructureSeries, publicStructure,
  marketDateFor }) {
  const all = CATALOG.sections.flatMap(rowsOf);
  const tradeSymbols = [...new Set(all.flatMap((row) => {
    const trade = publishedMarket(row)?.hedgeye?.trade;
    return [trade?.ticker, trade?.proxy];
  }).filter(Boolean))];

  return async function loadMarketBrief({ sections = SECTION_IDS, now = new Date() } = {}) {
    const marketDate = marketDateFor(now);
    const wanted = sections.map(sectionOf);
    const rows = wanted.flatMap(rowsOf);
    const has = (id) => sections.includes(id);
    const failed = [];
    const settle = (key, load) => Promise.resolve().then(load).catch((error) => {
      failed.push(key);
      console.warn(`[market-brief] ${key}: ${error.message}`);
      return null;
    });
    const regions = [...new Set(wanted.flatMap((section) => section.regions))];
    const ownSymbols = rows.filter((row) => row.own).map((row) => row.id);
    const rolls = rows.map(publishedMarket).filter((market) => market?.roll).flatMap((market) => rollContracts(market, now).map((item) => item.symbol));
    const quoted = [...new Set([...ownSymbols, ...rolls])];
    const histories = has('vol') ? [...new Set(sectionOf('vol').gauges.map((gauge) => gauge.history).filter(Boolean))] : [];
    const readings = {
      regions: () => (regions.length ? loadRegions(regions) : {}),
      own: () => (quoted.length ? loadQuotes(quoted) : {}),
      periods: async () => Object.fromEntries(await Promise.all(ownSymbols.map(async (symbol) => [symbol, await loadPeriodReturns(symbol).catch(() => null)]))),
      riskRanges: () => loadRiskRanges({ now }),
      alphaCodeWatch: () => loadAlphaCodeWatch(),
      cryptoQuant: () => loadCryptoQuant({ now }),
      hedgai: () => loadHedgai({ now }),
      etfPro: () => loadEtfPro(),
      cftc: () => loadCftc(),
      securityIntelligence: () => loadSecurityIntelligence({ symbols: tradeSymbols, now }),
      publishedStatements: () => loadPublishedStatements({ date: marketDate }),
      products: () => loadDayProducts({ marketDate }),
      ...(has('usd') || has('cry') ? { usdCorrelations: () => loadUsdCorrelations() } : {}),
      ...(has('vol') ? { volatility: () => loadVolatility(), histories: () => loadPriceHistory(histories) } : {}),
      ...(has('rates') ? { nowcast: () => loadNowcast(), cpiConsensus: () => loadCpiConsensus() } : {}),
      ...(has('eq') ? { daily: () => loadDaily() } : {}),
    };
    const loaded = Object.fromEntries(await Promise.all(Object.entries(readings).map(async ([key, load]) => [key, await settle(key, load)])));
    const products = loaded.products || [];
    const inputs = { ...loaded, now, marketDate, quotes: flatten(loaded.regions || {}), publicStructure,
      research: buildBriefResearch({ snapshots: products, marketDate, productsRead: !failed.includes('products') }) };
    if (has('msr')) {
      // Before today's report is out, the last one stands, under its own date.
      inputs.structure = products.find((item) => item.snapshotType === 'market-structure')
        || (await settle('structure', () => loadLatestEditions({ products: ['market-structure'] })))?.['market-structure'] || null;
      if (inputs.structure) {
        [inputs.structureHistory, inputs.structureSeries] = await Promise.all([
          settle('structureHistory', () => loadStructureHistory({ before: inputs.structure.date })), settle('structureSeries', () => loadStructureSeries())]);
      }
    }
    return { version: 1, marketDate, generatedAt: now.toISOString(), products: inputs.research.products,
      sections: Object.fromEntries(sections.map((id) => [id, buildSection(id, inputs)])), failed };
  };
}

/** GET /api/analyst/brief?sections=usd,vol. The same request made while one is loading shares it. */
function createMarketBriefHandler(load) {
  const loading = new Map();
  return async (req, res) => {
    const asked = String(req.query?.sections || '').split(',').filter(Boolean);
    if (asked.some((id) => !SECTION_IDS.includes(id))) return res.status(400).json({ error: 'Unknown section' });
    const sections = asked.length ? SECTION_IDS.filter((id) => asked.includes(id)) : SECTION_IDS;
    const key = sections.join(',');
    res.set?.('Cache-Control', 'no-store');
    try {
      if (!loading.has(key)) loading.set(key, load({ sections, now: new Date() }).finally(() => loading.delete(key)));
      return res.json(await loading.get(key));
    } catch (error) {
      console.error('[market-brief]', error.message);
      return res.status(503).json({ error: 'The Brief is unavailable' });
    }
  };
}

module.exports = { SECTION_IDS, buildGauge, buildRow, buildSection, createMarketBriefHandler, createMarketBriefLoader, etfProListing, publishedMarket };
