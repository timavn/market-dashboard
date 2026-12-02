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
    { day: '2026-11-30', cost: 381, pct: 3.08, room: 608, sections: [{ label: 'Metals', pct: 3.08 }] },
    { day: '2026-12-10', cost: 0, pct: 0, room: 989, sections: [{ label: 'CPI', pct: 3.24 }], separate: 400 },
    { day: '2026-12-31', cost: 984, pct: 7.96, room: 5, sections: [{ label: 'Indices', pct: 7.96 }] },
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
  const card = screen.getByRole('region', { name: 'Bankroll' });
  expect([...card.querySelector('.analyst-book__figures').children].map(cell => cell.textContent))
    .toEqual(['Available$1,725', 'Account$12,360', 'Current11.0% of 25%', 'CPI3.2% of 20%', 'Daily8% $989', 'Bet1% $124']);
  const calendar = screen.getByRole('table', { name: 'Settlement calendar' });
  expect(within(calendar).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const settling = [...calendar.querySelectorAll('td.is-settling')].map(cell => cell.textContent);
  // CPI settles apart: its day shows nothing against the per-date limit and CPI against its own.
  expect(settling).toEqual(['Nov 303.1% of 8%Metals 3.1%', '100.0% of 8%CPI 3.2% of 20%', '318.0% of 8%Indices 8.0%']);
  // Every day still to settle shows its share of the per-date limit, an empty one at zero.
  expect(within(calendar).getAllByRole('cell')[1]).toHaveTextContent('Dec 10.0% of 8%');
  expect(calendar.querySelectorAll('td.analyst-book__day')).toHaveLength(25);
  const ledger = screen.getByRole('table', { name: 'Bets' });
  expect(within(ledger).getAllByRole('columnheader').map(cell => cell.textContent))
    .toEqual(['Bet', 'Buy', 'Contracts', 'Cost', 'Market', 'Size', 'P&L', 'Pays']);
  expect(within(ledger).getAllByRole('row').slice(1).map(row => row.textContent)).toEqual([
    'MetalsShort1,1513.1%+$39.3%',
    'Copper · Mon, Nov 30Short2.1%+$776.0%',
    'Above $5.52 · dayNo38832¢24¢1.0%−$313.1%',
    'Above $5.67 · monthNo35038¢69¢1.1%+$1082.8%',
    'Silver · Mon, Nov 30Short1.0%−$743.3%',
    'Above $41.99No41330¢12¢1.0%−$743.3%',
    'IndicesShort7168.0%N/A5.8%',
    'S&P 500 · Thu, Dec 31Short8.0%N/A5.8%',
    '7,000 or aboveNo716137¢N/A8.0%N/A5.8%',
    'CPI · separateLong1,0003.2%+$1008.1%',
    'CPI YoY · awaiting settlementLong3.2%+$1008.1%',
    'Above 3.1Yes1,00040¢50¢3.2%+$1008.1%',
    'All bets14.3%N/A23.2%',
  ]);
  // A bet over 1% of the roll shows its size in red; CPI never does.
  expect(within(within(ledger).getByText('Copper').closest('tr')).getByText('2.1%')).toHaveClass('is-negative');
  expect(within(within(ledger).getByText('Silver').closest('tr')).getAllByText('1.0%')[0]).not.toHaveClass('is-negative');
});

test('a crowded day folds behind a plus that opens the square; halved limits and no bets say so', () => {
  const crowded = { day: '2026-11-30', cost: 900, pct: 9.1, room: 0,
    sections: [{ label: 'Metals', pct: 3 }, { label: 'Crypto', pct: 2 }, { label: 'Rates', pct: 2.1 }, { label: 'Energy', pct: 2 }] };
  render(<AnalystKalshiBook book={parsed({ dates: [crowded], groups: [], limits: { ...bankroll.limits, halved: true, high: 16000 } })} />);
  const square = screen.getByRole('table', { name: 'Settlement calendar' }).querySelector('td.is-settling');
  expect(square).toHaveTextContent('Nov 309.1% of 8%Metals 3.0%Rates 2.1%+');
  expect(within(square).getByText('9.1%')).toHaveClass('is-negative');
  fireEvent.click(within(square).getByRole('button', { name: 'Show all of Mon, Nov 30' }));
  expect(square).toHaveClass('is-open');
  expect(square).toHaveTextContent('Metals 3.0%Rates 2.1%Crypto 2.0%Energy 2.0%−');
  expect(screen.getByRole('region', { name: 'Bankroll' })).toHaveTextContent('Account$12,360 −$3,640 from high · limits halved');
  expect(screen.getByText('No open bets.')).toBeInTheDocument();
  expect(screen.queryByRole('table', { name: 'Bets' })).toBeNull();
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
  expect(left).toHaveStyle({ left: '8px', top: '9px', width: '395px', maxHeight: '918px' });
  expect(right).toHaveStyle({ left: '1325px', width: '395px' });
  expect(within(left).getByRole('table', { name: 'Settlement calendar' })).toBeInTheDocument();
  expect(within(left).getByLabelText('Bankroll limits')).toHaveTextContent('Available$1,725');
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
