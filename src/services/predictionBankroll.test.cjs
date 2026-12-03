const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bankroll, limitsFor, settleDay, ticketRoom, trackRollHigh, trackSettlementDays } = require('./predictionBankroll.cjs');

const line = (ticker, marketId, market, cost, closeTime, extra = {}) => ({ ticker, event: ticker.split('-').slice(0, 2).join('-'), marketId, market,
  side: 'NO', direction: 'SHORT', contracts: cost * 3, cost, bid: 0.4, closeTime, strike: 1, strikeType: 'greater', subtitle: `Above ${ticker.at(-1)}`, ...extra });
const held = [
  line('KXCOPPERD-26NOV3017-T1', 'copper', 'Copper', 100, '2026-11-30T22:00:00Z'),
  line('KXCOPPERMON-26NOV3017-T2', 'copper', 'Copper', 125, '2026-11-30T22:00:00Z'),
  line('KXSILVERD-26NOV3017-T3', 'silver', 'Silver', 100, '2026-11-30T22:00:00Z'),
  line('KXINXDIRY-26DEC31H1600-T4', 'sp500', 'S&P 500', 800, '2026-12-31T21:00:00Z', { bid: null }),
  line('KXCPIYOY-26NOV-T5', 'cpi', 'CPI YoY', 500, '2026-12-10T13:30:00Z'),
];

test('a line settles on its New York calendar day', () => {
  assert.equal(settleDay('2026-12-01T03:00:00Z'), '2026-11-30');
  assert.equal(settleDay(null), null);
});

test('bets group by category, market and settlement day; CPI stands apart from every other limit', () => {
  const book = bankroll({ account: 10_000, held });
  assert.deepEqual(book.groups.map((group) => [group.label, group.bets.map((bet) => `${bet.market} ${bet.day} ${bet.pct}`)]), [
    ['Metals', ['Copper 2026-11-30 2.25', 'Silver 2026-11-30 1']], ['Indices', ['S&P 500 2026-12-31 8']], ['CPI', ['CPI YoY 2026-12-10 5']]]);
  const [copper, silver] = book.groups[0].bets;
  // Copper's daily and month-end lines settle the same day: one bet, each line tagged, and over 1%.
  assert.deepEqual(copper.lines.map((item) => item.tag), ['day', 'month']);
  assert.equal(copper.over, true);
  assert.equal(silver.over, false);
  assert.equal(silver.lines[0].tag, undefined);
  assert.equal(book.groups[2].bets[0].over, false);
  assert.deepEqual(book.inPlay, { cost: 1125, pct: 11.25, room: 1375 });
  assert.deepEqual(book.separate, { label: 'CPI', cost: 500, pct: 5, room: 1500 });
  assert.deepEqual(book.dates.map((date) => [date.day, date.cost, date.room, date.sections.map((section) => section.label)]), [
    ['2026-11-30', 325, 475, ['Metals']], ['2026-12-10', 0, 800, ['CPI']], ['2026-12-31', 800, 0, ['Indices']]]);
  assert.equal(book.dates[1].separate, 500);
  // A line with no bid leaves its bet, its category and the total without a value.
  assert.equal(book.groups[1].pnl, null);
  assert.equal(book.total.pnl, null);
  assert.equal(book.total.cost, 1625);
  assert.ok(Math.abs(book.groups[0].pnl - (325 * 3 * 0.4 - 325)) < 1e-9);
});

test('the three limits halve while the roll is 20% below its high; CPI keeps its own', () => {
  assert.deepEqual(limitsFor(10_000, 12_000), { perBetPct: 1, perDatePct: 8, inPlayPct: 25, separatePct: 20, separateLabel: 'CPI', high: 12_000, halved: false });
  assert.deepEqual(limitsFor(9_600, 12_000), { perBetPct: 0.5, perDatePct: 4, inPlayPct: 12.5, separatePct: 20, separateLabel: 'CPI', high: 12_000, halved: true });
  assert.equal(limitsFor(10_000).high, 10_000);
});

