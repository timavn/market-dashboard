/**
 * Expected moves for the Kalshi board: each market's one-sigma move to settlement as Kalshi's own ladder prices it,
 * beside the same horizon's move from the options market (the market's volatility index) and from the last month's
 * realized volatility, and the implied-over-realized premium or discount.
 *
 * Units: percent of price, except Treasury yields, which read in basis points (MOVE is a basis-point index).
 * Time: crypto trades every hour of the year; everything else is given weekday hours only, 252 days a year, so an
 * event's horizon is the weekday time left to its close. A same-day index event therefore reads a little wide
 * against options (the cash session carries more of a day's variance than its share of the clock).
 */
const REALIZED_SESSIONS = 21;
const DAY_MS = 86_400_000;
const STEP_MS = 15 * 60_000;

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const etDay = (value) => (Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : null);
const isRates = (group) => group === 'rates';
const isCrypto = (group) => group === 'crypto';
const weekday = (ms) => !['Sat', 'Sun'].includes(new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }));

/** Annualized volatility of the last 21 (or `sessions`) daily changes before the quote's day: log returns in %, or yield changes in bp. */
function realizedVolReading(price, history, group, sessions = REALIZED_SESSIONS) {
  const day = etDay(price?.asOf);
  const closes = (history || [])
    .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(String(bar?.date || '')) && finite(bar.close) !== null && bar.close > 0 && (!day || bar.date < day))
    .sort((left, right) => left.date.localeCompare(right.date)).slice(-(sessions + 1));
  if (closes.length < sessions + 1) return null;
  const changes = closes.slice(1).map((bar, index) => (isRates(group)
    ? (bar.close - closes[index].close) * 100 : Math.log(bar.close / closes[index].close) * 100));
  const mean = changes.reduce((sum, value) => sum + value, 0) / changes.length;
  const sd = Math.sqrt(changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (changes.length - 1));
  if (!(sd > 0)) return null;
  return { value: sd * Math.sqrt(isCrypto(group) ? 365 : 252), unit: isRates(group) ? 'bp' : '%',
    sessions, through: closes.at(-1).date };
}

/** The time left to a close as a share of a trading year. */
function horizonYears(now, closeTime, group) {
  const [from, to] = [new Date(now).getTime(), Date.parse(closeTime)];
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  if (isCrypto(group)) return (to - from) / (365 * DAY_MS);
  let open = 0;
  for (let at = from; at < to; at += STEP_MS) if (weekday(at)) open += Math.min(STEP_MS, to - at);
  return open > 0 ? open / (252 * DAY_MS) : null;
}

const versus = (value, base) => (value !== null && base !== null && base > 0 ? (value / base - 1) * 100 : null);

/** One event's move: Kalshi's ladder sigma against options and realized volatility scaled to the same horizon. */
function eventMove({ duration, event, ladder, closeTime }, row, now) {
  const [sigma, centre] = [finite(ladder?.sigma), finite(ladder?.centre)];
  if (!(sigma > 0) || !(centre > 0)) return null;
  const years = horizonYears(now, closeTime, row.group);
  if (!years) return null;
  const scale = Math.sqrt(years);
  const kalshi = isRates(row.group) ? sigma * 100 : (sigma / centre) * 100;
  const implied = finite(row.volatility?.value);
  const realized = finite(row.realizedVol?.value);
  const options = implied === null ? null : implied * scale;
  return { duration, event, closes: closeTime, hours: (Date.parse(closeTime) - new Date(now).getTime()) / 3_600_000,
    lines: ladder.points ?? null, centre, kalshi, kalshiAnnual: kalshi / scale, options, realized: realized === null ? null : realized * scale,
    vsOptionsPct: versus(kalshi, options), vsRealizedPct: versus(kalshi, realized === null ? null : realized * scale) };
}

/** A market's expected-move block; null when it has neither a ladder nor an implied/realized pair. */
function expectedMoveReading(row, events, now = new Date()) {
  // CPI and GDP settle on a release, not a price path.
  if (['inflation', 'growth'].includes(row.group)) return null;
  const implied = finite(row.volatility?.value);
  const realized = finite(row.realizedVol?.value);
  const moves = (events || []).map((item) => eventMove(item, row, now)).filter(Boolean);
  if (!moves.length && (implied === null || realized === null)) return null;
  return { unit: isRates(row.group) ? 'bp' : '%', gauge: implied === null ? null : row.volatility.symbol, implied, realized,
    realizedSessions: row.realizedVol?.sessions ?? null, realizedThrough: row.realizedVol?.through ?? null,
    premiumPct: versus(implied, realized), events: moves };
}

module.exports = { REALIZED_SESSIONS, realizedVolReading, horizonYears, eventMove, expectedMoveReading };
