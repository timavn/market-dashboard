// Rates and Currency readings for the daily market strip, built from the API's own
// `/api/quotes` rows (CNBC's Tradeweb benchmark yields, Yahoo's currency and index quotes).
// Every reading keeps its provider, observation time and session date. A spread, gap or
// ranking is calculated only from readings delivered together; a failed refresh keeps the
// last verified reading whole and marks it retained, never a mixture.

const YIELD = 'yield';
const FX = 'fx';
const INDEX = 'index';
export const MARKET_MACRO_MAX_PAIR_SKEW_MS = 5 * 60_000;
export const MARKET_MACRO_MAX_GROUP_SKEW_MS = 20 * 60_000;

// `inverted` pairs are quoted as currency per dollar, so the currency's move is the opposite of the pair's.
export const MARKET_MACRO_INSTRUMENTS = Object.freeze([
  { id: 'ust2y', symbol: 'UST2Y', ticker: '2Y', name: 'US 2-year Treasury', kind: YIELD },
  { id: 'ust10y', symbol: 'UST10Y', ticker: '10Y', name: 'US 10-year Treasury', kind: YIELD },
  { id: 'ust30y', symbol: 'UST30Y', ticker: '30Y', name: 'US 30-year Treasury', kind: YIELD },
  { id: 'bund10y', symbol: 'BUND10Y', ticker: 'DE', name: 'Germany', kind: YIELD, global: true },
  { id: 'gilt10y', symbol: 'GILT10Y', ticker: 'UK', name: 'United Kingdom', kind: YIELD, global: true },
  { id: 'oat10y', symbol: 'OAT10Y', ticker: 'FR', name: 'France', kind: YIELD, global: true },
  { id: 'btp10y', symbol: 'BTP10Y', ticker: 'IT', name: 'Italy', kind: YIELD, global: true },
  { id: 'jgb10y', symbol: 'JGB10Y', ticker: 'JP', name: 'Japan', kind: YIELD, global: true },
  { id: 'can10y', symbol: 'CAN10Y', ticker: 'CA', name: 'Canada', kind: YIELD, global: true },
  { id: 'move', symbol: '^MOVE', ticker: 'MOVE', name: 'MOVE index', kind: INDEX },
  { id: 'dxy', symbol: 'DXY', ticker: 'DXY', name: 'US Dollar Index', kind: INDEX },
  { id: 'eur', symbol: 'EUR/USD', ticker: 'EUR', name: 'Euro', pair: 'EUR/USD', kind: FX, major: true },
  { id: 'jpy', symbol: 'USD/YEN', ticker: 'JPY', name: 'Japanese yen', pair: 'USD/JPY', kind: FX, major: true, inverted: true },
  { id: 'gbp', symbol: 'GBP/USD', ticker: 'GBP', name: 'British pound', pair: 'GBP/USD', kind: FX, major: true },
  { id: 'chf', symbol: 'CHF=X', ticker: 'CHF', name: 'Swiss franc', pair: 'USD/CHF', kind: FX, major: true, inverted: true },
  { id: 'cad', symbol: 'CAD=X', ticker: 'CAD', name: 'Canadian dollar', pair: 'USD/CAD', kind: FX, major: true, inverted: true },
  { id: 'aud', symbol: 'AUDUSD=X', ticker: 'AUD', name: 'Australian dollar', pair: 'AUD/USD', kind: FX, major: true },
  { id: 'cnh', symbol: 'CNH=X', ticker: 'CNH', name: 'Chinese yuan', pair: 'USD/CNH', kind: FX, inverted: true },
  { id: 'mxn', symbol: 'MXN=X', ticker: 'MXN', name: 'Mexican peso', pair: 'USD/MXN', kind: FX, inverted: true },
  { id: 'brl', symbol: 'BRL=X', ticker: 'BRL', name: 'Brazilian real', pair: 'USD/BRL', kind: FX, inverted: true },
]);
export const MARKET_MACRO_SYMBOLS = MARKET_MACRO_INSTRUMENTS.map(row => row.symbol);
export const MARKET_MACRO_CURVES = Object.freeze([
  { id: '2s10s', label: '2s10s', short: 'ust2y', long: 'ust10y' },
  { id: '10s30s', label: '10s30s', short: 'ust10y', long: 'ust30y' },
  { id: '2s30s', label: '2s30s', short: 'ust2y', long: 'ust30y' },
]);
const MAJORS = MARKET_MACRO_INSTRUMENTS.filter(row => row.major);
const GLOBAL = MARKET_MACRO_INSTRUMENTS.filter(row => row.global);
const SOURCES = { cnbc: 'CNBC · Tradeweb', yahoo: 'Yahoo Finance' };
const FUTURE_TOLERANCE_MS = 5_000;

