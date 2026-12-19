import React from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import FuturesSheet, { formatContractPrice, formatRangeLevel } from './FuturesSheet';

const AT = '2026-12-18T14:50:00.000Z';
const empty = { contract: null, price: null, changes: { day: null, d15: null, m1: null, m3: null, m6: null }, published: null, tick: null, trade: null,
  trend: null, range: null, rangePrice: null, position: null, setup: { side: null, reason: null },
  volatility: { atr: null, atrPct: null, realized: null, implied: null }, perContract: { point: 50, notional: null, atr: null }, volume: null, next: null, positioning: null };
const board = () => ({ version: 1, groups: [{ id: 'rates', label: 'Rates', tab: 'Rates' }, { id: 'energy', label: 'Energy', tab: 'Energy' }], positioningDate: '2026-12-14',
  sourceStatus: { contractQuotes: 'ready', riskRanges: 'ready' }, rows: [
    { ...empty, id: 'ZN', group: 'rates', name: '10Y Treasury', format: { thirtySeconds: 2 }, contract: { symbol: 'ZNH27.CBT', month: 'Mar 27' }, price: { value: 106.15625, asOf: AT },
      changes: { day: -0.09, d15: 0.35, m1: 0, m3: 0.49, m6: -2.92 }, published: { label: '10Y yield', inverse: true },
      tick: { direction: 'NEUTRAL', ticker: 'UST', date: '2026-12-16' }, trade: { direction: 'BEARISH', date: '2026-12-08', source: 'Macro Show' }, trend: { direction: 'BEARISH', date: '2026-12-18', source: 'Risk Ranges' },
      range: { low: 4.78, high: 5.02, date: '2026-12-18' }, rangePrice: { value: 4.99 }, position: 0.875, setup: { side: 'LONG', reason: null },
      volatility: { atr: 0.56, atrPct: 0.53, realized: 5.7, implied: null }, perContract: { point: 1000, notional: 106156, atr: 560 }, volume: 520483,
      next: { symbol: 'ZNM27.CBT', month: 'Jun 27', pct: -0.014 }, positioning: { net: -648385, weekChange: 171747, zScore1Y: 2.4, reportDate: '2026-12-14', cohort: 'Non-commercial' } },
    { ...empty, id: 'CL', group: 'energy', name: 'WTI crude', format: { digits: 2 }, setup: { side: null, reason: 'Above range' } }] });
const reply = (body, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 503, json: async () => body });
const cell = (id, column) => document.querySelector(`tr[data-contract="${id}"] [data-column="${column}"]`);

beforeEach(() => { global.fetch = jest.fn(() => reply(board())); });
afterEach(() => { jest.useRealTimers(); delete global.fetch; });

test('Treasury prices read in points and 32nds, with part ticks cut to one digit as the exchange prints them', () => {
  expect(formatContractPrice(106.15625, { thirtySeconds: 2 })).toBe("106'05.0");
  expect(formatContractPrice(106.156, { thirtySeconds: 2 })).toBe("106'05.0");
  expect(formatContractPrice(101.80469, { thirtySeconds: 8 })).toBe("101'25.7");
  expect(formatContractPrice(101.99609375, { thirtySeconds: 8 })).toBe("101'31.8");
  expect(formatContractPrice(106.375, { thirtySeconds: 1 })).toBe("106'12");
  expect(formatContractPrice(106.9999, { thirtySeconds: 1 })).toBe("107'00");
  expect(formatContractPrice(0.006232, { digits: 6 })).toBe('0.006232');
  expect(formatContractPrice(null, { digits: 2 })).toBe('–');
  expect([6831, 160.7, 4.78, 1.088].map(formatRangeLevel)).toEqual(['6,831', '160.70', '4.78', '1.088']);
});

