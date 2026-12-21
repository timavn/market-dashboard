import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, waitFor } from '@testing-library/react';
import { MarketDataService } from '../../services/api/marketDataService';
import ExposureTree, { columnsOf } from './ExposureTree';

jest.mock('../../services/api/marketDataService', () => ({ MarketDataService: { getQuotes: jest.fn(), getSecurityRecords: jest.fn() } }));

const stock = (symbol, quantity, marketValue) => ({ positionId: symbol, symbol, secType: 'STK', quantity, marketValue, description: symbol });
const portfolio = (holdings) => ({ fetchedAt: '2026-12-18T23:27:00Z', accountSummary: { netLiquidation: 100000 }, holdings });
const put = { positionId: 'p', symbol: 'QQQ', secType: 'OPT', quantity: 5, price: null, marketValue: null, description: 'QQQ   991217P00655000' };
const line = (label) => screen.getByText(label).closest('li');
const record = (beta, minPct, maxPct) => ({ risk: { beta: { status: 'available', value: beta },
  sizing: minPct === undefined ? { status: 'unavailable' } : { status: 'available', value: { minPct, maxPct } } } });

beforeEach(() => {
  MarketDataService.getQuotes.mockReset().mockResolvedValue({ QQQ: { price: '677.90' } });
  MarketDataService.getSecurityRecords.mockReset().mockResolvedValue({ rows: {} });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ implied: { QQQ: { value: 0.2, asOf: '2026-12-18' } } }) }));
});
afterEach(() => { delete global.fetch; });

test('a book without options draws at once, with sides in words of sign as well as color', async () => {
  render(<ExposureTree portfolioData={portfolio([stock('TBIL', 100, 16800), stock('GS', -5, -2900)])} />);
  expect(line('TBIL')).toHaveTextContent('TBIL16.8');
  expect(line('TBIL')).toHaveClass('is-long');
  expect(line('GS')).toHaveTextContent('GS−2.9');
  expect(line('GS')).toHaveClass('is-short');
  expect(line('IBIT')).toHaveTextContent('IBIT0');
  expect(screen.getByText('Portfolio').parentElement).toHaveTextContent('Portfolio+13.916.82.9');
  expect(screen.getByText('Dec 18 15:27 PT')).toBeInTheDocument();
  expect(MarketDataService.getQuotes).not.toHaveBeenCalled();
  await screen.findAllByText('Unavailable');
});

test('held options wait for the price of their underlying, so no total is shown without them', async () => {
  render(<ExposureTree portfolioData={portfolio([stock('GS', -5, -2900), put])} />);
  expect(screen.queryByText('Portfolio')).not.toBeInTheDocument();
  expect(screen.getByText('Loading exposure tree')).toBeInTheDocument();
  await waitFor(() => expect(line('QQQ puts')).toHaveClass('is-short'));
  expect(line('QQQ puts')).toHaveTextContent('≈−');
  expect(MarketDataService.getQuotes).toHaveBeenCalledWith(['QQQ']);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('an option that cannot be valued is a dash and is named as not counted', async () => {
  MarketDataService.getQuotes.mockRejectedValue(new Error('offline'));
  render(<ExposureTree portfolioData={portfolio([stock('GS', -5, -2900), put])} />);
  expect(await screen.findByText('No value yet, not counted: QQQ puts')).toHaveAttribute('role', 'status');
  expect(line('QQQ puts')).toHaveTextContent('QQQ puts–');
  expect(screen.getByText('Portfolio').parentElement).toHaveTextContent('Portfolio−2.92.9');
});

test('no live book reads Unavailable, never an old or empty tree', () => {
  const { rerender } = render(<ExposureTree portfolioData={portfolio([stock('GS', -5, -2900)])} />);
  rerender(<ExposureTree portfolioData={null} />);
  expect(screen.getByText('Unavailable')).toBeInTheDocument();
  expect(screen.queryByText('GS')).not.toBeInTheDocument();
});

test('the strip shows gross, both sides as % of NLV and times beta, and sizes against MIN and MAX', async () => {
  MarketDataService.getSecurityRecords.mockResolvedValue({ rows: { TBIL: record(0.01, 0, 100), GS: record(1.4, 1, 3), HOOD: record(2.4, 1, 1.8),
    EWJ: { risk: { beta: { status: 'unavailable' }, sizing: { status: 'unavailable' } } } } });
  render(<ExposureTree portfolioData={portfolio([stock('TBIL', 100, 16800), stock('GS', -5, -2900), stock('HOOD', -10, -2000), stock('EWJ', 10, 1000)])} />);
  const strip = screen.getByText('Gross').closest('.exposure-tree__strip');
  expect(strip).toHaveTextContent('Gross 22.7');
  expect(strip).toHaveTextContent('% of NLV4.917.8Net +12.9');
  expect(screen.getByText('Loading beta and sizing')).toBeInTheDocument();
  expect(await screen.findByText('× beta')).toBeInTheDocument();
  await waitFor(() => expect(strip).toHaveTextContent('× beta8.90.2Net −8.7'));
  expect(screen.getByText('1 without beta, not counted')).toHaveAttribute('title', 'EWJ');
  expect(screen.getByText('1 over MAX')).toHaveAttribute('title', 'HOOD 2.0% (MAX 1.8%)');
  expect(screen.getByText('1 in band')).toHaveAttribute('title', 'GS 2.9% (1–3%)');
  expect(screen.getByText('0 under MIN')).toBeInTheDocument();
  expect(screen.getByText('1 not sized')).toHaveAttribute('title', 'EWJ');
  expect(MarketDataService.getSecurityRecords).toHaveBeenCalledWith(['EWJ', 'GS', 'HOOD', 'TBIL'], expect.objectContaining({ fields: 'risk' }));
});

test('a failed read of beta and sizing says Unavailable, never a zero', async () => {
  MarketDataService.getSecurityRecords.mockRejectedValue(new Error('offline'));
  render(<ExposureTree portfolioData={portfolio([stock('GS', -5, -2900)])} />);
  expect(await screen.findAllByText('Unavailable')).toHaveLength(2);
  expect(screen.queryByText(/over MAX/)).not.toBeInTheDocument();
});

test('a tall asset class is cut into columns in order, a short one is not', () => {
  const groups = (count, lines) => Array.from({ length: count }, (_, index) => ({ label: `G${index}`, lines: Array(lines).fill({}) }));
  expect(columnsOf(groups(5, 3))).toHaveLength(1);
  const split = columnsOf(groups(11, 4));
  expect(split.map((column) => column.length)).toEqual([5, 6]);
  expect(split.flat().map((group) => group.label)).toEqual(groups(11, 4).map((group) => group.label));
});
