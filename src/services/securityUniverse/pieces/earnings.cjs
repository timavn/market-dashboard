'use strict';

const { available, unavailable, withStatus } = require('../fields.cjs');
const { listingSymbolOf } = require('./identity.cjs');

const SOURCE = 'Yahoo Finance';
const OPEN_MINUTE = 9 * 60 + 30;
const CLOSE_MINUTE = 16 * 60;

const emptyEarnings = reason => withStatus({ next: unavailable(reason, { source: SOURCE }) });
// Yahoo answered for this security, even if only to say it reports no earnings.
const earningsAnswered = piece => Boolean(piece?.next) && piece.next.reason !== 'piece-unavailable';

const clock = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function newYork(value) {
  const at = new Date(value ?? NaN);
  if (Number.isNaN(at.getTime())) return null;
  const part = Object.fromEntries(clock.formatToParts(at).map(({ type, value: text }) => [type, text]));
  return { day: `${part.year}-${part.month}-${part.day}`, minute: Number(part.hour) * 60 + Number(part.minute) };
}
// Midnight is Yahoo's way of giving a day without a time.
const sessionOf = minute => (minute === 0 ? null : minute < OPEN_MINUTE ? 'before-open' : minute >= CLOSE_MINUTE ? 'after-close' : null);

/** The next report as a Field. Past dates are the last report, not the next one, and only Yahoo's own word makes a date confirmed. */
function nextEarnings(row, { asOf, today }) {
  const meta = { source: SOURCE, asOf };
  if (!row) return unavailable('provider-returned-no-quote', meta);
  if (row.quoteType !== 'EQUITY') return unavailable('not-a-stock', meta);
  const first = newYork(row.start);
  const last = newYork(row.end) || first;
  if (!first || last.day < today) return unavailable('no-date-published', meta);
  return available({ date: first.day, endDate: last.day > first.day ? last.day : null, session: sessionOf(first.minute),
    estimated: row.estimated !== false }, meta);
}

// When each stock next reports. `loadEarningsDates(symbols)` resolves { checkedAt, rows } for Yahoo's listed tickers.
function createEarningsPiece({ loadEarningsDates, now = Date.now } = {}) {
  async function loadMany(symbols) {
    const listed = new Map(symbols.map(symbol => [symbol, listingSymbolOf(symbol)]));
    const { checkedAt, rows } = await loadEarningsDates([...new Set(listed.values())]);
    const bySymbol = new Map(rows.map(row => [row.symbol, row]));
    const today = newYork(now()).day;
    return new Map(symbols.map(symbol => [symbol, withStatus({ next: nextEarnings(bySymbol.get(listed.get(symbol)), { asOf: checkedAt, today }) })]));
  }
  return { loadMany, empty: emptyEarnings };
}

module.exports = { createEarningsPiece, earningsAnswered, emptyEarnings };
