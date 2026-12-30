/**
 * A year of history behind Market Structure's chart readings, for their percentiles.
 *
 * Realized volatility: the chart's "10-Day rVol" is an exponentially weighted standard deviation of SPX daily returns
 * (10-day span, bias-corrected, annualized over 252 days). Rebuilt from closes it matched 61 of the 64 readings printed
 * from 2026-09-14 to 2026-12-29 within 0.02, so a year of it can be ranked. A reading it does not reproduce is not ranked.
 *
 * Gamma: the throttle is Tier1Alpha's own and has no published history. SqueezeMetrics' daily SPX gamma exposure (GEX)
 * is a different measure of the same thing (0.85 rank correlation over those editions), always named as GEX.
 */
const GEX_URL = 'https://squeezemetrics.com/monitor/static/DIX.csv';
const YEAR = 252;
const MIN_YEAR = 200;
const DECAY = 1 - 2 / 11;
const WARMUP = 60;
const MATCH = 0.02;
const MAX_GAP_DAYS = 5;
const CACHE_MS = 60 * 60_000;

/** [{ date, value }] in percent, one per session once the average has settled. */
function realizedSeries(closes = []) {
  const rows = closes.filter((row) => row?.close > 0).sort((left, right) => left.date.localeCompare(right.date));
  let weight = 0; let squares = 0; let mean = 0; let spread = 0;
  const series = [];
  for (let index = 1; index < rows.length; index += 1) {
    const change = rows[index].close / rows[index - 1].close - 1;
    const kept = weight * DECAY;
    weight = kept + 1;
    squares = squares * DECAY * DECAY + 1;
    const from = change - mean;
    mean += from / weight;
    spread = spread * DECAY + from * (change - mean);
    if (index >= WARMUP) series.push({ date: rows[index].date, value: Math.sqrt((spread * weight) / (weight * weight - squares) * 252) * 100 });
  }
  return series;
}

/** Position of the last row on or before `date`, or -1 when there is none recent enough. */
function lastOnOrBefore(series, date) {
  const index = series.findLastIndex((row) => row.date <= date);
  return index >= 0 && Date.parse(date) - Date.parse(series[index].date) <= MAX_GAP_DAYS * 86_400_000 ? index : -1;
}

/** Share of the year before `index` below `value`, 0-100; null on too little history. */
function yearShare(series, index, value) {
  const year = series.slice(Math.max(0, index - YEAR), index);
  return year.length < MIN_YEAR ? null : (year.filter((row) => row.value < value).length / year.length) * 100;
}

/** The printed realized volatility against the year before it. A chart is sometimes dated a session late. */
function realizedYearPercentile(value, chartDate, closes) {
  if (!Number.isFinite(value) || !chartDate) return null;
  const series = realizedSeries(closes);
  const last = lastOnOrBefore(series, chartDate);
  const index = [last, last - 1].find((at) => at >= 0 && Math.abs(series[at].value / value - 1) <= MATCH);
  return index === undefined ? null : yearShare(series, index, value);
}

/** SPX gamma exposure on the chart's session against the year before it. */
function gexYearPercentile(chartDate, gex) {
  if (!chartDate || !gex?.length) return null;
  const index = lastOnOrBefore(gex, chartDate);
  return index < 0 ? null : yearShare(gex, index, gex[index].value);
}

function parseGex(csv) {
  const [header, ...lines] = String(csv || '').trim().split(/\r?\n/);
  const columns = header.split(',');
  const [date, value] = [columns.indexOf('date'), columns.indexOf('gex')];
  if (date < 0 || value < 0) throw new Error('Unexpected GEX file');
  return lines.map((line) => line.split(',')).filter((cells) => /^\d{4}-\d{2}-\d{2}$/.test(cells[date]) && cells[value]?.trim() && Number.isFinite(Number(cells[value])))
    .map((cells) => ({ date: cells[date], value: Number(cells[value]) })).sort((left, right) => left.date.localeCompare(right.date));
}

/** Daily SPX GEX, read at most hourly; a failed read keeps the last one. */
function createGexLoader({ httpClient = require('axios'), clock = Date.now } = {}) {
  let rows = [];
  let at = -Infinity;
  return async () => {
    if (clock() - at < CACHE_MS) return rows;
    at = clock();
    try {
      const response = await httpClient.get(GEX_URL, { timeout: 10_000, responseType: 'text', headers: { 'User-Agent': 'Mozilla/5.0' } });
      rows = parseGex(response.data);
    } catch (error) { console.warn('[market-structure-gex]', error.message); }
    return rows;
  };
}

module.exports = { createGexLoader, gexYearPercentile, parseGex, realizedSeries, realizedYearPercentile };
