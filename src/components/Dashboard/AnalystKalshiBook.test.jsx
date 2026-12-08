import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AnalystKalshiBook, { parseKalshiBook, settlementCalendar } from './AnalystKalshiBook';

const line = (ticker, subtitle, contracts, cost, bid, pct, tag) => ({ ticker, subtitle, strikeType: 'greater', side: 'NO', contracts, cost, bid,
  value: bid === null ? null : bid * contracts, pnl: bid === null ? null : bid * contracts - cost, pct, ...(tag ? { tag } : {}) });
const bankroll = {
  roll: 12360, limits: { perBetPct: 1, perDatePct: 8, inPlayPct: 25, separatePct: 20, separateLabel: 'CPI', high: 12360, halved: false },
  inPlay: { cost: 1365, pct: 11.04, room: 1725 }, separate: { label: 'CPI', cost: 400, pct: 3.24, room: 2072 },
  dates: [
    { day: '2026-11-30', cost: 381, pct: 3.08, longPct: 0, shortPct: 3.08, flatPct: 0, netPct: 3.08, side: 'SHORT', room: 608,
      sections: [{ label: 'Metals', side: 'SHORT', buy: 'NO', pct: 3.08 }] },
    { day: '2026-12-10', cost: 0, pct: 0, longPct: 0, shortPct: 0, flatPct: 0, netPct: 0, side: null, room: 989,
      sections: [{ label: 'CPI', side: 'LONG', buy: 'YES', pct: 3.24 }], separate: 400 },
    { day: '2026-12-31', cost: 984, pct: 7.96, longPct: 0, shortPct: 7.96, flatPct: 0, netPct: 7.96, side: 'SHORT', room: 5,
      sections: [{ label: 'Indices', side: 'SHORT', buy: 'NO', pct: 7.96 }] },
  ],
  groups: [
    { id: 'metals', label: 'Metals', separate: false, cost: 381, pct: 3.08, value: 384, pnl: 3, pays: 1151, bets: [
      { market: 'Copper', marketId: 'copper', day: '2026-11-30', direction: 'SHORT', cost: 257, pct: 2.08, over: true, value: 334, pnl: 77, pays: 738,
        lines: [line('C1', 'Above $5.52', 388, 124, 0.24, 1.0, 'day'), line('C2', 'Above $5.67', 350, 133, 0.69, 1.08, 'month')] },
      { market: 'Silver', marketId: 'silver', day: '2026-11-30', direction: 'SHORT', cost: 124, pct: 1.0, over: false, value: 50, pnl: -74, pays: 413,
        lines: [line('S1', 'Above $41.99', 413, 124, 0.12, 1.0)] }] },
    { id: 'indices', label: 'Indices', separate: false, cost: 984, pct: 7.96, value: null, pnl: null, pays: 716, bets: [
      { market: 'S&P 500', marketId: 'sp500', day: '2026-12-31', direction: 'SHORT', cost: 984, pct: 7.96, over: true, value: null, pnl: null, pays: 716,
        lines: [line('I1', '7,000 or above', 716, 984, null, 7.96)] }] },
    { id: 'inflation', label: 'CPI', separate: true, cost: 400, pct: 3.24, value: 500, pnl: 100, pays: 1000, bets: [
      { market: 'CPI YoY', marketId: 'cpi', day: null, direction: 'LONG', cost: 400, pct: 3.24, over: false, value: 500, pnl: 100, pays: 1000,
        lines: [{ ...line('P1', null, 1000, 400, 0.5, 3.24), side: 'YES', strike: 3.1 }] }] },
  ],
  total: { cost: 1765, pct: 14.28, value: null, pnl: null, pays: 2867 },
};
const parsed = extra => parseKalshiBook(JSON.stringify({ atRisk: 1765, bankroll: { ...bankroll, ...extra } }));

beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-11-28T18:00:00Z')));
afterEach(() => jest.useRealTimers());

test('parses only a book that carries the bankroll', () => {
  expect(parseKalshiBook('{}')).toBeNull();
  expect(parseKalshiBook(JSON.stringify({ atRisk: 0 }))).toBeNull();
  expect(parsed()).toMatchObject({ roll: 12360, dates: expect.any(Array) });
});