test('a row shows its month, unsigned moves, signals as published and the setup for the contract', async () => {
  render(<FuturesSheet />);
  await screen.findByText('10Y Treasury');
  expect(cell('ZN', 'last')).toHaveTextContent("106'05.0");
  expect(cell('ZN', 'day')).toHaveTextContent('0.09%');
  expect(cell('ZN', 'day')).toHaveClass('is-negative');
  expect(cell('ZN', 'm1')).toHaveTextContent('0.00%');
  expect(cell('ZN', 'm1')).not.toHaveClass('is-positive');
  expect(cell('ZN', 'published')).toHaveTextContent('10Y yieldinv');
  expect(cell('ZN', 'trade')).toHaveTextContent('↓');
  expect(cell('ZN', 'trade')).toHaveAttribute('title', 'Trade: Bearish · Macro Show · 2026-12-08');
  expect(cell('ZN', 'setup')).toHaveTextContent('Long');
  expect(cell('ZN', 'name').closest('tr')).toHaveClass('is-long');
  expect(within(cell('ZN', 'position')).getByRole('img')).toHaveTextContent('88%');
  expect(cell('ZN', 'atr2')).toHaveTextContent('1,120');
  expect(cell('ZN', 'next')).toHaveTextContent('-0.01%');
  expect(cell('ZN', 'next')).not.toHaveClass('is-negative');
  expect(cell('ZN', 'net')).toHaveTextContent('-648,385');
  expect(cell('ZN', 'z')).toHaveClass('is-extreme');
  expect(screen.getByText('CFTC speculators · Dec 14')).toBeInTheDocument();
  expect(screen.getByText('Dec 18 06:50 PT')).toBeInTheDocument();
});

test('a reading nobody publishes is a dash, never a neutral arrow or a zero', async () => {
  render(<FuturesSheet />);
  await screen.findByText('WTI crude');
  for (const column of ['month', 'last', 'day', 'm6', 'published', 'tick', 'trade', 'trend', 'low', 'high', 'position', 'setup', 'atrPct', 'realized', 'implied', 'notional', 'atr', 'atr2', 'volume', 'next', 'net', 'week', 'z']) {
    expect(cell('CL', column).textContent).toBe('–');
  }
  expect(cell('CL', 'setup')).toHaveAttribute('title', 'Above range');
});

test('a micro worth a tenth of a coin shows that, not zero', async () => {
  const sheet = board();
  sheet.groups.push({ id: 'crypto', label: 'Crypto', tab: 'Crypto' });
  sheet.rows.push({ ...empty, id: 'MET', group: 'crypto', name: 'Micro Ether', format: { digits: 1 }, price: { value: 1490.5, asOf: AT },
    perContract: { point: 0.1, notional: 149.05, atr: 11.6 } });
  global.fetch.mockImplementation(() => reply(sheet));
  render(<FuturesSheet />);
  await screen.findByText('Micro Ether');
  expect(cell('MET', 'point')).toHaveTextContent('0.1');
  expect(cell('MET', 'notional')).toHaveTextContent('149');
  expect(cell('MET', 'last')).toHaveTextContent('1,490.5');
  expect(cell('ZN', 'point')).toHaveTextContent('1,000');
});

test('a tab shows one asset class', async () => {
  render(<FuturesSheet />);
  await screen.findByText('WTI crude');
  fireEvent.click(screen.getByRole('button', { name: 'Energy' }));
  expect(screen.getByRole('button', { name: 'Energy' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('10Y Treasury')).not.toBeInTheDocument();
  expect(screen.getByText('WTI crude')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(screen.getByText('10Y Treasury')).toBeInTheDocument();
});

test('a failed refresh keeps the sheet and says so; a failed source is named', async () => {
  jest.useFakeTimers();
  global.fetch.mockImplementationOnce(() => reply({ ...board(), sourceStatus: { riskRanges: 'failed', cftc: 'ready' } }));
  render(<FuturesSheet />);
  await act(async () => { await jest.advanceTimersByTimeAsync(10); });
  expect(screen.getByRole('status')).toHaveTextContent('Not refreshed: Risk Ranges');
  global.fetch.mockImplementation(() => reply({ error: 'down' }, false));
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByText('10Y Treasury')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Not refreshed');
});

test('with nothing to show it reads Unavailable', async () => {
  global.fetch.mockImplementation(() => reply({ error: 'down' }, false));
  render(<FuturesSheet />);
  expect(await screen.findByText('Unavailable')).toBeInTheDocument();
});
