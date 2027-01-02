const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BEFORE_RECORD, buildJournal, loadJournal, slimTrade } = require('./tradeJournal.cjs');

let serial = 0;
// An execution as the Flex snapshot stores it.
const execution = (symbol, direction, quantity, price, date, openClose, extra = {}) => ({
  accountId: 'U1', execId: `e${serial += 1}`, conId: extra.conId || symbol.length * 1000 + symbol.charCodeAt(0), symbol, secType: 'STK',
  direction, quantity, price, tradeDate: date, executionTime: `${date}T15:00:00.000Z`, openCloseIndicator: openClose,
  costBasis: 0, realizedPnl: 0, commission: 1, ...extra });
const journal = (rows, window) => buildJournal(rows.map(slimTrade).filter(Boolean), window);

test('event contracts and malformed rows are not journalled', () => {
  assert.equal(slimTrade(execution('KXBTC', 'BUY', 1, 0.5, '2026-06-01', 'O', { secType: 'EVENT_KALSHI' })), null);
  assert.equal(slimTrade(execution('AAA', 'HOLD', 1, 5, '2026-06-01', 'O')), null);
  assert.equal(slimTrade(execution('NVDA  270319P00120000', 'BUY', 1, 8.21, '2026-12-17', 'O',
    { secType: 'OPT', expiration: '2027-03-19', strike: 120, contractSide: 'NO' })).label, 'NVDA 2027-03-19 120P');
});

test('an exit is a contract\'s closes for one day, matched first in first out, at the prices and commissions paid', () => {
  const result = journal([
    execution('AAA', 'BUY', 10, 100, '2026-06-01', 'O'),
    execution('AAA', 'BUY', 10, 110, '2026-06-11', 'O'),
    // Two partial closes the same day: one exit of 15, ten held 20 days and five held 10.
    execution('AAA', 'SELL', 10, 120, '2026-06-21', 'C', { costBasis: -1000, realizedPnl: 198 }),
    execution('AAA', 'SELL', 5, 120, '2026-06-21', 'C', { costBasis: -550, realizedPnl: 49 }),
  ]);
  assert.equal(result.exitCount, 1);
  const [exit] = result.exits;
  // 10 x 20 and 5 x 10, less the commission on each side: 1 + 1 on the first lot, 0.5 + 1 on half the second.
  assert.deepEqual([exit.ticker, exit.side, exit.quantity, exit.exitPrice, exit.pnl, exit.basis], ['AAA', 'long', 15, 120, 246.5, 1550]);
  assert.ok(Math.abs(exit.holdDays - (10 * 20 + 5 * 10) / 15) < 1e-9);
  assert.ok(Math.abs(exit.returnPct - (246.5 / 1550) * 100) < 1e-9);
  assert.equal(result.stats.commissions, 4);
});

test('a position opened before the record keeps IBKR\'s figures and has no hold time', () => {
  const result = journal([execution('OLD', 'SELL', 5, 50, '2026-06-02', 'C', { costBasis: -300, realizedPnl: -50 })]);
  assert.deepEqual([result.exits[0].beforeRecord, result.exits[0].holdDays, result.exits[0].pnl, result.exits[0].basis], [true, null, -50, 300]);
  assert.equal(result.byHold[0].label, BEFORE_RECORD);
});

test('a short is closed by buying, and a flip closes one side and opens the other', () => {
  const result = journal([
    execution('SSS', 'SELL', 10, 50, '2026-06-01', 'O'),
    execution('SSS', 'BUY', 15, 40, '2026-06-05', 'C;O', { costBasis: 500, realizedPnl: 98 }),
    execution('SSS', 'SELL', 5, 45, '2026-06-09', 'C', { costBasis: -200, realizedPnl: 24 }),
  ]);
  assert.deepEqual(result.exits.map(exit => [exit.date, exit.side, exit.quantity, Math.round(exit.holdDays), Math.round(exit.pnl)]),
    [['2026-06-09', 'long', 5, 4, 24], ['2026-06-05', 'short', 10, 4, 98]]);
  const option = journal([execution('NVDA  270319P00120000', 'BUY', 1, 8.21, '2026-12-17', 'O', { secType: 'OPT', proceeds: -821, commission: 1 }),
    execution('NVDA  270319P00120000', 'SELL', 1, 6.9, '2026-12-22', 'C', { secType: 'OPT', proceeds: 690, commission: 1 })]);
  assert.deepEqual([Math.round(option.exits[0].pnl), Math.round(option.exits[0].basis)], [-133, 821], 'an option point is $100');
});

