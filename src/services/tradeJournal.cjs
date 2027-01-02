'use strict';

// The Performance window's Journal (user-specified 2027-01-01): Individual and Roth IRA trading read trade by
// trade. Winners, losers, win rate, payoff, hold times and a few habit checks, from the executions in the IBKR
// Flex statements. Stocks, funds and options; event contracts have their own Kalshi record and are left out.
//
// The unit is an exit: everything closed in one contract on one day, matched first in first out to the executions
// that opened it. Its profit is what those executions actually paid and received, commissions on both sides
// included. IBKR's own realised figure is not used for it: that figure carries wash-sale adjustments, which move a
// loss off the sale that took it and onto a later one, so summed by exit it counts the loss twice. Only a position
// opened before the record starts, which has no opening execution to match, carries IBKR's figure and cost basis,
// and no hold time.
//
// Each statement is a rolling year, so executions are copied into a small archive as statements arrive and the
// journal outlives the window.

const fs = require('fs');
const path = require('path');
const { readAccountFile, readAccountFileForUpdate, writeAccountFile } = require('./accountStoreFile.cjs');

const ARCHIVE_NAME = 'trade-journal.json';
const DAY_MS = 86_400_000;
const REENTRY_DAYS = 7; // five sessions
const HOLD_BUCKETS = [['Same day', 1], ['1 to 5 days', 6], ['6 to 20 days', 21], ['21 to 60 days', 61], ['Over 60 days', Infinity]];
const BEFORE_RECORD = 'Opened before record';

const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const journalled = trade => ['STK', 'OPT'].includes(trade?.secType);
const underlying = trade => String(trade.symbol || '').trim().split(/\s+/)[0].toUpperCase();

/** The fields the journal needs from one stored execution; null for anything it does not cover. */
function slimTrade(trade) {
  if (!journalled(trade) || !trade.execId || !isDay(trade.tradeDate) || !['BUY', 'SELL'].includes(trade.direction) || !(trade.quantity > 0)) return null;
  const option = trade.secType === 'OPT';
  const right = trade.contractSide === 'YES' ? 'C' : trade.contractSide === 'NO' ? 'P' : '';
  return {
    id: String(trade.execId), account: String(trade.accountId || ''), conId: trade.conId, ticker: underlying(trade),
    label: option ? `${underlying(trade)} ${trade.expiration || ''} ${trade.strike ?? ''}${right}`.replace(/\s+/g, ' ').trim() : underlying(trade),
    assetClass: option ? 'Option' : 'Stock or fund', direction: trade.direction, quantity: trade.quantity, price: finite(trade.price),
    // Dollars per point: 100 for a listed option, 1 for shares, read off the execution's own proceeds.
    multiplier: trade.price > 0 && Math.abs(finite(trade.proceeds)) > 0 ? Math.round(Math.abs(trade.proceeds) / (trade.price * trade.quantity)) || 1 : option ? 100 : 1,
    costBasis: finite(trade.costBasis), realizedPnl: finite(trade.realizedPnl), commission: Math.abs(finite(trade.commission)),
    openClose: String(trade.openCloseIndicator || ''), time: trade.executionTime || `${trade.tradeDate}T00:00:00.000Z`, date: trade.tradeDate,
  };
}

