'use strict';

// Positioning (Analyst): each holding against the products backing it, what is new, what has come off, and the
// rule-based action that follows (user-specified 2027-01-01):
//   came off and nothing backs it now  -> Remove
//   came off and some backing is left  -> Reduce to MIN (in % of NLV)
//   new backing on a name under MAX    -> Room to add, up to MAX
// Backing, removals and their dates are the Portfolio Audit's (scripts/analyst_sidecar/portfolio_audit.py), so one
// set of rules serves both. The audit carries no history of Risk Range coverage, so this module keeps that record:
// which holdings had their own range at the last session read, and the day coverage started or ended.

const fs = require('fs');
const path = require('path');

const RISK_RANGE = 'Risk Range';
const RECENT_DAYS = 7;
const KEEP_DAYS = 90;
// A weekly range (ETF Pro) stands until the next weekly print.
const WEEKLY_RANGE_DAYS = 10;
// Mirrors PORTFOLIO_WEIGHT_TOLERANCE_PP in the sizing rules: a position this close to MIN or MAX is at it.
const TOLERANCE_PP = 0.05;
const ACTION_ORDER = { remove: 0, reduce: 1, add: 2 };

const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const dayOf = value => (isDay(String(value || '').slice(0, 10)) ? String(value).slice(0, 10) : null);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
const easternDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The New York calendar day of a timestamp: the day a sheet belongs to. */
const sheetDay = value => {
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? easternDay.format(at) : null;
};

const audited = row => row && typeof row.ticker === 'string' && !row.option && ['backed', 'none'].includes(row.status);

/**
 * Which audited holdings have their own Risk Range for the newest session any holding has one for. Null when the
 * ranges were not read, or none is printed: coverage is then unknown, never "ended".
 */
function rangeCoverage(sheet) {
  if (sheet?.rangesRead !== true) return null;
  const rows = (sheet.rows || []).filter(audited);
  const session = rows.map(row => dayOf(row.riskRange?.asOf)).filter(Boolean).sort().pop();
  if (!session) return null;
  const covered = row => {
    const printed = dayOf(row.riskRange?.asOf);
    if (!printed) return false;
    return printed === session || (row.riskRange.cadence === 'weekly' && daysBetween(printed, session) <= WEEKLY_RANGE_DAYS);
  };
  return { session, tickers: Object.fromEntries(rows.map(row => [row.ticker, covered(row)])) };
}

/**
 * Fold one sheet into the ledger. An event is written only for a name held at both reads whose coverage differs
 * between two sessions' ranges; a first sighting records coverage without an event.
 */
function foldLedger(stored, sheet, day) {
  const ledger = stored && stored.version === 1 && Array.isArray(stored.events) && stored.coverage && typeof stored.coverage === 'object'
    ? { version: 1, session: stored.session || null, coverage: { ...stored.coverage }, events: [...stored.events] }
    : { version: 1, session: null, coverage: {}, events: [] };
  let changed = ledger !== stored && !stored;
  const now = rangeCoverage(sheet);
  if (now && isDay(day) && (!ledger.session || now.session >= ledger.session)) {
    const later = !ledger.session || now.session > ledger.session;
    for (const [ticker, covered] of Object.entries(now.tickers)) {
      const before = ledger.coverage[ticker];
      if (before === undefined) { ledger.coverage[ticker] = covered; changed = true; continue; }
      // Within one session a late-arriving range can only add coverage; an end needs the next session's print.
      if (before === covered || (!later && !covered)) continue;
      ledger.events.push({ ticker, product: RISK_RANGE, change: covered ? 'added' : 'removed', date: now.session });
      ledger.coverage[ticker] = covered;
      changed = true;
    }
    if (later) { ledger.session = now.session; changed = true; }
  }
  if (isDay(day)) {
    const kept = ledger.events.filter(event => isDay(event.date) && daysBetween(event.date, day) <= KEEP_DAYS);
    if (kept.length !== ledger.events.length) { ledger.events = kept; changed = true; }
  }
  return { ledger, changed };
}

const newestFirst = (left, right) => String(right.date || '').localeCompare(String(left.date || '')) || left.product.localeCompare(right.product);

/** One holding's row: backing with what is new, what came off, and the action the rule gives. */
function positionRow(row, ledger, day) {
  const recent = date => isDay(date) && isDay(day) && daysBetween(date, day) >= 0 && daysBetween(date, day) <= RECENT_DAYS;
  const backing = (row.backing || []).map(call => ({ product: call.product, detail: call.detail || '', date: call.date || null, isNew: recent(call.date) }));
  // A product that closed its call and later listed the name again has not come off.
  const relisted = call => backing.some(item => item.product === call.product && String(item.date || '') >= String(call.date || ''));
  const cameOff = (row.closed || []).filter(call => !relisted(call))
    .map(call => ({ product: call.product, detail: call.detail || '', date: call.date || null, recent: recent(call.date) }));
  const rangeEvent = (ledger?.events || []).filter(event => event.ticker === row.ticker && event.product === RISK_RANGE)
    .sort(newestFirst)[0];
  const added = [...backing.filter(call => call.isNew)];
  if (rangeEvent?.change === 'added' && recent(rangeEvent.date)) added.push({ product: RISK_RANGE, detail: '', date: rangeEvent.date, isNew: true });
  // A range that ended stays on the row until one is printed again.
  if (rangeEvent?.change === 'removed' && !row.riskRange) cameOff.push({ product: RISK_RANGE, detail: 'Ended', date: rangeEvent.date, recent: recent(rangeEvent.date) });
  cameOff.sort(newestFirst);

  const weight = Number.isFinite(row.weightPct) ? Math.abs(row.weightPct) : null;
  const min = Number.isFinite(row.sizing?.minPct) ? row.sizing.minPct : null;
  const max = Number.isFinite(row.sizing?.maxPct) ? row.sizing.maxPct : null;
  // The products' own listings decide Remove and Reduce; a Risk Range ending alone is shown, not acted on.
  const productsOff = cameOff.filter(call => call.product !== RISK_RANGE);
  let action = null;
  if (audited(row) || (row.option && ['backed', 'none'].includes(row.status))) {
    if (row.status === 'none' && productsOff.length) action = { kind: 'remove' };
    else if (row.status === 'backed' && productsOff.length && !(min !== null && weight !== null && weight <= min + TOLERANCE_PP)) {
      action = { kind: 'reduce', toPct: row.option ? null : min };
    } else if (row.status === 'backed' && added.some(call => call.product !== RISK_RANGE) && !(row.against || []).length
      && max !== null && weight !== null && max - weight > TOLERANCE_PP && !row.option) {
      action = { kind: 'add', toPct: max };
    }
  }
  return {
    ticker: row.ticker, security: row.security || null, side: row.side || null, option: row.option || null,
    weightPct: Number.isFinite(row.weightPct) ? row.weightPct : null, minPct: min, maxPct: max,
    status: row.status, backing, added, cameOff, against: row.against || [], riskRange: row.riskRange || null,
    lastUpdate: row.lastUpdate || null, action, changed: added.length > 0 || cameOff.some(call => call.recent),
  };
}

