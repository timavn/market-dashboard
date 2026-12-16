const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOptionsBook, parseOptionSymbol } = require('./optionsBook.cjs');

const option = (description, quantity, changes = {}) => ({ secType: 'OPT', description, quantity, avgCost: 3146.6563, price: 33.4,
  marketValue: 10020, costBasis: 9439.97, gainLoss: 580.03, priceState: 'live', ...changes });
const portfolio = (holdings, changes = {}) => ({ fetchedAt: '2026-12-15T23:40:09Z', holdings,
  accountSummary: { netLiquidation: 200000, availableFunds: 107559.79 }, ...changes });

test('an IBKR option symbol reads as underlying, expiry, right and strike', () => {
  assert.deepEqual(parseOptionSymbol('QQQ   270129P00655000'), { symbol: 'QQQ', expiry: '2027-01-29', right: 'put', strike: 655 });
  assert.equal(parseOptionSymbol('XLV   270115C00177500').strike, 177.5);
  assert.equal(parseOptionSymbol('QQQ'), null);
});

test('the book holds only options, cost per share and share of net liquidation', () => {
  const book = buildOptionsBook(portfolio([{ secType: 'STK', description: 'TLT', quantity: 100 }, option('QQQ   270129P00655000', 3)]));
  assert.deepEqual(book.lines, [{ symbol: 'QQQ', expiry: '2027-01-29', right: 'put', strike: 655, contracts: 3, direction: 'SHORT',
    avg: 31.47, mark: 33.4, priceState: 'live', cost: 9439.97, value: 10020, pnl: 580.03, pct: 4.72 }]);
  assert.deepEqual(book.total, { cost: 9439.97, value: 10020, pnl: 580.03, pct: 4.72 });
  assert.deepEqual([book.netLiquidation, book.availableFunds, book.unread], [200000, 107559.79, 0]);
});

test('direction follows the position, lines run by expiry, and a missing mark leaves the total empty', () => {
  const book = buildOptionsBook(portfolio([option('TLT   270319C00082000', -1), option('IBIT  270108C00025000', 2, { price: null, marketValue: null, gainLoss: null }),
    option('odd', 1)]));
  assert.deepEqual(book.lines.map((line) => [line.symbol, line.direction]), [['IBIT', 'LONG'], ['TLT', 'SHORT']]);
  assert.equal(book.total.pnl, null);
  assert.equal(book.unread, 1);
});

test('no options is an empty book; no portfolio is no book', () => {
  assert.deepEqual(buildOptionsBook(portfolio([])).lines, []);
  assert.equal(buildOptionsBook(null), null);
  assert.equal(buildOptionsBook({ empty: true, holdings: [] }), null);
});