const finite = value => typeof value === 'number' && Number.isFinite(value);
const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) ? Number(value) : null;
const easternDate = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(ms);
const oldest = rows => rows.map(row => row.asOf).sort()[0];
const together = (rows, maxSkewMs) => rows.length > 0 && rows.every(row => row && !row.retained)
  && Math.max(...rows.map(row => Date.parse(row.asOf))) - Math.min(...rows.map(row => Date.parse(row.asOf))) <= maxSkewMs;

function verifiedQuote(definition, quote, now) {
  const observation = quote?.observation;
  const source = SOURCES[observation?.source];
  const value = numeric(quote?.price);
  const change = numeric(quote?.change);
  const changePercent = numeric(quote?.changePercent);
  const observed = Date.parse(observation?.observedAt);
  const expires = Date.parse(observation?.expiresAt);
  // Only a same-day delayed or live observation qualifies; dated history (FRED and the like) does not.
  if (!source || observation.valid !== true || !['delayed', 'realtime', 'live'].includes(observation.dataType)
    || quote.error || value == null || value <= 0 || change == null || changePercent == null
    || !Number.isFinite(observed) || observed > now + FUTURE_TOLERANCE_MS
    || !Number.isFinite(expires) || expires <= now) return null;
  const currencyChange = definition.inverted ? (1 / (1 + changePercent / 100) - 1) * 100 : changePercent;
  return {
    id: definition.id, ticker: definition.ticker, name: definition.name, kind: definition.kind, pair: definition.pair || '',
    value, change, changePercent: definition.kind === FX ? currencyChange : changePercent,
    changeBp: definition.kind === YIELD ? change * 100 : null,
    asOf: new Date(observed).toISOString(), expiresAt: new Date(expires).toISOString(),
    marketDate: /^\d{4}-\d{2}-\d{2}$/.test(quote.sessionDate || '') ? quote.sessionDate : easternDate(observed),
    status: 'delayed', source,
    sourceUrl: observation.source === 'cnbc'
      ? `https://www.cnbc.com/quotes/${encodeURIComponent(quote.sourceSeriesId || definition.symbol)}`
      : `https://finance.yahoo.com/quote/${encodeURIComponent(quote.providerSymbol || definition.symbol)}`,
  };
}

// A steeper curve has a wider long-minus-short spread. "Bear" means yields are rising, "bull" falling.
export function curveMove(shortBp, longBp) {
  if (!finite(shortBp) || !finite(longBp)) return '';
  const spread = longBp - shortBp;
  const direction = shortBp + longBp > 0 ? 'Bear' : shortBp + longBp < 0 ? 'Bull' : '';
  if (Math.abs(spread) < 0.05) return direction ? `${direction} parallel shift` : 'Unchanged';
  return `${direction || 'Twist'} ${spread > 0 ? 'steepener' : 'flattener'}`;
}

export function buildMarketMacro(quotes, now = Date.now()) {
  if (!quotes || typeof quotes !== 'object') return null;
  const rows = {};
  for (const definition of MARKET_MACRO_INSTRUMENTS) {
    const row = verifiedQuote(definition, quotes[definition.symbol], now);
    if (row) rows[definition.id] = row;
  }
  if (!Object.keys(rows).length) return null;
  const curves = {};
  for (const definition of MARKET_MACRO_CURVES) {
    const legs = [rows[definition.short], rows[definition.long]];
    if (!together(legs, MARKET_MACRO_MAX_PAIR_SKEW_MS) || legs[0].marketDate !== legs[1].marketDate) continue;
    curves[definition.id] = {
      id: definition.id, label: definition.label, short: legs[0], long: legs[1],
      levelBp: (legs[1].value - legs[0].value) * 100, changeBp: legs[1].changeBp - legs[0].changeBp,
      move: curveMove(legs[0].changeBp, legs[1].changeBp),
      asOf: oldest(legs), expiresAt: legs.map(row => row.expiresAt).sort()[0], marketDate: legs[0].marketDate,
      status: 'delayed', source: legs[0].source, sourceUrl: legs[1].sourceUrl,
    };
  }
  const gaps = {};
  for (const definition of GLOBAL) {
    const legs = [rows.ust10y, rows[definition.id]];
    if (!legs.every(Boolean)) continue;
    // A level gap between two markets' latest benchmark yields; their sessions close at different times.
    gaps[definition.id] = { id: definition.id, gapBp: (legs[0].value - legs[1].value) * 100, asOf: oldest(legs) };
  }
  const majorRows = MAJORS.map(definition => rows[definition.id]);
  // One ranking, one session: six readings close together that straddle a date change are not ranked.
  const majors = together(majorRows, MARKET_MACRO_MAX_GROUP_SKEW_MS) && majorRows.every(row => row.marketDate === majorRows[0].marketDate) ? {
    ranked: [...majorRows].sort((left, right) => right.changePercent - left.changePercent || left.ticker.localeCompare(right.ticker)),
    up: majorRows.filter(row => row.changePercent > 0).length, down: majorRows.filter(row => row.changePercent < 0).length,
    total: majorRows.length, asOf: oldest(majorRows), marketDate: majorRows[0].marketDate, status: 'delayed', source: majorRows[0].source,
    sourceUrl: majorRows[0].sourceUrl, expiresAt: majorRows.map(row => row.expiresAt).sort()[0],
  } : null;
  return { schemaVersion: 1, asOf: oldest(Object.values(rows)), rows, curves, gaps, majors };
}

