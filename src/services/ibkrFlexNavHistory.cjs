// Daily account values for the Performance window, rebuilt from IBKR Flex statements because the Activity query
// carries no Net Asset Value section. Each statement gives one value per account for its last day: open positions
// at IBKR's marks plus the Statement of Funds ending cash. The daily sync records its statement's end day; a
// one-time backfill (scripts/ibkr_flex_nav_backfill.cjs) asks Flex for single past days. Values only, no holdings.
const path = require('path');
const { readAccountFile, readAccountFileForUpdate, writeAccountFile } = require('./accountStoreFile.cjs');
const { flexAccountNav } = require('../utils/ibkrFlexExposure.cjs');

const FILE_NAME = 'nav-history.json';

function storePath(dataDir) {
  return path.join(dataDir || path.join(process.cwd(), 'data', 'ibkr-flex'), FILE_NAME);
}

const asStore = (parsed) => ({ version: 1, days: parsed?.days || {}, skipped: parsed?.skipped || {} });

function readStore(dataDir) {
  try {
    return asStore(readAccountFile(storePath(dataDir)));
  } catch {
    return asStore(null);
  }
}

const readForUpdate = (dataDir) => asStore(readAccountFileForUpdate(storePath(dataDir)));
const writeStore = (dataDir, store) => writeAccountFile(storePath(dataDir), `${JSON.stringify(store, null, 1)}\n`);

// Record every account's end-of-statement value. A later statement for the same day replaces the earlier one.
function recordStatement(snapshot, { dataDir } = {}) {
  try { recordFlows(snapshot, { dataDir }); } catch (error) { console.warn('[ibkr-flex] deposits not recorded:', error.message); }
  const values = (snapshot?.accounts || []).map((account) => [account.accountId, flexAccountNav(account)])
    .filter(([accountId, nav]) => accountId && nav);
  if (!values.length) return 0;
  const store = readForUpdate(dataDir);
  for (const [accountId, nav] of values) {
    const day = store.days[nav.date] || {};
    day[accountId] = { positions: nav.positions, cash: nav.cash, total: nav.total };
    store.days[nav.date] = day;
    delete store.skipped[nav.date];
  }
  writeStore(dataDir, store);
  return values.length;
}


// A day Flex would not report (a market holiday) is noted so the backfill does not ask again.
function recordSkipped(date, reason, { dataDir } = {}) {
  const store = readForUpdate(dataDir);
  if (store.days[date]) return;
  store.skipped[date] = String(reason || 'unavailable').slice(0, 120);
  writeStore(dataDir, store);
}

// Deposits and withdrawals by day, kept apart from the statements. A statement covers one rolling year, so a deposit
// older than that leaves it; here each line stays, once, however many statements repeat it. Deleting the file loses
// nothing a current statement still carries.
const FLOW_FILE_NAME = 'flow-history.json';
const flowPath = (dataDir) => path.join(path.dirname(storePath(dataDir)), FLOW_FILE_NAME);
const etDate = (iso) => (Number.isFinite(Date.parse(iso || '')) ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : null);

/**
 * One account's money in and out: the Statement of Funds deposit and withdrawal lines, which carry cash transfers (an
 * IRA's funding) that Cash Transactions leaves out. Transfers to the account's own segment come in pairs and cancel.
 */
function statementFlows(account) {
  const rows = (account?.statementOfFunds || []).some((row) => ['DEP', 'WITH'].includes(row.lineType))
    ? account.statementOfFunds.filter((row) => ['DEP', 'WITH'].includes(row.lineType))
    : (account?.cashTransactions || []).filter((row) => row.transactionType === 'Deposits/Withdrawals');
  const seen = new Map();
  return rows.map((row) => ({ date: etDate(row.occurredAt), amount: Number(row.amount), occurredAt: row.occurredAt, transactionId: row.transactionId }))
    .filter((row) => row.date && Number.isFinite(row.amount))
    .map(({ date, amount, occurredAt, transactionId }) => {
      // A line without IBKR's own id is known by its time and amount, and by its place among identical ones.
      const base = `${occurredAt}|${amount}`;
      seen.set(base, (seen.get(base) || 0) + 1);
      return { id: transactionId ? `id:${transactionId}` : `${base}|${seen.get(base)}`, date, amount };
    });
}

function readFlows(dataDir, forUpdate = false) {
  const parsed = forUpdate ? readAccountFileForUpdate(flowPath(dataDir)) : readAccountFile(flowPath(dataDir));
  return { version: 1, accounts: parsed?.accounts || {} };
}

/** Add a statement's deposit and withdrawal lines to the kept history. Writes only when a line is new. */
function recordFlows(snapshot, { dataDir } = {}) {
  const found = (snapshot?.accounts || []).map((account) => [account.accountId, statementFlows(account)]).filter(([accountId, lines]) => accountId && lines.length);
  if (!found.length) return 0;
  const store = readFlows(dataDir, true);
  let added = 0;
  for (const [accountId, lines] of found) {
    const kept = store.accounts[accountId] || {};
    for (const { id, date, amount } of lines) if (!kept[id]) { kept[id] = { date, amount }; added += 1; }
    store.accounts[accountId] = kept;
  }
  if (added) writeAccountFile(flowPath(dataDir), `${JSON.stringify(store, null, 1)}\n`);
  return added;
}

/** Every kept deposit and withdrawal of one account; empty when none was ever recorded or the file cannot be read. */
function flowHistory(accountId, { dataDir } = {}) {
  try {
    return Object.values(readFlows(dataDir).accounts[accountId] || {}).filter((row) => row?.date && Number.isFinite(row.amount))
      .sort((left, right) => left.date.localeCompare(right.date));
  } catch {
    return [];
  }
}

function navHistory(accountId, { dataDir } = {}) {
  const { days } = readStore(dataDir);
  return Object.keys(days).sort()
    .filter((date) => Number.isFinite(days[date]?.[accountId]?.total))
    .map((date) => ({ date, total: days[date][accountId].total }));
}

module.exports = { flowHistory, navHistory, readStore, recordFlows, recordSkipped, recordStatement, statementFlows, storePath };
