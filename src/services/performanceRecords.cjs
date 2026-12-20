'use strict';

// Performance and research records for the dock's Performance and Research windows. Pure functions over stored data:
// IBKR's own daily account values (Flex "Net Asset Value (NAV) in Base"), the stored Kalshi fills, and the stored
// contract snapshots. Nothing here forecasts: every figure is a measured past outcome.

const finite = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const round = (value, digits = 2) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const sum = (values) => values.reduce((total, value) => total + value, 0);

// A new account is funded within its first few stored days.
const FUNDING_DAYS = 5;

const etDay = (iso) => {
  const time = Date.parse(iso || '');
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : null;
};

/**
 * Daily account performance from IBKR's end-of-day account values and the account's deposits and withdrawals. A day's
 * return is its change in value less that day's net deposit, over the prior day's value; periods chain the daily returns
 * (time-weighted), so money moved in or out never counts as performance.
 */
function accountPerformance({ nav = [], flows = [], asOf = null } = {}) {
  const byDay = new Map();
  for (const row of nav) {
    const date = String(row?.date || '');
    const value = finite(row?.total);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && value !== null) byDay.set(date, value);
  }
  const flowByDay = new Map();
  for (const flow of flows) {
    const date = String(flow?.date || '');
    const amount = finite(flow?.amount);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && amount !== null) flowByDay.set(date, (flowByDay.get(date) || 0) + amount);
  }
  // An account counts from the day it was funded. Its first days (empty, or a few dollars of promotion) end where its
  // value jumps twentyfold, which only a transfer can do: positions moved in carry no deposit line to net out.
  let dates = [...byDay.keys()].sort();
  // Only the account's opening days can be that: once it holds real money, a bad low reading or a withdrawal followed
  // by a deposit is the same jump, and must not drop the history before it.
  const fundedAt = dates.reduce((start, date, index) => (
    index > 0 && index <= FUNDING_DAYS && dates.slice(0, index).every((earlier) => byDay.get(earlier) < 0.05 * byDay.get(date)) ? index : start), 0);
  dates = dates.slice(fundedAt);
  const days = [];
  for (let index = 0; index < dates.length; index += 1) {
    const date = dates[index];
    const value = byDay.get(date);
    if (index === 0) { days.push({ date, value, flow: flowByDay.get(date) || 0, pnl: null, returnPct: null }); continue; }
    const prior = byDay.get(dates[index - 1]);
    // Flows dated between two statement days belong to the later one.
    const flow = sum([...flowByDay].filter(([day]) => day > dates[index - 1] && day <= date).map(([, amount]) => amount));
    const pnl = value - prior - flow;
    days.push({ date, value, flow, pnl, returnPct: prior > 0 ? (pnl / prior) * 100 : null });
  }
  if (!days.length) return { available: false, asOf, days: [], periods: [] };
  const last = days.at(-1).date;
  const period = (label, from) => {
    const span = days.filter((day) => day.date > from && day.returnPct !== null);
    if (!span.length) return { label, returnPct: null, pnl: null, from: null };
    const growth = span.reduce((total, day) => total * (1 + day.returnPct / 100), 1);
    // A period reaching back past the first stored value covers only what is stored: say so, never pass it as whole.
    return { label, returnPct: (growth - 1) * 100, pnl: sum(span.map((day) => day.pnl)), from: span[0].date, partial: from < dates[0] };
  };
  const shift = (date, { days: dayCount = 0, months = 0, years = 0 }) => {
    // A month back from the 31st is the last day of the shorter month (Dec 31 → Nov 30), never the 1st of this one:
    // rolling over dropped the first days of the window, so 1M covered less than MTD.
    const moved = new Date(`${date}T12:00:00Z`);
    const day = moved.getUTCDate();
    moved.setUTCDate(1);
    moved.setUTCFullYear(moved.getUTCFullYear() - years, moved.getUTCMonth() - months);
    const monthEnd = new Date(Date.UTC(moved.getUTCFullYear(), moved.getUTCMonth() + 1, 0)).getUTCDate();
    moved.setUTCDate(Math.min(day, monthEnd) - dayCount);
    return moved.toISOString().slice(0, 10);
  };
  const prior = days.length > 1 ? days.at(-2).date : last;
  const periods = [
    period('1D', prior),
    period('1W', shift(last, { days: 7 })),
    period('MTD', shift(`${last.slice(0, 8)}01`, { days: 1 })),
    period('1M', shift(last, { months: 1 })),
    period('3M', shift(last, { months: 3 })),
    period('YTD', `${Number(last.slice(0, 4)) - 1}-12-31`),
    period('1Y', shift(last, { years: 1 })),
    // Everything stored. While the account is younger than a window, that window already is this one and the two
    // show as one tile; after a year of history this is the only tile that still reaches the funding day.
    period('All', '0000-00-00'),
  ];
  const values = days.map((day) => day.value);
  let peak = -Infinity;
  let drawdownPct = 0;
  let growth = 1;
  const curve = days.map((day) => {
    if (day.returnPct !== null) growth *= 1 + day.returnPct / 100;
    peak = Math.max(peak, growth);
    drawdownPct = Math.min(drawdownPct, (growth / peak - 1) * 100);
    return { date: day.date, value: day.value, cumulativePct: (growth - 1) * 100 };
  });
  return {
    available: true, asOf: asOf || last, value: values.at(-1), periods,
    maxDrawdownPct: drawdownPct, depositsNet: sum(days.slice(1).map((day) => day.flow)),
    curve, days: days.slice().reverse(),
  };
}

