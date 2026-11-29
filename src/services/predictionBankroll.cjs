'use strict';

// Bankroll limits for the Kalshi account (user-specified 2026-11-27), all measured on what a bet cost against the roll:
// a bet (one market on one settlement date, all its lines) is capped, each settlement date is capped, and so is
// everything in play. CPI is a separate bet with its own limit and counts toward none of the three. The three limits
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
          ...(mixed ? { tag: tagOf(line.ticker, rules) } : {}), side: line.side, contracts: line.contracts, cost: line.cost,
          bid: line.bid ?? null, value: line.value, pnl: line.value === null ? null : line.value - line.cost, pct: share(line.cost) })) };
    }).sort((left, right) => String(left.day || '9').localeCompare(String(right.day || '9')) || right.cost - left.cost);
    return { id: section.id, label: section.label, separate: section.id === rules.separate.section, ...totals(own), bets };
  }).filter((group) => group.bets.length);
  const dates = [...groupBy(lines.filter((line) => line.day), (line) => line.day)].map(([day, items]) => {
    const cost = sum(items.filter((line) => !separate(line)), 'cost');
    const apart = sum(items.filter(separate), 'cost');
    return { day, cost, pct: share(cost), room: room(limits.perDatePct, cost),
      sections: [...groupBy(items, (line) => line.group)].map(([id, own]) => ({ label: label.get(id) || 'Other', pct: share(sum(own, 'cost')) })),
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
function ticketRoom(book, { marketId, day }) {
  const { limits } = book;
  const perBet = [limits.perBetPct, `${limits.perBetPct}% a bet`];
  if (book.roll === null || book.roll === undefined || !book.roll) return { pct: perBet[0], reason: perBet[1] };
  const bet = book.groups.flatMap((group) => group.bets).find((item) => item.marketId === marketId && item.day === day);
  const date = book.dates.find((item) => item.day === day);
  const [pct, reason] = [
    [limits.perBetPct - (bet?.pct || 0), perBet[1]],
    [limits.perDatePct - (date?.pct || 0), `${day ? dayLabel(day) : 'that date'} at ${limits.perDatePct}%`],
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

module.exports = { RULES, bankroll, limitsFor, settleDay, tagOf, ticketRoom, trackRollHigh };
