'use strict';

// Which US trading session outside the regular one is running, shared by the API and the browser so both
// agree on when a price is extended-hours (E), overnight (O) or simply closed (user-specified 2026-12-22).
const {
  US_EQUITY_PRE_MARKET_OPEN_MINUTES, addCalendarDays, hasUsEquityOvernightSession, isTradingDateKey,
  previousTradingDateKey, usEquityCloseMinutes,
} = require('./usEquityMarketCalendar.cjs');

const DAY_MINUTES = 24 * 60;
const REGULAR_OPEN_MINUTES = 9 * 60 + 30;
const POST_MARKET_MINUTES = 4 * 60;
const OVERNIGHT_OPEN_MINUTES = 21 * 60;
const FUTURE_TOLERANCE_MS = 60_000;

const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function newYorkClock(ms) {
  if (!Number.isFinite(ms)) return null;
  const parts = Object.fromEntries(clock.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute),
    seconds: Number(parts.second) };
}

/** The latest regular session that has closed. */
function lastClosedSession(nowMs = Date.now()) {
  const now = newYorkClock(nowMs);
  if (!now) return null;
  return isTradingDateKey(now.date) && now.minutes >= usEquityCloseMinutes(now.date) ? now.date : previousTradingDateKey(now.date);
}

/** { session: 'extended' | 'overnight', startedAt } while US stocks trade outside regular hours, otherwise null. */
function usEquityExtendedSession(nowMs = Date.now()) {
  const now = newYorkClock(nowMs);
  if (!now) return null;
  const { date, minutes, seconds } = now;
  const since = (session, elapsedMinutes) => ({ session, startedAt: Math.floor(nowMs / 1000) * 1000 - (elapsedMinutes * 60 + seconds) * 1000 });
  if (minutes >= OVERNIGHT_OPEN_MINUTES) {
    return hasUsEquityOvernightSession(addCalendarDays(date, 1)) ? since('overnight', minutes - OVERNIGHT_OPEN_MINUTES) : null;
  }
  if (!isTradingDateKey(date)) return null;
  if (minutes < US_EQUITY_PRE_MARKET_OPEN_MINUTES) {
    return hasUsEquityOvernightSession(date) ? since('overnight', minutes + DAY_MINUTES - OVERNIGHT_OPEN_MINUTES) : null;
  }
  if (minutes < REGULAR_OPEN_MINUTES) return since('extended', minutes - US_EQUITY_PRE_MARKET_OPEN_MINUTES);
  const close = usEquityCloseMinutes(date);
  return minutes >= close && minutes < close + POST_MARKET_MINUTES ? since('extended', minutes - close) : null;
}

/** An extended-hours price that may be shown now: traded in the session that is running. Otherwise null. */
function activeExtendedQuote(quote, nowMs = Date.now()) {
  const current = usEquityExtendedSession(nowMs);
  const observed = Date.parse(String(quote?.timestamp || ''));
  if (!current || quote?.session !== current.session || !(Number(quote.price) > 0) || !(Number(quote.officialClose) > 0)
    || !Number.isFinite(observed) || observed < current.startedAt || observed > nowMs + FUTURE_TOLERANCE_MS) return null;
  return quote;
}

module.exports = { activeExtendedQuote, lastClosedSession, newYorkClock, usEquityExtendedSession };