/**
 * Kalshi results from the stored fills. Each fill is scored to settlement (contracts × (paid − price) − fee), so a sell
 * and the buy it closes sum to the trade's real P&L; days and markets group fills by the line's close.
 */
function kalshiPerformance(fills = [], { markets = {} } = {}) {
  const settled = fills.filter((fill) => fill.status === 'settled' && finite(fill.pnl) !== null);
  const open = fills.filter((fill) => fill.status !== 'settled');
  const dayOf = (fill) => etDay(fill.closes || fill.settledAt) || etDay(fill.filledAt);
  const group = (rows, keyOf) => {
    const map = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      const entry = map.get(key) || { key, pnl: 0, fees: 0, fills: 0, lines: new Map() };
      entry.pnl += finite(row.pnl);
      entry.fees += finite(row.fee) || 0;
      entry.fills += 1;
      entry.lines.set(row.ticker, (entry.lines.get(row.ticker) || 0) + finite(row.pnl));
      map.set(key, entry);
    }
    return [...map.values()].map(({ lines, ...entry }) => ({
      ...entry, lines: lines.size, won: [...lines.values()].filter((pnl) => pnl > 0.005).length,
      lost: [...lines.values()].filter((pnl) => pnl < -0.005).length,
    }));
  };
  const daily = group(settled, dayOf).sort((left, right) => left.key.localeCompare(right.key));
  let running = 0;
  const curve = daily.map((day) => { running += day.pnl; return { date: day.key, pnl: day.pnl, cumulative: running }; });
  const lineTotals = group(settled, (fill) => fill.ticker);
  const byMarket = group(settled, (fill) => fill.market || fill.series || 'other')
    .map((entry) => ({ ...entry, label: markets[entry.key] || entry.key }))
    .sort((left, right) => right.pnl - left.pnl);
  const won = lineTotals.filter((line) => line.pnl > 0.005).length;
  const lost = lineTotals.filter((line) => line.pnl < -0.005).length;
  const lastDay = daily.at(-1)?.key || null;
  const fromDay = (from) => sum(daily.filter((day) => day.key >= from).map((day) => day.pnl));
  const monthStart = lastDay ? `${lastDay.slice(0, 8)}01` : null;
  return {
    available: settled.length > 0,
    firstFill: fills.map((fill) => fill.filledAt).filter(Boolean).sort()[0] || null,
    lastSettled: lastDay,
    totals: {
      pnl: sum(settled.map((fill) => finite(fill.pnl))), fees: sum(settled.map((fill) => finite(fill.fee) || 0)),
      fills: settled.length, lines: lineTotals.length, won, lost,
      winRatePct: won + lost ? (won / (won + lost)) * 100 : null,
      avgWin: won ? sum(lineTotals.filter((line) => line.pnl > 0.005).map((line) => line.pnl)) / won : null,
      avgLoss: lost ? sum(lineTotals.filter((line) => line.pnl < -0.005).map((line) => line.pnl)) / lost : null,
      openFills: open.length, openLines: new Set(open.map((fill) => fill.ticker)).size,
    },
    periods: lastDay ? [
      { label: 'Last day', pnl: daily.at(-1).pnl, from: lastDay },
      { label: 'MTD', pnl: fromDay(monthStart), from: monthStart },
      { label: 'All', pnl: sum(daily.map((day) => day.pnl)), from: daily[0].key },
    ] : [],
    curve,
    days: daily.slice(-30).reverse().map((day) => ({ date: day.key, pnl: day.pnl, fills: day.fills, lines: day.lines, won: day.won, lost: day.lost })),
    byMarket: byMarket.map(({ key, label, pnl, fees, fills: count, lines, won: wins, lost: losses }) => ({ key, label, pnl, fees, fills: count, lines, won: wins, lost: losses })),
  };
}

const BULL = 1;
const BEAR = -1;
const word = (value) => ({ BULLISH: BULL, LONG: BULL, BEARISH: BEAR, SHORT: BEAR })[String(value || '').toUpperCase()] || 0;

/**
 * The indicators studied: each reads one snapshot and names a direction (+1 up, −1 down, 0 none). A hit is a
 * settlement on that side of Kalshi's own centre at the time of the reading.
 */
