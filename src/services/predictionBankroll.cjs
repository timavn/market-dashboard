'use strict';

// Bankroll limits for the Kalshi account (user-specified 2026-11-27), all measured on what a bet cost against the roll:
// a bet (one market on one settlement date, all its lines) is capped, each settlement date is capped, and so is
// everything in play. The settlement-date cap is on the net (user-specified 2026-12-02): that date's longs less its
// shorts, so offsetting bets leave room; a line with no direction counts toward the larger side. CPI is a separate bet with its own limit and counts toward none of the three. The three limits
// halve while the roll is a set share below its high. Read-only: this states room, it never places or blocks anything.
const fs = require('fs');
const path = require('path');
const UNIVERSE = require('../constants/predictionMarketUniverse.json');

const RULES = UNIVERSE.bankroll;
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The calendar day a line settles on, in New York. */
const settleDay = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? DAY.format(new Date(iso)) : null);
const seriesOf = (ticker) => String(ticker || '').split('-')[0];
const sum = (items, key) => items.reduce((total, item) => total + (item[key] || 0), 0);
const allOrNull = (values) => (values.includes(null) ? null : values.reduce((total, value) => total + value, 0));
const groupOf = (line) => UNIVERSE.markets.find((market) => market.id === line.marketId)?.group || 'other';

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) || []), item]);
  return groups;
}

/** Day, week, month or year: which of a market's events a line belongs to, said only when a bet mixes them. */
function tagOf(ticker, rules = RULES) {
  const series = seriesOf(ticker);
  if (rules.seriesTags?.[series]) return rules.seriesTags[series];
  const weekly = UNIVERSE.markets.some((market) => market.kalshi.weekly?.series === series && !market.kalshi.weekly.friday);
  return weekly ? 'week' : 'day';
}

/** The limits in force: halved while the roll sits the step-down share below its high. CPI's limit never moves. */
function limitsFor(account, rollHigh = null, rules = RULES) {
  const high = Math.max(account || 0, rollHigh || 0) || null;
  const halved = Boolean(account && high && account <= high * (1 - rules.stepDown.drawdownPct / 100));
  const scale = halved ? rules.stepDown.scale : 1;
  return { perBetPct: rules.perBetPct * scale, perDatePct: rules.perDatePct * scale, inPlayPct: rules.inPlayPct * scale,
    separatePct: rules.separate.pct, separateLabel: rules.separate.label, high, halved };
}

/**
 * The roll against its limits. `held` are the held lines ({ ticker, event, side, contracts, cost, bid, marketId, market,
 * direction, closeTime, subtitle, strike, strikeType }). Bets group by market and settlement day under their category.
 */
function bankroll({ account, held, rollHigh = null, rules = RULES }) {
  const limits = limitsFor(account, rollHigh, rules);
  const share = (value) => (account ? (value / account) * 100 : null);
  const room = (limitPct, cost) => (account ? Math.max(0, (account * limitPct) / 100 - cost) : null);
  const sections = [...UNIVERSE.sections, { id: 'other', label: 'Other' }];
  const label = new Map(sections.map((section) => [section.id, section.label]));
  const lines = held.map((line) => {
    const value = line.bid === null || line.bid === undefined ? null : line.bid * line.contracts;
    return { ...line, group: groupOf(line), day: settleDay(line.closeTime), value, name: line.market || seriesOf(line.ticker) };
  });
  const separate = (line) => line.group === rules.separate.section;
  const counted = lines.filter((line) => !separate(line));
  const totals = (items) => {
    const value = allOrNull(items.map((line) => line.value));
    const cost = sum(items, 'cost');
    return { cost, pct: share(cost), value, pnl: value === null ? null : value - cost, pays: sum(items, 'contracts') };
  };
  const groups = sections.map((section) => {
    const own = lines.filter((line) => line.group === section.id);
    const bets = [...groupBy(own, (line) => `${line.marketId || seriesOf(line.ticker)}|${line.day}`).values()].map((items) => {
      const first = items[0];
      const directions = [...new Set(items.map((line) => line.direction).filter(Boolean))];
      const mixed = new Set(items.map((line) => line.event)).size > 1;
      const bet = totals(items);
      return { market: first.name, marketId: first.marketId || null, day: first.day,
        direction: directions.length === 1 ? directions[0] : directions.length ? 'MIXED' : null,
        ...bet, over: !separate(first) && bet.pct !== null && bet.pct > limits.perBetPct + 0.05,
        lines: [...items].sort((left, right) => (left.strike ?? 0) - (right.strike ?? 0)).map((line) => ({ ticker: line.ticker,
          subtitle: line.subtitle || null, strike: line.strike ?? null, strikeType: line.strikeType || null,
          ...(mixed ? { tag: tagOf(line.ticker, rules) } : {}), side: line.side, direction: line.direction || null, contracts: line.contracts, cost: line.cost,
          bid: line.bid ?? null, value: line.value, pnl: line.value === null ? null : line.value - line.cost, pct: share(line.cost) })) };
    }).sort((left, right) => String(left.day || '9').localeCompare(String(right.day || '9')) || right.cost - left.cost);
    return { id: section.id, label: section.label, separate: section.id === rules.separate.section, ...totals(own), bets };
  }).filter((group) => group.bets.length);
  const wayOf = (line) => (line.direction === 'LONG' || line.direction === 'SHORT' ? line.direction : null);
  const dates = [...groupBy(lines.filter((line) => line.day), (line) => line.day)].map(([day, items]) => {
    const own = items.filter((line) => !separate(line));
    const cost = sum(own, 'cost');
    const apart = sum(items.filter(separate), 'cost');
    const long = sum(own.filter((line) => wayOf(line) === 'LONG'), 'cost');
    const short = sum(own.filter((line) => wayOf(line) === 'SHORT'), 'cost');
    const flat = cost - long - short;
    // The net: longs less shorts, with undirected bets added to whichever side is larger.
    const net = Math.abs(long - short) + flat;
    return { day, cost, pct: share(cost), longPct: share(long), shortPct: share(short), flatPct: share(flat),
      netPct: share(net), side: long > short ? 'LONG' : short > long ? 'SHORT' : null, room: room(limits.perDatePct, net),
      sections: [...groupBy(items, (line) => `${line.group}|${wayOf(line) || ''}`).values()].map((group) => ({
        label: label.get(group[0].group) || 'Other', side: wayOf(group[0]), pct: share(sum(group, 'cost')),
        // What was bought, when every line in it is the same: YES or NO.
        buy: new Set(group.map((line) => line.side)).size === 1 ? group[0].side || null : null })),
      ...(apart ? { separate: apart } : {}) };
  }).sort((left, right) => left.day.localeCompare(right.day));
  const inPlay = sum(counted, 'cost');
  const apart = sum(lines.filter(separate), 'cost');
  return { roll: account, limits,
    inPlay: { cost: inPlay, pct: share(inPlay), room: room(limits.inPlayPct, inPlay) },
    separate: { label: rules.separate.label, cost: apart, pct: share(apart), room: room(limits.separatePct, apart) },
    dates, groups, total: totals(lines) };
}