function rothRows(roth) {
  if (!roth) return null;
  const held = (roth.rows || []).map(row => ({ ticker: row.ticker, side: row.side, weightPct: row.weightPct, status: row.status,
    dateAdded: row.dateAdded || null, action: row.status === 'none' ? { kind: 'remove' } : null }));
  const missing = (roth.notHeld || []).map(row => ({ ticker: row.ticker, side: row.side, weightPct: null, status: 'not-held',
    dateAdded: row.dateAdded || null, action: { kind: 'add', toPct: null } }));
  return { account: roth.account, asOf: roth.asOf, product: roth.product, publishedDate: roth.publishedDate, rows: [...held, ...missing] };
}

/** The Positioning sheet: actions first, then what changed this week, then by size. */
function buildPositioning(sheet, ledger, day = sheetDay(sheet?.asOf)) {
  const rows = (sheet?.rows || []).filter(row => row && row.status !== 'not-covered').map(row => positionRow(row, ledger, day));
  rows.sort((left, right) => (ACTION_ORDER[left.action?.kind] ?? 3) - (ACTION_ORDER[right.action?.kind] ?? 3)
    || Number(right.changed) - Number(left.changed) || (Math.abs(right.weightPct || 0) - Math.abs(left.weightPct || 0)) || left.ticker.localeCompare(right.ticker));
  const count = kind => rows.filter(row => row.action?.kind === kind).length;
  return {
    version: 1, asOf: sheet?.asOf || null, day, nlv: sheet?.nlv ?? null, weightsAtClose: sheet?.weightsAtClose || null,
    rangesRead: sheet?.rangesRead === true, notes: sheet?.notes || [],
    headline: { positions: rows.length, remove: count('remove'), reduce: count('reduce'), add: count('add'),
      changed: rows.filter(row => row.changed).length, unbacked: rows.filter(row => row.status === 'none').length },
    rows, uncovered: (sheet?.rows || []).filter(row => row?.status === 'not-covered').map(row => row.ticker),
    roth: rothRows(sheet?.roth),
  };
}

const ledgerPath = () => process.env.POSITIONING_LEDGER_PATH || path.join(process.cwd(), 'data', 'runtime-reference', 'positioning-ledger.json');
function loadLedger(file = ledgerPath()) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function saveLedger(ledger, file = ledgerPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const draft = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(draft, JSON.stringify(ledger));
  fs.renameSync(draft, file);
}

/** Read the audit sheet through the sidecar, fold its range coverage into the ledger, and return the view. */
async function readPositioning({ request, refresh = false, file }) {
  const { sheet } = await request(`/internal/positioning${refresh ? '?refresh=1' : ''}`, { timeoutMs: 150_000 });
  const day = sheetDay(sheet?.asOf);
  const { ledger, changed } = foldLedger(loadLedger(file), sheet, day);
  // A failed save keeps this read's answer; the next read folds the same coverage again.
  if (changed) { try { saveLedger(ledger, file); } catch { /* shown next time */ } }
  return buildPositioning(sheet, ledger, day);
}

// A full read takes about 20 seconds, most of it the Gateway's holdings. Opening the view shows the last read at
// once while a newer one is fetched behind it; Refresh always waits for a new read. The view prints the read's time.
const KEEP_FRESH_MS = 60_000;
const KEEP_SERVE_MS = 15 * 60_000;
const kept = { view: null, at: 0, pending: null };
async function loadPositioning({ request, refresh = false, file, now = Date.now, keep = file ? null : kept }) {
  if (!keep) return readPositioning({ request, refresh, file });
  const age = now() - (keep.at || 0);
  if (!refresh && keep.view && age < KEEP_FRESH_MS) return keep.view;
  if (!keep.pending) {
    keep.pending = readPositioning({ request, refresh, file })
      .then((view) => { keep.view = view; keep.at = now(); return view; })
      .finally(() => { keep.pending = null; });
  }
  if (!refresh && keep.view && age < KEEP_SERVE_MS) { keep.pending.catch(() => {}); return keep.view; }
  return keep.pending;
}

module.exports = { RISK_RANGE, RECENT_DAYS, buildPositioning, foldLedger, loadLedger, loadPositioning, positionRow, rangeCoverage, saveLedger, sheetDay };
