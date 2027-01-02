const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildPositioning, foldLedger, loadPositioning, rangeCoverage, sheetDay } = require('./backingLedger.cjs');

const range = (asOf, cadence = 'daily') => ({ low: 10, high: 12, asOf, cadence });
const holding = (ticker, extra = {}) => ({ ticker, side: 'long', weightPct: 3, status: 'backed', sizing: { minPct: 1, maxPct: 4 },
  backing: [{ product: 'ETF Pro', detail: 'Long', date: '2026-10-01' }], closed: [], against: [], riskRange: null, ...extra });
const sheet = (rows, extra = {}) => ({ asOf: '2026-12-30T15:00:00Z', nlv: 100000, rangesRead: true, rows, notes: [], roth: null, ...extra });
const byTicker = view => Object.fromEntries(view.rows.map(row => [row.ticker, row]));

test('the sheet belongs to its New York day', () => {
  assert.equal(sheetDay('2026-12-31T02:30:00Z'), '2026-12-30');
  assert.equal(sheetDay('nonsense'), null);
});

test('a listing that came off with nothing left reads Remove; with backing left, Reduce to MIN', () => {
  const view = buildPositioning(sheet([
    holding('GONE', { status: 'none', backing: [], closed: [{ product: 'ETF Pro', detail: 'Removed Long', date: '2026-12-29' }] }),
    holding('HALF', { closed: [{ product: 'Real-Time Alert', detail: 'Sell', date: '2026-12-28' }] }),
    holding('ATMIN', { weightPct: 1.02, closed: [{ product: 'Real-Time Alert', detail: 'Sell', date: '2026-12-28' }] }),
    holding('OWN', { status: 'none', backing: [] }),
    holding('KEEP'),
  ]), null);
  const rows = byTicker(view);
  assert.deepEqual(rows.GONE.action, { kind: 'remove' });
  assert.deepEqual(rows.HALF.action, { kind: 'reduce', toPct: 1 });
  assert.equal(rows.ATMIN.action, null, 'already at MIN');
  assert.equal(rows.OWN.action, null, 'never listed: unbacked, but nothing came off');
  assert.equal(rows.KEEP.action, null);
  assert.deepEqual(view.rows.slice(0, 2).map(row => row.ticker), ['GONE', 'HALF'], 'actions lead the sheet');
  assert.deepEqual(view.headline, { positions: 5, remove: 1, reduce: 1, add: 0, changed: 3, unbacked: 2 });
});

test('new backing on a name under MAX reads room to add, unless a product stands against it', () => {
  const fresh = [{ product: 'Signal Strength', detail: 'Long', date: '2026-12-29' }];
  const rows = byTicker(buildPositioning(sheet([
    holding('ROOM', { backing: fresh }),
    holding('FULL', { backing: fresh, weightPct: 4 }),
    holding('SPLIT', { backing: fresh, against: [{ product: 'ETF Pro', detail: 'Short', date: '2026-12-01' }] }),
    holding('OLD', { backing: [{ product: 'Signal Strength', detail: 'Long', date: '2026-12-01' }] }),
  ]), null));
  assert.deepEqual(rows.ROOM.action, { kind: 'add', toPct: 4 });
  assert.equal(rows.ROOM.backing[0].isNew, true);
  assert.equal(rows.FULL.action, null);
  assert.equal(rows.SPLIT.action, null);
  assert.equal(rows.OLD.changed, false);
});

test('a product that closed and later listed the name again has not come off', () => {
  const rows = byTicker(buildPositioning(sheet([holding('BACK', {
    backing: [{ product: 'Real-Time Alert', detail: 'Long', date: '2026-12-20' }],
    closed: [{ product: 'Real-Time Alert', detail: 'Sell', date: '2026-12-10' }] })]), null));
  assert.deepEqual(rows.BACK.cameOff, []);
  assert.equal(rows.BACK.action, null);
});

test('range coverage is unknown when the ranges were not read or none is printed', () => {
  assert.equal(rangeCoverage(sheet([holding('A', { riskRange: range('2026-12-30') })], { rangesRead: false })), null);
  assert.equal(rangeCoverage(sheet([holding('A')])), null);
  assert.deepEqual(rangeCoverage(sheet([holding('A', { riskRange: range('2026-12-30') }), holding('B', { riskRange: range('2026-12-29') }),
    holding('W', { riskRange: range('2026-12-26', 'weekly') })])), { session: '2026-12-30', tickers: { A: true, B: false, W: true } });
});

