'use strict';

// The Performance window's intraday path (user-specified 2026-12-06: short windows must show what happened through
// the day, not one line from close to close). IBKR keeps no intraday account history, so the API records it: every
// five minutes of the regular session it reads the account's net liquidation value from the IBKR sidecar's cached
// account summary (the sidecar refreshes that itself, so this adds no Gateway requests) and keeps it with its time.
// A reading older than ten minutes, or none while the Gateway is down, is skipped, never filled in. Kept 100 days.

const path = require('path');
const { readAccountFile, readAccountFileForUpdate, writeAccountFile } = require('./accountStoreFile.cjs');
const { isTradingDateKey, usEquityCloseMinutes } = require('../utils/usEquityMarketCalendar.cjs');

const FILE_NAME = 'intraday-values.json';
const STEP_MINUTES = 5;
const OPEN_MINUTE = 9 * 60 + 30;
const FRESH_MS = 10 * 60 * 1000;
const KEEP_DAYS = 100;
// An hour of identical values, to the cent, is a reading that stopped updating (2026-12-14: a whole session at one
// value after a Gateway reconnect), not an account that did not move.
const FROZEN_MARKS = 12;

const storePath = (dataDir) => path.join(dataDir || path.join(process.cwd(), 'data', 'ibkr-flex'), FILE_NAME);

const asStore = (parsed) => ({ version: 1, accounts: parsed?.accounts || {} });

function readStore(dataDir) {
  try {
    return asStore(readAccountFile(storePath(dataDir)));
  } catch {
    return asStore(null);
  }
}

/** Eastern date, minute of day and weekday for an instant. */
function eastern(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    weekday: 'short', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute), weekday: parts.weekday };
}

const hhmm = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Whether an instant falls in a regular session: no weekends or holidays, and early closes end at 1pm. */
function inSession(ms) {
  const { date, minute } = eastern(ms);
  return isTradingDateKey(date) && minute >= OPEN_MINUTE && minute <= usEquityCloseMinutes(date);
}

/** Drop the repeats of a frozen stretch, and the whole day when nothing in it ever moved. The file keeps them all. */
function withoutFrozen(marks) {
  const kept = [];
  for (let start = 0; start < marks.length;) {
    let end = start;
    while (end < marks.length && marks[end].value === marks[start].value) end += 1;
    const frozen = end - start >= FROZEN_MARKS;
    if (!(frozen && end - start === marks.length)) kept.push(...marks.slice(start, frozen ? start + 1 : end));
    start = end;
  }
  return kept;
}

/** Store one reading, on the five-minute mark it belongs to. */
function record(accountId, value, { at = Date.now(), dataDir } = {}) {
  if (!accountId || !Number.isFinite(value) || value <= 0 || !inSession(at)) return false;
  const { date, minute } = eastern(at);
  const mark = hhmm(Math.floor(minute / STEP_MINUTES) * STEP_MINUTES);
  const store = asStore(readAccountFileForUpdate(storePath(dataDir)));
  const days = store.accounts[accountId] || {};
  days[date] = { ...(days[date] || {}), [mark]: Math.round(value * 100) / 100 };
  const kept = Object.keys(days).sort().slice(-KEEP_DAYS);
  store.accounts[accountId] = Object.fromEntries(kept.map((day) => [day, days[day]]));
  writeAccountFile(storePath(dataDir), `${JSON.stringify(store)}\n`);
  return true;
}

/** Readings by day from `from` on: { 'YYYY-MM-DD': [{ time: 'HH:MM', value }] }, times ascending, frozen stretches left out. */
function readings(accountId, { from = '', dataDir } = {}) {
  const days = readStore(dataDir).accounts[accountId] || {};
  return Object.fromEntries(Object.keys(days).filter((day) => day >= from && isTradingDateKey(day)).sort().map((day) => [day,
    withoutFrozen(Object.entries(days[day]).sort(([a], [b]) => a.localeCompare(b)).map(([time, value]) => ({ time, value })))])
    .filter(([, marks]) => marks.length));
}

/** Read the sidecar's cached summary for the account and store it when it is fresh. */
async function captureOnce({ accountId, request, now = Date.now(), dataDir } = {}) {
  if (!accountId || !inSession(now)) return { recorded: false, reason: 'closed' };
  const reply = await request(`/cache/account-summary?account=${encodeURIComponent(accountId)}`, { timeoutMs: 4000 });
  const summary = reply?.ok ? reply.summary || {} : {};
  const updated = Date.parse(summary.updated_at || reply?.fetched_at || '');
  const value = Number(summary.NetLiquidation);
  if (summary.account && summary.account !== accountId) return { recorded: false, reason: 'other-account' };
  if (!Number.isFinite(value) || !Number.isFinite(updated) || now - updated > FRESH_MS) return { recorded: false, reason: 'stale' };
  return { recorded: record(accountId, value, { at: now, dataDir }), value };
}

/** Capture on every five-minute mark of the session. Returns a stop function. */
function startRecorder({ accountId, request, dataDir, log = console } = {}) {
  if (!accountId || typeof request !== 'function') return () => {};
  let timer = null;
  let lastError = '';
  const schedule = () => {
    const step = STEP_MINUTES * 60 * 1000;
    timer = setTimeout(tick, step - (Date.now() % step) + 15_000);
    timer.unref?.();
  };
  const tick = async () => {
    try {
      await captureOnce({ accountId, request, dataDir });
      lastError = '';
    } catch (error) {
      if (error.message !== lastError) log.warn?.(`[intraday-values] ${error.message}`);
      lastError = error.message;
    }
    schedule();
  };
  schedule();
  return () => clearTimeout(timer);
}

module.exports = { STEP_MINUTES, captureOnce, eastern, inSession, readings, record, startRecorder };