const archivePath = dataDir => path.join(dataDir, ARCHIVE_NAME);
const snapshotFiles = dataDir => {
  try { return fs.readdirSync(path.join(dataDir, 'snapshots')).filter(name => /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort((a, b) => a.slice(11).localeCompare(b.slice(11))); } catch { return []; }
};

/**
 * Every journalled execution seen in a statement, by execution id. A first run reads the newest statement; after
 * that, each statement not yet read. Returns { trades, through, from }: `from` is the first day the record covers.
 */
function syncArchive(dataDir) {
  let stored = null;
  try { stored = readAccountFile(archivePath(dataDir)); } catch { /* first run */ }
  const archive = stored?.version === 1 && stored.trades ? stored : { version: 1, lastFile: null, from: null, trades: {} };
  const files = snapshotFiles(dataDir);
  const unread = archive.lastFile ? files.filter(name => name.slice(11) > archive.lastFile.slice(11)) : files.slice(-1);
  if (!unread.length) return archive;
  let current = archive;
  try { const locked = readAccountFileForUpdate(archivePath(dataDir)); if (locked?.version === 1 && locked.trades) current = locked; } catch { /* first run */ }
  for (const name of unread) {
    const snapshot = JSON.parse(fs.readFileSync(path.join(dataDir, 'snapshots', name), 'utf8'));
    for (const account of snapshot.accounts || []) {
      for (const trade of account.trades || []) {
        const slim = slimTrade({ ...trade, accountId: trade.accountId || account.accountId });
        if (slim) current.trades[slim.id] = slim;
      }
    }
    if (!current.from || snapshot.fromDate < current.from) current.from = snapshot.fromDate;
    current.lastFile = name;
  }
  writeAccountFile(archivePath(dataDir), `${JSON.stringify(current)}\n`);
  return current;
}

/** One contract's executions, in time order, into exits by day with first-in-first-out hold times. */
function contractExits(trades) {
  const lots = [];
  const exits = new Map();
  const opens = [];
  for (const trade of trades) {
    const sign = trade.direction === 'BUY' ? 1 : -1;
    const closes = trade.openClose.includes('C');
    let remaining = trade.quantity;
    if (closes) {
      const exit = exits.get(trade.date) || { ticker: trade.ticker, label: trade.label, assetClass: trade.assetClass, conId: trade.conId, date: trade.date,
        side: sign < 0 ? 'long' : 'short', quantity: 0, proceeds: 0, pnl: 0, basis: 0, matched: 0, heldMs: 0, time: trade.time };
      while (remaining > 1e-9 && lots.length && lots[0].sign === -sign) {
        const lot = lots[0];
        const take = Math.min(lot.quantity, remaining);
        exit.matched += take;
        exit.pnl += -sign * (trade.price - lot.price) * take * trade.multiplier - lot.commissionEach * take - trade.commission * (take / trade.quantity);
        exit.basis += lot.price * take * trade.multiplier;
        exit.heldMs += take * Math.max(0, Date.parse(trade.time) - Date.parse(lot.time));
        lot.quantity -= take;
        remaining -= take;
        if (lot.quantity <= 1e-9) lots.shift();
      }
      const closed = trade.openClose.includes('O') ? trade.quantity - remaining : trade.quantity;
      // What no opening execution accounts for was opened before the record: IBKR's figures, in proportion.
      const unmatched = trade.openClose.includes('O') ? 0 : remaining / trade.quantity;
      exit.pnl += trade.realizedPnl * unmatched;
      exit.basis += Math.abs(trade.costBasis) * unmatched;
      exit.quantity += closed;
      exit.proceeds += closed * trade.price;
      exit.time = trade.time;
      exits.set(trade.date, exit);
      // A plain close with nothing left to match closed a position opened before the record.
      if (!trade.openClose.includes('O')) remaining = 0;
    }
    if (remaining > 1e-9) {
      lots.push({ sign, quantity: remaining, time: trade.time, price: trade.price, commissionEach: trade.commission / trade.quantity });
      opens.push({ date: trade.date, price: trade.price, sign });
    }
  }
  return { exits: [...exits.values()].map(exit => ({
    ticker: exit.ticker, label: exit.label, assetClass: exit.assetClass, conId: exit.conId, date: exit.date, side: exit.side,
    quantity: exit.quantity, exitPrice: exit.quantity > 0 ? exit.proceeds / exit.quantity : null, pnl: exit.pnl, basis: exit.basis,
    returnPct: exit.basis > 0 ? (exit.pnl / exit.basis) * 100 : null,
    // Hold time only when the whole exit was matched to its openings.
    holdDays: exit.matched > 0 && exit.quantity - exit.matched <= exit.quantity * 1e-6 ? exit.heldMs / exit.matched / DAY_MS : null,
    beforeRecord: exit.quantity - exit.matched > exit.quantity * 1e-6,
  })), opens };
}

const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const holdBucket = exit => (exit.holdDays === null ? BEFORE_RECORD : HOLD_BUCKETS.find(([, under]) => exit.holdDays < under)[0]);

/** Win rate, payoff and the rest for a set of exits. A flat exit counts as a trade but neither a win nor a loss. */
function journalStats(exits) {
  const wins = exits.filter(exit => exit.pnl > 0);
  const losses = exits.filter(exit => exit.pnl < 0);
  const sum = list => list.reduce((total, exit) => total + exit.pnl, 0);
  const avgWin = mean(wins.map(exit => exit.pnl));
  const avgLoss = mean(losses.map(exit => exit.pnl));
  const held = list => mean(list.filter(exit => exit.holdDays !== null).map(exit => exit.holdDays));
  return {
    trades: exits.length, wins: wins.length, losses: losses.length, total: sum(exits),
    winRatePct: wins.length + losses.length ? (wins.length / (wins.length + losses.length)) * 100 : null,
    avgWin, avgLoss, payoff: avgWin !== null && avgLoss ? avgWin / Math.abs(avgLoss) : null,
    profitFactor: losses.length && wins.length ? sum(wins) / Math.abs(sum(losses)) : null,
    expectancy: exits.length ? sum(exits) / exits.length : null,
    avgWinPct: mean(wins.filter(exit => exit.returnPct !== null).map(exit => exit.returnPct)),
    avgLossPct: mean(losses.filter(exit => exit.returnPct !== null).map(exit => exit.returnPct)),
    holdDaysWin: held(wins), holdDaysLoss: held(losses),
  };
}

function breakdown(exits, keyOf, order) {
  const groups = new Map();
  for (const exit of exits) {
    const key = keyOf(exit);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(exit);
  }
  const rows = [...groups.entries()].map(([label, list]) => ({ label, ...journalStats(list) }));
  return order ? rows.sort((a, b) => order(a.label, b.label)) : rows.sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.label.localeCompare(b.label));
}