test('the calendar runs from this week to the last settlement, weekdays only unless something settles on a weekend', () => {
  const weekdays = settlementCalendar(bankroll.dates, '2026-11-28');
  expect(weekdays.columns).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  // Saturday with nothing settling this weekend: the finished week is skipped.
  expect(weekdays.rows.map(week => week[0].day)).toEqual(['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
  expect(weekdays.rows[0][0].entry.pct).toBe(3.08);
  const midweek = settlementCalendar(bankroll.dates, '2026-11-25');
  expect(midweek.rows[0].map(cell => [cell.day.slice(8), cell.past, cell.today])).toEqual([['23', true, false], ['24', true, false],
    ['25', false, true], ['26', false, false], ['27', false, false]]);
  expect(settlementCalendar([{ day: '2026-11-29', cost: 1, pct: 1, sections: [] }], '2026-11-28').rows[0][0].day).toBe('2026-11-23');
  const saturday = settlementCalendar([{ day: '2026-12-05', cost: 1, pct: 1, sections: [] }], '2026-11-30');
  expect(saturday.columns).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  expect(saturday.rows).toHaveLength(1);
  expect(saturday.rows[0][5].entry.day).toBe('2026-12-05');
  const sunday = settlementCalendar([{ day: '2026-12-06', cost: 1, pct: 1, sections: [] }], '2026-11-30');
  expect(sunday.columns).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sun']);
  // A date past six weeks is listed under the grid, not drawn.
  const far = settlementCalendar([{ day: '2027-03-31', cost: 1, pct: 1, sections: [] }], '2026-11-30');
  expect(far.rows).toHaveLength(1);
  expect(far.later.map(date => date.day)).toEqual(['2027-03-31']);
});

test('the card leads with the room left, then the calendar, then bets by category, market and line', () => {
  render(<AnalystKalshiBook book={parsed()} />);
  const card = screen.getByRole('region', { name: 'Account' });
  expect([...card.querySelector('.analyst-book__figures').children].map(cell => cell.textContent))
    .toEqual(['Avail$1,725', 'Acct$12,360', '1%$124', 'Current11.0% / 25%', 'Net day0.0% / 8%', 'CPI3.2% / 20%']);
  const calendar = screen.getByRole('table', { name: 'Settlement calendar' });
  expect(within(calendar).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  // Every day is a button. A day with bets reads in three tiers: its net in its side's colour, each category one
  // character in, then that category's markets two in. CPI settles apart.
  const days = within(calendar).getAllByRole('button');
  expect(days).toHaveLength(25);
  expect(days.map(cell => cell.textContent).filter(text => text.includes('.') && !/^\D*\d+0\.0%$/.test(text)))
    .toEqual(['Nov 303.1%(3.1%)Metals3.1Copper2.1Silver1.0', '100.0%CPI3.2', '318.0%(8.0%)Indices8.0S&P 5008.0']);
  expect(within(days[0]).getByText('Metals').parentElement).toHaveClass('is-tier2');
  expect(within(days[0]).getByText('Copper').parentElement).toHaveClass('is-tier3');
  expect(within(calendar).getByText('3.1%')).toHaveClass('is-negative');
  expect(within(calendar).getAllByRole('cell')[1]).toHaveTextContent('Dec 10.0%');
  expect(calendar.querySelectorAll('td.analyst-book__day')).toHaveLength(25);
  // The detail opens on the first day still to settle.
  expect(within(screen.getByRole('table', { name: 'Mon, Nov 30 bets' })).getAllByRole('row').map(row => row.textContent))
    .toEqual(['Mon, Nov 303.1%', 'MetalsNo3.1%$381', 'Copper2.1%$257', 'Silver1.0%$124']);
  // A day with nothing settling opens too, and says so.
  fireEvent.click(within(calendar).getByRole('button', { name: 'Show Thu, Dec 17' }));
  expect(within(screen.getByRole('table', { name: 'Thu, Dec 17 bets' })).getAllByRole('row').map(row => row.textContent))
    .toEqual(['Thu, Dec 170.0%', 'No bets settle this day']);
  const ledger = screen.getByRole('table', { name: 'Bets' });
  expect(within(ledger).getAllByRole('columnheader').map(cell => cell.textContent))
    .toEqual(['Bet', 'Buy', 'Contracts', 'Cost', 'Market', 'Size', 'P&L', 'Pays']);
  // Asset classes start folded to their summary rows.
  const rowsText = () => within(ledger).getAllByRole('row').slice(1).map(row => row.textContent);
  expect(rowsText()).toEqual(['▸MetalsShort1,1513.1%+$39.3%', '▸IndicesShort7168.0%N/A5.8%', '▸CPI · separateLong1,0003.2%+$1008.1%', 'All bets14.3%N/A23.2%']);
  // An open one lists its settlement dates, each with its bets and their lines.
  fireEvent.click(within(ledger).getByRole('button', { name: /Metals/ }));
  fireEvent.click(within(ledger).getByRole('button', { name: /CPI/ }));
  expect(rowsText()).toEqual([
    '▾MetalsShort1,1513.1%+$39.3%',
    'Mon, Nov 30Short3.1%+$39.3%',
    'CopperShort2.1%+$776.0%',
    'Above $5.52 · dayNo38832¢24¢1.0%−$313.1%',
    'Above $5.67 · monthNo35038¢69¢1.1%+$1082.8%',
    'SilverShort1.0%−$743.3%',
    'Above $41.99No41330¢12¢1.0%−$743.3%',
    '▸IndicesShort7168.0%N/A5.8%',
    '▾CPI · separateLong1,0003.2%+$1008.1%',
    'Awaiting settlementLong3.2%+$1008.1%',
    'CPI YoYLong3.2%+$1008.1%',
    'Above 3.1Yes1,00040¢50¢3.2%+$1008.1%',
    'All bets14.3%N/A23.2%',
  ]);
  // A bet over 1% of the roll shows its size in red; CPI never does.
  expect(within(within(ledger).getByText('Copper').closest('tr')).getByText('2.1%')).toHaveClass('is-negative');
  expect(within(within(ledger).getByText('Silver').closest('tr')).getAllByText('1.0%')[0]).not.toHaveClass('is-negative');
  fireEvent.click(within(ledger).getByRole('button', { name: /Metals/ }));
  expect(within(ledger).queryByText('Copper')).toBeNull();
});

test('a day reads net of its sides, tints when the net is over the limit, and opens in the detail when picked', () => {
  const mixed = { day: '2026-11-30', cost: 1050, pct: 8.5, longPct: 1.1, shortPct: 7.4, flatPct: 0, netPct: 6.3, side: 'SHORT', room: 210,
    sections: [{ label: 'Energy', side: 'LONG', buy: 'YES', pct: 1.1 }, { label: 'Metals', side: 'SHORT', buy: 'NO', pct: 4 },
      { label: 'Rates', side: 'SHORT', buy: 'NO', pct: 2.3 }, { label: 'Crypto', side: 'SHORT', buy: 'NO', pct: 1.1 }] };
  const over = { day: '2026-12-01', cost: 1360, pct: 11, longPct: 0, shortPct: 11, flatPct: 0, netPct: 11, side: 'SHORT', room: 0,
    sections: [{ label: 'Indices', side: 'SHORT', buy: 'NO', pct: 10 }, { label: 'Energy', side: 'SHORT', buy: 'NO', pct: 1 }] };
  render(<AnalystKalshiBook book={parsed({ dates: [mixed, over], groups: [], limits: { ...bankroll.limits, halved: true, high: 16000 } })} />);
  const calendar = screen.getByRole('table', { name: 'Settlement calendar' });
  const [first, second] = within(calendar).getAllByRole('button');
  // 8.5% gross is 6.3% net short: the shorts lead, largest first, then the long.
  expect(first).toHaveTextContent('Nov 306.3%(8.5%)Metals4.0Rates2.3Crypto1.1Energy1.1');
  expect(within(first).getByText('Energy').parentElement).toHaveClass('is-positive');
  expect(first.closest('td')).not.toHaveClass('is-over-short');
  expect(second.closest('td')).toHaveClass('is-over-short');
  expect(first.closest('td')).toHaveClass('is-selected');
  fireEvent.click(second);
  expect(second.closest('td')).toHaveClass('is-selected');
  expect(within(screen.getByRole('table', { name: 'Tue, Dec 1 bets' })).getAllByRole('row').map(row => row.textContent))
    .toEqual(['Tue, Dec 111.0%', 'IndicesNo10.0%$1,236', 'EnergyNo1.0%$124']);
  expect(screen.getByRole('region', { name: 'Account' })).toHaveTextContent('−$3,640 from high · limits halved');
  expect(screen.getByText('No open bets.')).toBeInTheDocument();
  expect(screen.queryByRole('table', { name: 'Bets' })).toBeNull();
});

test('a category held both ways reads once, at its net, with a market held both ways under it once per side, the two together', () => {
  const day = '2026-12-01';
  const date = { day, cost: 430, pct: 3.5, longPct: 0.5, shortPct: 3.0, flatPct: 0, netPct: 2.5, side: 'SHORT', room: 680,
    sections: [{ label: 'Crypto', side: 'SHORT', buy: 'NO', pct: 3.0 }, { label: 'Crypto', side: 'LONG', buy: 'YES', pct: 0.5 }] };
  const groups = [{ id: 'crypto', label: 'Crypto', separate: false, cost: 430, pct: 3.5, value: null, pnl: null, pays: 900, bets: [
    { market: 'Ethereum', marketId: 'eth', day, direction: 'MIXED', cost: 245, pct: 2.0, over: false, value: null, pnl: null, pays: 500,
      lines: [line('E1', 'Above 1,360', 200, 184, null, 1.5), { ...line('E2', 'Above 1,480', 100, 61, null, 0.5), side: 'YES' }] },
    { market: 'Solana', marketId: 'sol', day, direction: 'SHORT', cost: 185, pct: 1.5, over: false, value: null, pnl: null, pays: 400,
      lines: [line('S1', 'Above 60', 400, 185, null, 1.5)] }] }];
  render(<AnalystKalshiBook book={parsed({ dates: [date], groups })} />);
  const cell = screen.getByRole('button', { name: 'Show Tue, Dec 1' });
  const rows = [...cell.querySelectorAll('.analyst-book__in')].map(row => [row.textContent, row.className.replace('analyst-book__in ', '')]);
  expect(rows).toEqual([['Crypto2.5', 'is-tier2 is-negative'], ['Ethereum1.5', 'is-tier3 is-negative'], ['Ethereum0.5', 'is-tier3 is-positive'],
    ['Solana1.5', 'is-tier3 is-negative']]);
  fireEvent.click(cell);
  expect(screen.getByRole('table', { name: 'Tue, Dec 1 bets' })).toHaveTextContent('Crypto2.5%$309Ethereum1.5%$184Ethereum0.5%$61Solana1.5%$185');
});

test('a day with more lines than its square holds opens downward from an arrow; a day that fits has none', () => {
  const tall = jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function measured() {
    return this.classList.contains('analyst-book__square') && this.textContent.includes('Indices') ? 120 : 60;
  });
  const room = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(74);
  render(<AnalystKalshiBook book={parsed()} />);
  expect(screen.queryByRole('button', { name: 'Expand Mon, Nov 30' })).toBeNull();
  const arrow = screen.getByRole('button', { name: 'Expand Thu, Dec 31' });
  expect(arrow).toHaveAttribute('aria-expanded', 'false');
  expect(arrow.closest('td')).not.toHaveClass('is-open');
  fireEvent.click(arrow);
  expect(arrow.closest('td')).toHaveClass('is-open');
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Thu, Dec 31' }));
  expect(arrow.closest('td')).not.toHaveClass('is-open');
  tall.mockRestore();
  room.mockRestore();
});

test('settled days stay on the calendar in grey; a report saved before the net limit reads its gross', () => {
  jest.setSystemTime(new Date('2026-12-02T18:00:00Z'));
  const past = [{ day: '2026-11-30', pct: 3.08, netPct: 3.08, side: 'SHORT', sections: [{ label: 'Metals', side: 'SHORT', buy: 'NO', pct: 3.08 }] }];
  const legacy = { day: '2026-12-04', cost: 500, pct: 4.1, room: 489, sections: [{ label: 'Metals', pct: 4.1 }] };
  render(<AnalystKalshiBook book={parsed({ past, dates: [legacy], groups: [] })} />);
  const calendar = screen.getByRole('table', { name: 'Settlement calendar' });
  const [settled, open] = within(calendar).getAllByRole('button').filter(cell => /Metals/.test(cell.textContent));
  expect(settled).toHaveTextContent('Nov 303.1%(3.1%)Metals3.1');
  expect(settled.closest('td')).toHaveClass('is-past');
  expect(within(settled).getByText('3.1%')).toHaveClass('is-muted');
  expect(open).toHaveTextContent('44.1%Metals4.1');
  expect(screen.getByRole('table', { name: 'Fri, Dec 4 bets' })).toHaveTextContent('Metals4.1%$507');
});

test('inside the Analyst window the Account panel takes a fifth of the bets panel and the window moves right by it', () => {
  const frame = { left: 415, right: 1313, top: 9, height: 918, width: 898, bottom: 927 };
  const rect = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measured() {
    return this.classList.contains('analyst-panel') ? frame : { left: 0, right: 0, top: 0, height: 0, width: 0, bottom: 0 };
  });
  const width = window.innerWidth;
  window.innerWidth = 1728;
  const { container, unmount } = render(<div className="dashboard-workspace-window"><div className="analyst-panel"><article><AnalystKalshiBook book={parsed()} /></article></div></div>);
  const [left, right] = container.querySelectorAll('.analyst-panel > aside.analyst-book-rail');
  // 395 a side becomes 474 and 316; the outer edges stay where they were.
  expect(left).toHaveStyle({ left: '8px', width: '474px' });
  expect(right).toHaveStyle({ left: '1404px', width: '316px' });
  const frameWindow = container.querySelector('.dashboard-workspace-window');
  expect(frameWindow.style.getPropertyValue('--analyst-window-shift')).toBe('79px');
  unmount();
  expect(frameWindow.style.getPropertyValue('--analyst-window-shift')).toBe('');
  window.innerWidth = width;
  rect.mockRestore();
});

test('with room either side of the Analyst window the bankroll docks left and the bets right; without it they read in the report', () => {
  const frame = { left: 415, right: 1313, top: 9, height: 918, width: 898, bottom: 927 };
  const rect = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measured() {
    return this.classList.contains('analyst-panel') ? frame : { left: 0, right: 0, top: 0, height: 0, width: 0, bottom: 0 };
  });
  const width = window.innerWidth;
  window.innerWidth = 1728;
  const { container } = render(<div className="analyst-panel"><article><h2>Bankroll</h2><AnalystKalshiBook book={parsed()} /></article></div>);
  const [left, right] = container.querySelectorAll('.analyst-panel > aside.analyst-book-rail');
  expect(left).toHaveStyle({ left: '8px', top: '9px', width: '395px', height: '918px' });
  expect(right).toHaveStyle({ left: '1325px', width: '395px' });
  expect(within(left).getByRole('table', { name: 'Settlement calendar' })).toBeInTheDocument();
  expect(within(left).getByLabelText('Account limits')).toHaveTextContent('Avail$1,725');
  expect(within(right).getByRole('table', { name: 'Bets' })).toHaveTextContent('BetBuyQtyCostMarketSizeP&LPays');
  // Only the anchor stays in the report, so the report ends with its last section.
  expect(container.querySelector('article .analyst-book')).toBeNull();
  expect(container.querySelector('article h2 + .analyst-book-anchor')).not.toBeNull();
  // A narrower viewport leaves no room beside the window.
  window.innerWidth = 1400;
  fireEvent(window, new Event('resize'));
  expect(container.querySelector('aside.analyst-book-rail')).toBeNull();
  expect(within(container.querySelector('article')).getByRole('table', { name: 'Bets' })).toHaveTextContent('BetBuyContractsCost');
  window.innerWidth = width;
  rect.mockRestore();
});