test('a new ticket gets the smallest room left: its bet, its settlement date, then everything in play', () => {
  const book = bankroll({ account: 10_000, held });
  assert.deepEqual(ticketRoom(book, { marketId: 'gold', day: '2026-12-01' }), { pct: 1, reason: '1% a bet' });
  assert.deepEqual(ticketRoom(book, { marketId: 'silver', day: '2026-11-30' }), { pct: 0, reason: '1% a bet' });
  assert.deepEqual(ticketRoom(book, { marketId: 'copper', day: '2026-11-30' }), { pct: 0, reason: '1% a bet' });
  assert.deepEqual(ticketRoom(book, { marketId: 'gold', day: '2026-12-31' }), { pct: 0, reason: 'Thu, Dec 31 at 8% net' });
  const full = bankroll({ account: 10_000, held: [...held, line('KXBTCD-26DEC0417-T6', 'bitcoin', 'Bitcoin', 1300, '2026-12-04T22:00:00Z')] });
  assert.deepEqual(ticketRoom(full, { marketId: 'gold', day: '2026-12-01' }), { pct: 0.75, reason: '25% in play' });
  assert.deepEqual(ticketRoom(bankroll({ account: null, held }), { marketId: 'gold', day: '2026-12-01' }), { pct: 1, reason: '1% a bet' });
});

test('the roll high is kept in a file and only ever raised', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'roll-')), 'nested', 'high.json');
  assert.equal(trackRollHigh(null, 100), null);
  assert.equal(trackRollHigh(file, 100), 100);
  assert.equal(trackRollHigh(file, 80), 100);
  assert.equal(trackRollHigh(file, 130), 130);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).high, 130);
});

test('a settlement date is capped on its net: longs offset shorts, and a new ticket reads the room on its own side', () => {
  const close = '2026-12-04T21:00:00Z';
  const line = (ticker, marketId, direction, cost, side = direction === 'LONG' ? 'YES' : 'NO') => ({ ticker, event: ticker, marketId, market: marketId,
    side, direction, contracts: cost * 2, cost, bid: 0.5, closeTime: close, strike: 1, strikeType: 'greater' });
  const book = bankroll({ account: 10000, held: [line('KXCOPPERD-A', 'copper', 'SHORT', 400), line('KXSILVERD-A', 'silver', 'SHORT', 340),
    line('KXNATGASD-A', 'natgas', 'LONG', 110), line('KXMYSTERY-A', null, null, 50)] });
  const [date] = book.dates;
  // 9.0% gross: 7.4% short less 1.1% long, plus 0.5% with no direction, is 6.8% net short.
  assert.deepEqual([date.pct, date.shortPct, date.longPct, date.flatPct, date.side].map((value) => (typeof value === 'number' ? Math.round(value * 10) / 10 : value)),
    [9, 7.4, 1.1, 0.5, 'SHORT']);
  assert.equal(Math.round(date.netPct * 10) / 10, 6.8);
  assert.equal(Math.round(date.room), 120);
  assert.deepEqual(date.sections.map((section) => [section.label, section.side, section.buy]),
    [['Metals', 'SHORT', 'NO'], ['Energy', 'LONG', 'YES'], ['Other', null, 'NO']]);
  // Another short has 1.2% of the date left (the per-bet 1% binds first); a long has far more, so its bet limit binds.
  assert.deepEqual(ticketRoom(book, { marketId: 'gold', day: '2026-12-04', side: 'SHORT' }), { pct: 1, reason: '1% a bet' });
  const tight = bankroll({ account: 10000, held: [line('KXCOPPERD-A', 'copper', 'SHORT', 400), line('KXSILVERD-A', 'silver', 'SHORT', 370)] });
  assert.deepEqual(ticketRoom(tight, { marketId: 'gold', day: '2026-12-04', side: 'SHORT' }), { pct: 0.3, reason: 'Fri, Dec 4 at 8% net' });
  assert.deepEqual(ticketRoom(tight, { marketId: 'gold', day: '2026-12-04', side: 'LONG' }), { pct: 1, reason: '1% a bet' });
});

test('settled days are remembered: a date no longer held comes back as a past day', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settled-')), 'days.json');
  const day = (value) => ({ day: value, pct: 2, netPct: 2, side: 'SHORT', sections: [] });
  assert.deepEqual(trackSettlementDays(file, [day('2026-12-01'), day('2026-12-04')], '2026-12-01'), []);
  // Dec 1 has settled and left the book; Dec 4 is still held, so it is not a past day.
  assert.deepEqual(trackSettlementDays(file, [day('2026-12-04')], '2026-12-05').map((date) => date.day), ['2026-12-01']);
  assert.deepEqual(trackSettlementDays(file, [], '2026-12-05').map((date) => date.day), ['2026-12-01', '2026-12-04']);
  // Days older than the window are dropped; no file, no past days.
  assert.deepEqual(trackSettlementDays(file, [], '2027-03-01'), []);
  assert.deepEqual(trackSettlementDays(null, [day('2026-12-01')], '2026-12-05'), []);
});
