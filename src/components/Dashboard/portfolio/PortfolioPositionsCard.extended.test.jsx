import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import PortfolioPositionsCard from './PortfolioPositionsCard';
import { MarketDataService } from '../../../services/api/marketDataService';

jest.mock('../../../hooks/useSecurityRiskRanges', () => ({ __esModule: true, default: () => ({}) }));
jest.mock('../../../services/api/marketDataService', () => ({ MarketDataService: { getExtendedQuotes: jest.fn() } }));

const mark = (state) => ({ value: 100, state, statusLabel: state === 'historical_close' ? 'LAST CLOSE · Dec 22' : '', ariaLabel: 'IBKR price 100', title: 'IBKR' });
const holdings = [
  { symbol: 'TLT', secType: 'STK', state: 'historical_close' },
  { symbol: 'AAPL', secType: 'STK', state: 'live' },
  { symbol: 'QQQ', secType: 'OPT', state: 'historical_close' },
];
const show = () => render(<PortfolioPositionsCard
  positions={{
    longRows: holdings, shortRows: [], exportCsv: jest.fn(),
    filters: { search: '', sortField: 'size', sleeve: 'all', setSearch: jest.fn(), setSortField: jest.fn(), setSleeve: jest.fn() },
    targetControls: { getInputProps: () => null },
    getRowPresentation: (holding) => ({ pctOfAccount: 1, assetClass: 'Equity', shares: 1, action: { label: 'Hold', tone: '' }, mark: mark(holding.state), dayGainLossPercent: 1.5, factorLabels: [], factorExposureText: '', compactActionLabel: '' }),
  }}
  research={{ describeRow: (holding) => ({ rowId: holding.symbol, isExpanded: false, positionSizeReference: { available: false }, riskMetricsError: null }), renderExpandedRow: () => null, toggleRow: jest.fn(), explainSize: jest.fn() }}
  refresh={{ availabilityLabel: '', isRefreshing: false, onRefresh: jest.fn() }}
/>);

describe('prices outside regular hours in Positions', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse('2026-12-23T04:40:00Z') });
    const quote = { session: 'overnight', price: 99.5, officialClose: 100, timestamp: '2026-12-23T04:30:00Z', source: 'cnbc', implied: false };
    MarketDataService.getExtendedQuotes.mockResolvedValue({ session: 'overnight', quotes: { TLT: quote, AAPL: quote, QQQ: quote } });
  });
  afterEach(() => jest.useRealTimers());

  test('replace a last close only: a live IBKR price and an option keep their own', async () => {
    const { container } = show();
    await waitFor(() => expect(container.querySelector('[data-extended-session]')).toBeInTheDocument());
    const price = (symbol) => container.querySelector(`[data-row-id="${symbol}"] .pcv2-price-value`);
    expect(price('TLT')).toHaveTextContent('99.50');
    expect(price('TLT').querySelector('sub')).toHaveTextContent('O');
    expect(price('TLT')).toHaveAttribute('title', expect.stringContaining('-0.50% since the 100.00 close'));
    expect(price('AAPL')).toHaveTextContent('100.00');
    expect(price('QQQ')).toHaveTextContent('LAST CLOSE');
    expect(container.querySelectorAll('[data-extended-session]')).toHaveLength(1);
    expect(MarketDataService.getExtendedQuotes.mock.calls[0][0]).toEqual(['AAPL', 'TLT']);
    expect(screen.getAllByLabelText('Day gain/loss +1.50%')).toHaveLength(3);
  });
});
