'use strict';

// The account's open options for the Options Review side panels: each position's expiry, strike, cost and mark as IBKR
// reports them, as shares of net liquidation value. Read-only: it states what is held and never places or sizes a trade.

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));
const total = (lines, key) => (lines.some((line) => line[key] === null) ? null : round(lines.reduce((sum, line) => sum + line[key], 0)));

/** "QQQ   270129P00655000" (the OCC symbol) as its parts, or null. */
function parseOptionSymbol(value) {
  const match = /^([A-Z0-9.]{1,6})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(String(value || '').trim().toUpperCase());
  if (!match) return null;
  const [, symbol, year, month, day, right, strike] = match;
  return { symbol, expiry: `20${year}-${month}-${day}`, right: right === 'C' ? 'call' : 'put', strike: Number(strike) / 1000 };
}

function optionLine(holding, netLiquidation) {
  const contract = parseOptionSymbol(holding.description);
  const contracts = finite(holding.quantity);
  if (!contract || !contracts) return null;
  const cost = finite(holding.costBasis);
  const avgCost = finite(holding.avgCost);
  // A bought call or sold put gains as the underlying rises; a bought put or sold call gains as it falls.
  const direction = (contract.right === 'call') === (contracts > 0) ? 'LONG' : 'SHORT';
  return { ...contract, contracts, direction,
    // IBKR carries an option's average cost per contract; the panel quotes per share, as options trade.
    avg: avgCost === null ? null : round(Math.abs(avgCost) / 100), mark: finite(holding.price), priceState: holding.priceState || null,
    cost: cost === null ? null : round(Math.abs(cost)), value: round(finite(holding.marketValue)), pnl: round(finite(holding.gainLoss)),
    pct: cost === null || !netLiquidation ? null : round((Math.abs(cost) / netLiquidation) * 100) };
}

/** Null without a portfolio. A held option whose contract cannot be read is counted in `unread`, never dropped silently. */
function buildOptionsBook(portfolio) {
  if (!portfolio || portfolio.empty || !Array.isArray(portfolio.holdings)) return null;
  const account = portfolio.accountSummary || {};
  const netLiquidation = finite(account.netLiquidation);
  const held = portfolio.holdings.filter((item) => item.secType === 'OPT' && finite(item.quantity));
  const lines = held.map((item) => optionLine(item, netLiquidation)).filter(Boolean)
    .sort((left, right) => left.expiry.localeCompare(right.expiry) || left.symbol.localeCompare(right.symbol) || left.strike - right.strike);
  return { asOf: portfolio.fetchedAt || portfolio.lastUpdated || null, netLiquidation, availableFunds: finite(account.availableFunds), lines,
    unread: held.length - lines.length,
    total: { cost: total(lines, 'cost'), value: total(lines, 'value'), pnl: total(lines, 'pnl'), pct: total(lines, 'pct') } };
}

module.exports = { buildOptionsBook, parseOptionSymbol };
