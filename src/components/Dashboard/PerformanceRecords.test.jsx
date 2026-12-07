import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import PerformanceRecords from './PerformanceRecords';

const reply = (body) => jest.fn(async () => ({ ok: true, json: async () => body }));

afterEach(() => { delete global.fetch; });

test('an account whose daily values are still being rebuilt says so', async () => {
  global.fetch = reply({ account: 'roth', available: false, statementDate: '2026-12-03', reason: 'nav-history-building' });
  render(<PerformanceRecords view={{ section: 'performance', account: 'roth' }} />);
  expect(await screen.findByText(/still being rebuilt from IBKR statements/)).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith('/api/account-performance/roth', expect.anything());
});

test('Kalshi performance shows the periods, lines won and each market', async () => {
  global.fetch = reply({
    account: 'kalshi', available: true, lastSettled: '2026-12-04',
    totals: { pnl: 10, fees: 2, fills: 4, lines: 2, won: 1, lost: 1, winRatePct: 50, avgWin: 15, avgLoss: -5, openFills: 1, openLines: 1 },
    periods: [{ label: 'Last day', pnl: -5, from: '2026-12-04' }, { label: 'All', pnl: 10, from: '2026-12-03' }],
    curve: [{ date: '2026-12-03', cumulative: 15 }, { date: '2026-12-04', cumulative: 10 }],
    days: [{ date: '2026-12-04', pnl: -5, fills: 2, lines: 1, won: 0, lost: 1 }],
    byMarket: [{ key: 'gold', label: 'Gold', pnl: 15, fees: 1, fills: 2, lines: 1, won: 1, lost: 0 }],
  });
  render(<PerformanceRecords view={{ section: 'performance', account: 'kalshi' }} />);
  expect(await screen.findByText('1 of 2')).toBeInTheDocument();
  expect(screen.getByText('Gold')).toBeInTheDocument();
  screen.getAllByText('$5.00', { selector: 'strong' }).forEach((cell) => expect(cell).toHaveClass('is-negative'));
});

test('an account merges same-start periods, picks the longest window, shows its drawdown span and colors withdrawals red without signs', async () => {
  global.fetch = reply({
    account: 'individual', available: true, navSource: 'rebuilt', statementDate: '2026-12-03', asOf: '2026-12-03', value: 90, depositsNet: -20,
    periods: [{ label: '1D', returnPct: -10, pnl: -10, from: '2026-12-03', partial: false },
      { label: 'YTD', returnPct: 5, pnl: 5, from: '2026-12-01', partial: true }, { label: '1Y', returnPct: 5, pnl: 5, from: '2026-12-01', partial: true }],
    maxDrawdownPct: -18.18,
    curve: [{ date: '2026-12-01', cumulativePct: 0 }, { date: '2026-12-02', cumulativePct: 10 }, { date: '2026-12-03', cumulativePct: -10 }],
    days: [{ date: '2026-12-03', value: 90, flow: -20, pnl: -10, returnPct: -10 }, { date: '2026-12-02', value: 120, flow: 0, pnl: 10, returnPct: 10 },
      { date: '2026-12-01', value: 110, flow: 0, pnl: null, returnPct: null }],
  });
  render(<PerformanceRecords view={{ section: 'performance', account: 'individual' }} />);
  expect(await screen.findByText('All')).toBeInTheDocument();
  expect(screen.getByText('Dec 2 to Dec 3')).toBeInTheDocument();
  expect(screen.getByText('Net withdrawals')).toBeInTheDocument();
  expect(screen.getByText('2026')).toBeInTheDocument();
  expect(screen.getByText('$20.00', { selector: 'td' })).toHaveClass('is-negative');
  expect(screen.getByRole('tab', { name: /All/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('Sharpe')).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/[−+]\$|[−+]\d/);
  // Picking 1D narrows the ledger to that day.
  fireEvent.click(screen.getByRole('tab', { name: /1D/ }));
  expect(screen.getByRole('tab', { name: /1D/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByText('$110.00', { selector: 'td' })).toBeNull();
});
