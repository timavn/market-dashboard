// Daily account values for the Performance window, rebuilt from IBKR Flex statements because the Activity query
// carries no Net Asset Value section. Each statement gives one value per account for its last day: open positions
// at IBKR's marks plus the Statement of Funds ending cash. The daily sync records its statement's end day; a
// one-time backfill (scripts/ibkr_flex_nav_backfill.cjs) asks Flex for single past days. Values only, no holdings.
const fs = require('fs');
const path = require('path');
const { flexAccountNav } = require('../utils/ibkrFlexExposure.cjs');

const FILE_NAME = 'nav-history.json';

function storePath(dataDir) {
  return path.join(dataDir || path.join(process.cwd(), 'data', 'ibkr-flex'), FILE_NAME);
}

function readStore(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath(dataDir), 'utf8'));
    return { version: 1, days: parsed.days || {}, skipped: parsed.skipped || {} };
  } catch {
    return { version: 1, days: {}, skipped: {} };
  }
}

function writeStore(dataDir, store) {
  const file = storePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(store, null, 1)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

// Record every account's end-of-statement value. A later statement for the same day replaces the earlier one.
function recordStatement(snapshot, { dataDir } = {}) {
  const values = (snapshot?.accounts || []).map((account) => [account.accountId, flexAccountNav(account)])
    .filter(([accountId, nav]) => accountId && nav);
  if (!values.length) return 0;
  const store = readStore(dataDir);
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
  const store = readStore(dataDir);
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