test('the ledger records a Risk Range starting and ending between sessions, never on a first sighting', () => {
  const first = foldLedger(null, sheet([holding('A', { riskRange: range('2026-12-29') }), holding('B'), holding('C', { riskRange: range('2026-12-29') })]), '2026-12-29');
  assert.deepEqual(first.ledger.events, []);
  assert.equal(first.changed, true);
  // Later the same session: B's range arrives late (added), C's read fails (not an end).
  const late = foldLedger(first.ledger, sheet([holding('A', { riskRange: range('2026-12-29') }), holding('B', { riskRange: range('2026-12-29') }), holding('C')]), '2026-12-29');
  assert.deepEqual(late.ledger.events, [{ ticker: 'B', product: 'Risk Range', change: 'added', date: '2026-12-29' }]);
  // Next session: A is not in the new print; D is newly held.
  const next = foldLedger(late.ledger, sheet([holding('A', { riskRange: range('2026-12-29') }), holding('B', { riskRange: range('2026-12-30') }),
    holding('C', { riskRange: range('2026-12-30') }), holding('D', { riskRange: range('2026-12-30') })]), '2026-12-30');
  assert.deepEqual(next.ledger.events.slice(1), [{ ticker: 'A', product: 'Risk Range', change: 'removed', date: '2026-12-30' }]);
  assert.equal(next.ledger.session, '2026-12-30');
  // Ranges not out yet the morning after: nothing ends.
  const early = foldLedger(next.ledger, sheet([holding('A'), holding('B'), holding('C'), holding('D')]), '2026-12-31');
  assert.equal(early.changed, false);
  const rows = byTicker(buildPositioning(sheet([holding('A'), holding('B', { riskRange: range('2026-12-30') })]), next.ledger));
  assert.deepEqual(rows.A.cameOff, [{ product: 'Risk Range', detail: 'Ended', date: '2026-12-30', recent: true }]);
  assert.equal(rows.A.action, null, 'a range ending alone is shown, not acted on');
  assert.deepEqual(rows.B.added, [{ product: 'Risk Range', detail: '', date: '2026-12-29', isNew: true }]);
});

test('events older than 90 days leave the ledger', () => {
  const { ledger, changed } = foldLedger({ version: 1, session: '2026-09-01', coverage: {}, events: [
    { ticker: 'A', product: 'Risk Range', change: 'removed', date: '2026-09-01' }] }, sheet([], { rangesRead: false }), '2026-12-30');
  assert.deepEqual([ledger.events, changed], [[], true]);
});

test('the Roth follows its list: off-list holdings read Remove, missing list names read Add', () => {
  const view = buildPositioning(sheet([], { roth: { account: 'Roth IRA', asOf: '2026-12-29', product: 'Go-Anywhere Portfolio', publishedDate: '2026-12-29',
    rows: [{ ticker: 'GLD', side: 'long', weightPct: 40, status: 'backed', dateAdded: '2026-11-01' }, { ticker: 'XLE', side: 'long', weightPct: 10, status: 'none' }],
    notHeld: [{ ticker: 'UUP', side: 'long', dateAdded: '2026-12-28' }] } }), null);
  assert.deepEqual(view.roth.rows.map(row => [row.ticker, row.action?.kind || null]), [['GLD', null], ['XLE', 'remove'], ['UUP', 'add']]);
});

test('loadPositioning reads through the sidecar and saves the ledger beside the runtime references', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'positioning-')), 'ledger.json');
  const paths = [];
  const request = async (url) => { paths.push(url); return { ok: true, sheet: sheet([holding('A', { riskRange: range('2026-12-30') })]) }; };
  const view = await loadPositioning({ request, refresh: true, file });
  assert.deepEqual(paths, ['/internal/positioning?refresh=1']);
  assert.equal(view.rows[0].ticker, 'A');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).coverage, { A: true });
});

test('loadPositioning shows the last read at once, fetches a newer one behind it, and Refresh waits', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'positioning-')), 'ledger.json');
  let reads = 0;
  let clock = 0;
  const request = async () => { reads += 1; return { ok: true, sheet: sheet([holding(`T${reads}`)]) }; };
  const keep = {};
  const load = (refresh = false) => loadPositioning({ request, refresh, file, keep, now: () => clock });
  assert.equal((await load()).rows[0].ticker, 'T1');
  clock = 30_000;
  assert.equal((await load()).rows[0].ticker, 'T1');
  assert.equal(reads, 1);
  clock = 5 * 60_000;
  assert.equal((await load()).rows[0].ticker, 'T1');
  await keep.pending;
  assert.equal(reads, 2);
  assert.equal((await load()).rows[0].ticker, 'T2');
  assert.equal((await load(true)).rows[0].ticker, 'T3');
  clock = 60 * 60_000;
  assert.equal((await load()).rows[0].ticker, 'T4');
});
