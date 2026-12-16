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

function navHistory(accountId, { dataDir } = {}) {
  const { days } = readStore(dataDir);
  return Object.keys(days).sort()
    .filter((date) => Number.isFinite(days[date]?.[accountId]?.total))
    .map((date) => ({ date, total: days[date][accountId].total }));
}

module.exports = { navHistory, readStore, recordSkipped, recordStatement, storePath };
