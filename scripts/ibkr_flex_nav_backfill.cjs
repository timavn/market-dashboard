#!/usr/bin/env node
// One-time backfill of daily account values for the Performance window. Asks IBKR Flex (read-only) for single
// past days, newest first, and records each account's value (positions at IBKR's marks + ending cash) in
// data/ibkr-flex/nav-history.json. Statements are not stored. Days already recorded or skipped are not asked again.
// Usage: node scripts/ibkr_flex_nav_backfill.cjs [--days 366] [--through YYYY-MM-DD] [--pause-seconds 10]
const path = require('path');
const root = path.resolve(__dirname, '..');
process.chdir(root);
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const flex = require('../src/services/ibkrFlexService.cjs');
const navStore = require('../src/services/ibkrFlexNavHistory.cjs');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};
const days = Number(arg('days', 366));
const pauseMs = Number(arg('pause-seconds', 10)) * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const iso = (date) => date.toISOString().slice(0, 10);
const yesterdayEt = () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return iso(date);
};

async function main() {
  const { dataDir } = flex.getConfig();
  const through = arg('through', yesterdayEt());
  const wanted = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(`${through}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - offset);
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) wanted.push(iso(date));
  }
  const store = navStore.readStore(dataDir);
  const todo = wanted.filter((date) => !store.days[date] && !store.skipped[date]);
  console.log(`[nav-backfill] ${todo.length} of ${wanted.length} weekdays to ask for, newest first`);
  let recorded = 0;
  for (const date of todo) {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        const snapshot = await flex.fetchFlexStatement({ fromDate: date, toDate: date, useQueryPeriod: false, persist: false, maxPolls: 8 });
        const count = navStore.recordStatement(snapshot, { dataDir });
        if (!count) navStore.recordSkipped(date, 'no ending balance', { dataDir });
        recorded += count ? 1 : 0;
        console.log(`[nav-backfill] ${date} ${count ? `recorded ${count} accounts` : 'no ending balance'}`);
        break;
      } catch (error) {
        const message = String(error.message || error);
        const throttled = /1018|1019|too many|try again|not ready|not yet/i.test(`${error.code} ${message}`);
        if (throttled && attempt < 4) {
          console.log(`[nav-backfill] ${date} throttled (${error.code}); waiting a minute`);
          await sleep(60_000);
          continue;
        }
        if (/invalid/i.test(String(error.code))) navStore.recordSkipped(date, error.code, { dataDir });
        console.log(`[nav-backfill] ${date} not recorded: ${error.code || ''} ${message.slice(0, 140)}`);
        break;
      }
    }
    await sleep(pauseMs);
  }
  console.log(`[nav-backfill] done: ${recorded} days recorded`);
}

main().catch((error) => {
  console.error('[nav-backfill] failed:', String(error.message || error).replace(/t=[^&\s]+/g, 't=[redacted]'));
  process.exit(1);
});
