'use strict';

// Positioning's Opportunities tab (framework, user-specified 2027-01-01): where each security's 30-day implied
// volatility sits against its own past year, and against what the shares have actually done. Readings only: no
// strategy, no size. The history is the one the IBKR sidecar keeps for the Options Review
// (scripts/ibkr_sidecar/option_volatility.py), so nothing here asks the Gateway for anything.

const fs = require('fs');
const path = require('path');

const REALIZED_SESSIONS = 21;
// A rank over less than a quarter of sessions says little about a year.
const MIN_SESSIONS = 60;
const TRADING_DAYS = 252;

const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const series = rows => (Array.isArray(rows) ? rows.filter(row => Array.isArray(row) && typeof row[0] === 'string' && finite(row[1]) !== null && row[1] > 0) : []);

/** Annualised volatility of the 21 daily log returns ending on each session, by date. */
function realizedByDate(prices) {
  const returns = prices.slice(1).map((row, index) => [row[0], Math.log(row[1] / prices[index][1])]);
  const out = new Map();
  for (let end = REALIZED_SESSIONS; end <= returns.length; end += 1) {
    const window = returns.slice(end - REALIZED_SESSIONS, end).map(row => row[1]);
    const mean = window.reduce((sum, value) => sum + value, 0) / window.length;
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (window.length - 1);
    out.set(returns[end - 1][0], Math.sqrt(variance * TRADING_DAYS));
  }
  return out;
}

/** One security's reading from its stored history; null when it has no implied volatility. */
function opportunityRow(symbol, record) {
  const implied = series(record?.implied);
  if (!implied.length) return null;
  const [asOf, iv] = implied[implied.length - 1];
  const values = implied.map(row => row[1]);
  const enough = values.length >= MIN_SESSIONS;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const realized = realizedByDate(series(record?.prices));
  const premiums = implied.filter(row => realized.has(row[0])).map(row => [row[0], row[1] - realized.get(row[0])]);
  const today = premiums.length && premiums[premiums.length - 1][0] === asOf ? premiums[premiums.length - 1][1] : null;
  let premiumZ = null;
  if (today !== null && premiums.length >= MIN_SESSIONS) {
    const list = premiums.map(row => row[1]);
    const mean = list.reduce((sum, value) => sum + value, 0) / list.length;
    const deviation = Math.sqrt(list.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (list.length - 1));
    premiumZ = deviation > 0 ? (today - mean) / deviation : null;
  }
  return {
    symbol, asOf, sessions: values.length, ivPct: iv * 100,
    ivRank: enough && high > low ? ((iv - low) / (high - low)) * 100 : null,
    ivPercentile: enough ? (values.filter(value => value < iv).length / values.length) * 100 : null,
    realizedPct: realized.has(asOf) ? realized.get(asOf) * 100 : null,
    premiumPts: today === null ? null : today * 100,
    premiumZ,
  };
}

/** Every security with a history, highest rank first; those too new to rank follow, by name. */
function buildOpportunities(history) {
  const rows = Object.entries(history && typeof history === 'object' ? history : {})
    .map(([symbol, record]) => opportunityRow(symbol.toUpperCase(), record)).filter(Boolean);
  rows.sort((left, right) => (right.ivRank ?? -1) - (left.ivRank ?? -1) || left.symbol.localeCompare(right.symbol));
  return { version: 1, asOf: rows.map(row => row.asOf).sort().pop() || null, minSessions: MIN_SESSIONS, rows };
}

const historyPath = () => process.env.OPTION_VOLATILITY_HISTORY_PATH || path.join(process.cwd(), 'data', 'runtime-reference', 'option-volatility-history.json');
function loadOpportunities(file = historyPath()) {
  return buildOpportunities(JSON.parse(fs.readFileSync(file, 'utf8')));
}

module.exports = { MIN_SESSIONS, buildOpportunities, loadOpportunities, opportunityRow, realizedByDate };