/**
 * The journal for one account's executions between two days (inclusive, by exit day). Re-entries look at every
 * opening within five sessions after an exit in the same contract, whatever the window.
 */
function buildJournal(trades, { from = null, to = null } = {}) {
  const byContract = new Map();
  for (const trade of [...trades].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id))) {
    if (!byContract.has(trade.conId)) byContract.set(trade.conId, []);
    byContract.get(trade.conId).push(trade);
  }
  const inWindow = day => (!from || day >= from) && (!to || day <= to);
  const exits = [];
  const reentries = [];
  for (const list of byContract.values()) {
    const contract = contractExits(list);
    for (const exit of contract.exits.filter(item => inWindow(item.date))) {
      exits.push(exit);
      // Back into the same side of the same contract within five sessions of selling it.
      const back = contract.opens.find(open => open.date > exit.date && (Date.parse(open.date) - Date.parse(exit.date)) / DAY_MS <= REENTRY_DAYS
        && open.sign === (exit.side === 'long' ? 1 : -1));
      if (back && exit.exitPrice !== null) reentries.push({ ticker: exit.label, exitDate: exit.date, exitPrice: exit.exitPrice, backDate: back.date, backPrice: back.price,
        worse: exit.side === 'long' ? back.price > exit.exitPrice : back.price < exit.exitPrice });
    }
  }
  exits.sort((a, b) => b.date.localeCompare(a.date) || b.pnl - a.pnl);
  const stats = journalStats(exits);
  const executions = trades.filter(trade => inWindow(trade.date));
  const commissions = executions.reduce((sum, trade) => sum + trade.commission, 0);
  const days = [...new Set(executions.map(trade => trade.date))].sort();
  const weeks = days.length ? Math.max(1, (Date.parse(days[days.length - 1]) - Date.parse(days[0])) / DAY_MS / 7) : null;
  const gross = exits.reduce((sum, exit) => sum + Math.abs(exit.pnl), 0);
  const ranked = [...exits].sort((a, b) => b.pnl - a.pnl);
  const months = (a, b) => b.localeCompare(a);
  const buckets = [...HOLD_BUCKETS.map(([label]) => label), BEFORE_RECORD];
  return {
    available: exits.length > 0, from: days[0] || null, to: days[days.length - 1] || null, stats: { ...stats, commissions },
    winners: ranked.filter(exit => exit.pnl > 0).slice(0, 10), losers: ranked.filter(exit => exit.pnl < 0).reverse().slice(0, 10),
    byTicker: breakdown(exits, exit => exit.ticker).slice(0, 40), byAssetClass: breakdown(exits, exit => exit.assetClass),
    bySide: breakdown(exits, exit => (exit.side === 'long' ? 'Long' : 'Short')), byMonth: breakdown(exits, exit => exit.date.slice(0, 7), months),
    byHold: breakdown(exits, holdBucket, (a, b) => buckets.indexOf(a) - buckets.indexOf(b)),
    habits: {
      // Selling winners early: winners held for less time than losers.
      holdDaysWin: stats.holdDaysWin, holdDaysLoss: stats.holdDaysLoss,
      // Back in within five sessions of an exit, and how often at a worse price than the exit.
      reentries: reentries.length, reentriesWorse: reentries.filter(row => row.worse).length,
      reentryRatePct: exits.length ? (reentries.length / exits.length) * 100 : null,
      // Activity and its cost.
      exitsPerWeek: weeks ? exits.length / weeks : null, executions: executions.length, tradingDays: days.length,
      commissionSharePct: gross > 0 ? (commissions / gross) * 100 : null,
    },
    exits: exits.slice(0, 500), exitCount: exits.length,
  };
}

/** The journal for one account from the statements on disk. */
function loadJournal(accountId, { dataDir, from = null, to = null } = {}) {
  const archive = syncArchive(dataDir);
  const trades = Object.values(archive.trades).filter(trade => trade.account === accountId);
  return { recordFrom: archive.from, through: archive.lastFile ? archive.lastFile.slice(11, 21) : null, ...buildJournal(trades, { from, to }) };
}

module.exports = { BEFORE_RECORD, buildJournal, contractExits, journalStats, loadJournal, slimTrade, syncArchive };
