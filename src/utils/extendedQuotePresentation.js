import extendedSession from './usEquityExtendedSession.cjs';
import { SECURITIES_LIST } from '../constants/securitiesList';

const { activeExtendedQuote } = extendedSession;
const SESSION_NAMES = { extended: 'Extended hours', overnight: 'Overnight' };
const easternTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const level = (value) => Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The price a security trades at outside regular hours, ready to show: { price, session, label }. Null whenever the
// official price is the one to show: in regular hours, while the market is shut, or before the session's first trade.
export function extendedReading(quote, nowMs = Date.now()) {
  const active = activeExtendedQuote(quote, nowMs);
  if (!active) return null;
  const percent = (Number(active.price) / Number(active.officialClose) - 1) * 100;
  const move = `${percent > 0 ? '+' : ''}${percent.toFixed(2)}%`;
  return {
    price: Number(active.price),
    session: active.session,
    label: [`${SESSION_NAMES[active.session]} ${easternTime.format(new Date(active.timestamp))} ET`,
      active.implied ? `implied by ${active.basis}` : 'last trade, CNBC',
      `${move} since the ${level(active.officialClose)} close`].join(' · '),
  };
}

// Research names that share a ticker with an unrelated listed fund (USD, DAX, GOLD, BTC) must not borrow its price:
// a listed security is one named with its own ticker, a company, or one of the four listed under a plain name.
const LISTED = new Set(['BLOK', 'BMNR', 'IBIT', 'MARA'].concat(SECURITIES_LIST.filter(({ ticker, name }) => name.includes(`(${ticker})`)
  || /\b(?:Inc|Corp|Corporation|Co|Ltd|Company|Platforms)\b\.?/.test(name)).map(({ ticker }) => ticker)));
export const isListedResearchSecurity = (ticker) => LISTED.has(ticker);