test('the stat line: win rate, payoff, profit factor and expectancy', () => {
  // IBKR's own figure on the closing row is deliberately wrong here: it is not what the journal reports.
  const round = (symbol, pnl, opened, closed) => [execution(symbol, 'BUY', 1, 100, opened, 'O', { commission: 0 }),
    execution(symbol, 'SELL', 1, 100 + pnl, closed, 'C', { costBasis: -100, realizedPnl: pnl - 40, commission: 0 })];
  const result = journal([...round('WINA', 30, '2026-06-01', '2026-06-03'), ...round('WINB', 10, '2026-06-01', '2026-06-05'),
    ...round('LOSS', -20, '2026-06-01', '2026-06-21'), ...round('FLAT', 0, '2026-07-01', '2026-07-02')]);
  const { stats } = result;
  assert.deepEqual([stats.trades, stats.wins, stats.losses, stats.total], [4, 2, 1, 20]);
  assert.ok(Math.abs(stats.winRatePct - 200 / 3) < 1e-9);
  assert.deepEqual([stats.avgWin, stats.avgLoss, stats.payoff, stats.profitFactor, stats.expectancy], [20, -20, 1, 2, 5]);
  assert.deepEqual([stats.holdDaysWin, stats.holdDaysLoss], [3, 20], 'winners sold sooner than the loser');
  assert.deepEqual(result.winners.map(exit => exit.ticker), ['WINA', 'WINB']);
  assert.deepEqual(result.losers.map(exit => exit.ticker), ['LOSS']);
  assert.deepEqual(result.byMonth.map(row => [row.label, row.trades]), [['2026-07', 1], ['2026-06', 3]]);
  assert.deepEqual(journal(round('JUNE', 5, '2026-06-01', '2026-06-03'), { from: '2026-07-01' }).available, false);
});

test('buying back within five sessions of selling is counted, and whether it cost more', () => {
  const result = journal([
    execution('BACK', 'BUY', 1, 100, '2026-06-01', 'O'),
    execution('BACK', 'SELL', 1, 110, '2026-06-08', 'C', { costBasis: -100, realizedPnl: 10 }),
    execution('BACK', 'BUY', 1, 118, '2026-06-10', 'O'),
    execution('BACK', 'SELL', 1, 119, '2026-06-30', 'C', { costBasis: -118, realizedPnl: 1 }),
    execution('BACK', 'BUY', 1, 90, '2026-08-01', 'O'),
  ]);
  assert.deepEqual([result.habits.reentries, result.habits.reentriesWorse, result.habits.reentryRatePct], [1, 1, 50]);
});

test('executions are archived as statements arrive, so the journal outlives the rolling year', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
  fs.mkdirSync(path.join(dataDir, 'snapshots'));
  const statement = (name, fromDate, trades) => fs.writeFileSync(path.join(dataDir, 'snapshots', name),
    JSON.stringify({ fromDate, accounts: [{ accountId: 'U1', trades }] }));
  const opened = execution('ROLL', 'BUY', 1, 100, '2026-01-02', 'O');
  statement('2026-01-01_2026-12-31.json', '2026-01-01', [opened]);
  assert.equal(loadJournal('U1', { dataDir }).available, false);
  // A year on, the opening has left the statement; the archive still has it.
  statement('2026-01-03_2027-01-02.json', '2026-01-03', [execution('ROLL', 'SELL', 1, 130, '2027-01-02', 'C', { costBasis: -100, realizedPnl: 29 })]);
  const result = loadJournal('U1', { dataDir });
  assert.deepEqual([result.recordFrom, result.through, result.exits[0].beforeRecord, Math.round(result.exits[0].holdDays)], ['2026-01-01', '2027-01-02', false, 365]);
  assert.equal(loadJournal('U2', { dataDir }).available, false);
});
