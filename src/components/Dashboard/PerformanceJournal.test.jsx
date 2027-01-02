import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import PerformanceJournal, { habitRows, periodStart } from './PerformanceJournal';

const stats = { trades: 3, wins: 2, losses: 1, total: 20, winRatePct: 66.7, avgWin: 20, avgLoss: -20, payoff: 1, profitFactor: 2, expectancy: 6.67, avgWinPct: 5, avgLossPct: -4, holdDaysWin: 3, holdDaysLoss: 20, commissions: 6 };
const habits = { holdDaysWin: 3, holdDaysLoss: 20, reentries: 2, reentriesWorse: 2, reentryRatePct: 66.7, exitsPerWeek: 1.5, executions: 6, tradingDays: 5, commissionSharePct: 12 };
const exit = (label, pnl, extra = {}) => ({ conId: label.length, label, ticker: label, side: 'long', date: '2026-06-21', holdDays: 4, returnPct: pnl / 10, pnl, beforeRecord: false, ...extra });
const group = label => ({ label, ...stats });
const JOURNAL = { account: 'individual', available: true, recordFrom: '2026-01-01', through: '2026-12-31', from: '2026-06-01', to: '2026-06-21', stats, habits, exitCount: 3,
  winners: [exit('WINA', 30), exit('WINB', 10, { beforeRecord: true, holdDays: null })], losers: [exit('LOSS', -20)],
  byTicker: [group('WINA')], byAssetClass: [group('Stock or fund')], bySide: [group('Long')], byMonth: [group('2026-06')], byHold: [group('1 to 5 days')], exits: [] };

beforeEach(() => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => JOURNAL })); });

test('periods start on the New York calendar', () => {
  const now = new Date('2027-01-01T03:00:00Z'); // still December 31 in New York
  expect([periodStart('1M', now), periodStart('3M', now), periodStart('YTD', now), periodStart('All', now)]).toEqual(['2026-11-30', '2026-09-30', '2026-01-01', null]);
});

test('the habit checks say what they found', () => {
  expect(habitRows(habits, 3).map(row => [row.habit, row.verdict, row.flagged])).toEqual([
    ['Selling winners early', 'Winners are sold sooner than losers', true],
    ['Buying back', '2 of them at a worse price than the exit', true],
    ['Overtrading', 'Commissions are 12.0% of gross profit and loss', true]]);
  expect(habitRows({ ...habits, holdDaysWin: 10, holdDaysLoss: 10, reentries: 0, reentriesWorse: 0, commissionSharePct: 2 }, 3).map(row => row.flagged)).toEqual([false, false, false]);
});

test('the journal shows the stat line, winners, losers and breakdowns, and a period asks again', async () => {
  render(<PerformanceJournal account="individual" />);
  const winners = within(await screen.findByRole('table', { name: 'Winners' }));
  expect(global.fetch).toHaveBeenCalledWith('/api/account-performance/individual/journal', expect.anything());
  expect(winners.getAllByRole('row').slice(1).map(row => row.textContent)).toEqual(['WINALongJun 214.0 d3.0%$30.00', 'WINBLongJun 21Before record1.0%$10.00']);
  expect(screen.getAllByText('Win rate')[0].parentElement).toHaveTextContent('67%');
  expect(screen.getByText('Profit factor').parentElement).toHaveTextContent('2.00');
  expect(within(screen.getByRole('table', { name: 'By month' })).getByText('Jun 2026')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'YTD' }));
  await screen.findByRole('table', { name: 'Winners' });
  expect(global.fetch.mock.calls.at(-1)[0]).toMatch(/\/journal\?from=\d{4}-01-01$/);
});

test('an account with no closed trades says so', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ account: 'roth', available: false }) }));
  render(<PerformanceJournal account="roth" />);
  expect(await screen.findByText('No closed trades in this period.')).toBeInTheDocument();
});