const INDICATORS = [
  { key: 'setup', label: 'Setup', read: (r) => word(r.setupSide) },
  { key: 'tradeTrend', label: 'Trade = Trend', read: (r) => (r.tradeTrendAgree ? word(r.trend) : 0) },
  { key: 'trade', label: 'Trade', read: (r) => word(r.trade) },
  { key: 'trend', label: 'Trend', read: (r) => word(r.trend) },
  { key: 'tick', label: 'Tick', read: (r) => word(r.tick) },
  { key: 'rangeThird', label: 'Risk Range third', read: (r) => { const p = finite(r.position); return p === null ? 0 : p <= 1 / 3 ? BULL : p >= 2 / 3 ? BEAR : 0; } },
  { key: 'structureHigh', label: 'Highs', read: (r) => Math.sign(finite(r.structureHigh) || 0) },
  { key: 'structureLow', label: 'Lows', read: (r) => Math.sign(finite(r.structureLow) || 0) },
  { key: 'volume', label: 'Volume', read: (r) => ({ up: BULL, down: BEAR })[r.volumeDirection] || 0 },
  { key: 'research', label: 'Research', read: (r) => Math.sign((finite(r.research?.bullish) || 0) - (finite(r.research?.bearish) || 0)) },
];

/** The first reading of each event that has settled, with where it landed in Kalshi's expected moves. */
function firstReadings(snapshots) {
  const first = new Map();
  for (const item of snapshots) {
    if (item.kind !== 'contract-snapshot' || item.snapshot === 'fill') continue;
    const prior = first.get(item.event);
    if (!prior || item.takenAt < prior.takenAt) first.set(item.event, item);
  }
  return [...first.values()];
}

/** Hit rate and average landing, in Kalshi's expected moves, for each indicator, over each event's first reading. */
function contractResearch(snapshots = [], { asOf = null } = {}) {
  const readings = firstReadings(snapshots);
  const scored = readings.filter((item) => item.status === 'settled' && finite(item.realizedMoves) !== null);
  const study = (rows) => INDICATORS.map((indicator) => {
    const called = rows.map((item) => ({ item, side: indicator.read(item.readings || {}) })).filter(({ side }) => side);
    const landed = called.filter(({ item }) => Math.sign(item.realizedMoves) !== 0);
    const hits = landed.filter(({ item, side }) => Math.sign(item.realizedMoves) === side).length;
    return {
      key: indicator.key, label: indicator.label, calls: called.length,
      up: called.filter(({ side }) => side === BULL).length, down: called.filter(({ side }) => side === BEAR).length,
      hits, hitRatePct: landed.length ? (hits / landed.length) * 100 : null,
      avgMoves: called.length ? sum(called.map(({ item, side }) => side * item.realizedMoves)) / called.length : null,
    };
  });
  const above = scored.filter((item) => item.realizedMoves > 0).length;
  const below = scored.filter((item) => item.realizedMoves < 0).length;
  const sized = scored.filter((item) => item.decision?.sized && finite(item.ticketPnlPct) !== null);
  const groups = [...new Set(scored.map((item) => item.group).filter(Boolean))];
  const kinds = {};
  for (const item of snapshots) if (item.kind === 'contract-snapshot') kinds[item.snapshot] = (kinds[item.snapshot] || 0) + 1;
  return {
    asOf,
    sample: {
      snapshots: Object.values(kinds).reduce((total, count) => total + count, 0), kinds,
      events: readings.length, settled: scored.length, open: readings.filter((item) => item.status !== 'settled').length,
      first: snapshots.map((item) => item.marketDate).filter(Boolean).sort()[0] || null,
    },
    baseline: { above, below, abovePct: above + below ? (above / (above + below)) * 100 : null },
    indicators: study(scored),
    byGroup: groups.sort().map((group) => ({ group, events: scored.filter((item) => item.group === group).length,
      indicators: study(scored.filter((item) => item.group === group)) })),
    tickets: {
      sized: sized.length, pnlPct: sized.length ? sum(sized.map((item) => item.ticketPnlPct)) : null,
      won: sized.filter((item) => item.ticketPnlPct > 0).length, lost: sized.filter((item) => item.ticketPnlPct < 0).length,
    },
    recent: readings.sort((left, right) => right.takenAt.localeCompare(left.takenAt)).slice(0, 60).map((item) => ({
      event: item.event, label: item.label, group: item.group, duration: item.duration, takenAt: item.takenAt, closes: item.closes,
      setup: item.readings?.setupSide || null, trade: item.readings?.trade || null, trend: item.readings?.trend || null,
      tick: item.readings?.tick || null, sized: Boolean(item.decision?.sized), reason: item.decision?.reason || null,
      centre: finite(item.ladder?.centre), sigma: finite(item.ladder?.sigma), status: item.status,
      settleValue: finite(item.settleValue), realizedMoves: finite(item.realizedMoves), ticketPnlPct: finite(item.ticketPnlPct),
    })),
  };
}

module.exports = { INDICATORS, accountPerformance, contractResearch, etDay, firstReadings, kalshiPerformance, round };