const dayLabel = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * The most a new ticket on `marketId` settling on `day` may be, as a share of the roll, and the limit that set it.
 * Without an account only the per-bet limit can be read.
 */
function ticketRoom(book, { marketId, day, side = null }) {
  const { limits } = book;
  const perBet = [limits.perBetPct, `${limits.perBetPct}% a bet`];
  if (book.roll === null || book.roll === undefined || !book.roll) return { pct: perBet[0], reason: perBet[1] };
  const bet = book.groups.flatMap((group) => group.bets).find((item) => item.marketId === marketId && item.day === day);
  const date = book.dates.find((item) => item.day === day);
  // What the date already carries on the ticket's side: its own side less the other, plus undirected bets.
  const [own, other] = side === 'LONG' ? [date?.longPct, date?.shortPct] : [date?.shortPct, date?.longPct];
  const carried = !date ? 0 : side === 'LONG' || side === 'SHORT' ? (own || 0) - (other || 0) + (date.flatPct || 0) : date.netPct || 0;
  const [pct, reason] = [
    [limits.perBetPct - (bet?.pct || 0), perBet[1]],
    [limits.perDatePct - carried, `${day ? dayLabel(day) : 'that date'} at ${limits.perDatePct}% net`],
    [limits.inPlayPct - (book.inPlay.pct || 0), `${limits.inPlayPct}% in play`],
  ].sort((left, right) => left[0] - right[0])[0];
  return { pct: Math.max(0, Math.round(pct * 100) / 100), reason };
}

/** The roll's high, kept in a local file: read it, raise it when the account is above it, and return the high. */
function trackRollHigh(file, account) {
  if (!file) return null;
  let high = null;
  try { high = Number(JSON.parse(fs.readFileSync(file, 'utf8')).high) || null; } catch { high = null; }
  if (Number.isFinite(account) && account > (high || 0)) {
    high = account;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify({ high, asOf: new Date().toISOString() })}\n`);
    } catch { /* The high is a convenience; an unwritable file leaves the limits at full size. */ }
  }
  return high;
}

/**
 * Settlement dates as last seen, kept in a local file beside the roll's high: Kalshi drops a position once it
 * settles, so the calendar's past days are read from here. Returns the remembered dates before `today` that are no
 * longer held.
 */
function trackSettlementDays(file, dates, today, { keepDays = 60 } = {}) {
  if (!file || !today) return [];
  let days = {};
  try { days = JSON.parse(fs.readFileSync(file, 'utf8')).days || {}; } catch { days = {}; }
  for (const date of dates || []) days[date.day] = date;
  const oldest = new Date(Date.parse(`${today}T12:00:00Z`) - keepDays * 86_400_000).toISOString().slice(0, 10);
  days = Object.fromEntries(Object.entries(days).filter(([day]) => day >= oldest).sort(([left], [right]) => left.localeCompare(right)));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ days })}\n`);
  } catch { /* The past days are a convenience; an unwritable file leaves them blank. */ }
  const held = new Set((dates || []).map((date) => date.day));
  return Object.values(days).filter((date) => date.day < today && !held.has(date.day));
}

module.exports = { RULES, bankroll, limitsFor, settleDay, tagOf, ticketRoom, trackRollHigh, trackSettlementDays };