const retain = value => value ? { ...value, retained: true } : value;
const retainRow = row => row ? { ...row, retained: true } : row;

// Keeps each last verified reading when a refresh does not deliver it. A retained spread, gap or
// ranking is the earlier calculation as a whole, with its own legs.
export function mergeMarketMacro(previous, incoming) {
  if (!incoming) return retainMarketMacro(previous);
  if (!previous) return incoming;
  // A reading that arrives older than the one held (a late reply, a provider serving an earlier observation)
  // never replaces it.
  const older = (before, after) => Date.parse(after?.asOf) < Date.parse(before?.asOf);
  const keep = (before = {}, after = {}, mark) => ({
    ...Object.fromEntries(Object.entries(before).map(([id, value]) => [id, mark(value)])),
    ...Object.fromEntries(Object.entries(after).filter(([id, value]) => !older(before[id], value))),
  });
  const heldMajors = previous.majors ? { ...retain(previous.majors), ranked: previous.majors.ranked.map(retainRow) } : null;
  return {
    schemaVersion: 1, asOf: incoming.asOf,
    rows: keep(previous.rows, incoming.rows, retainRow),
    curves: keep(previous.curves, incoming.curves, curve => ({ ...retain(curve), short: retainRow(curve.short), long: retainRow(curve.long) })),
    gaps: keep(previous.gaps, incoming.gaps, retain),
    majors: incoming.majors && !older(previous.majors, incoming.majors) ? incoming.majors : heldMajors,
  };
}

export function retainMarketMacro(snapshot) {
  return snapshot ? mergeMarketMacro(snapshot, { schemaVersion: 1, asOf: snapshot.asOf, rows: {}, curves: {}, gaps: {}, majors: null }) : null;
}

const validRow = (row, now) => row && typeof row.id === 'string' && finite(row.value) && finite(row.changePercent)
  && typeof row.source === 'string' && /^https:\/\//.test(row.sourceUrl || '')
  && Number.isFinite(Date.parse(row.asOf)) && Date.parse(row.asOf) <= now + FUTURE_TOLERANCE_MS;

// A stored snapshot is evidence from an earlier page load: everything in it is a retained reading.
export function restoreMarketMacro(value, now = Date.now()) {
  if (value?.schemaVersion !== 1 || !value.rows || typeof value.rows !== 'object') return null;
  const rows = Object.fromEntries(Object.entries(value.rows).filter(([, row]) => validRow(row, now)));
  if (!Object.keys(rows).length) return null;
  const curves = Object.fromEntries(Object.entries(value.curves || {})
    .filter(([, curve]) => finite(curve?.levelBp) && finite(curve?.changeBp) && validRow(curve.short, now) && validRow(curve.long, now)));
  // A gap is kept only for a market this page knows, with both of its yields among the restored rows.
  const gaps = Object.fromEntries(Object.entries(value.gaps || {})
    .filter(([id, gap]) => finite(gap?.gapBp) && GLOBAL.some(definition => definition.id === id) && rows.ust10y && rows[id]));
  // A ranking is the six majors, each once.
  const majors = Array.isArray(value.majors?.ranked) && value.majors.ranked.length === MAJORS.length
    && value.majors.ranked.every(row => validRow(row, now))
    && MAJORS.every(definition => value.majors.ranked.filter(row => row.id === definition.id).length === 1)
    && Number.isFinite(Date.parse(value.majors.asOf)) ? value.majors : null;
  return retainMarketMacro({ schemaVersion: 1, asOf: value.asOf, rows, curves, gaps, majors });
}
