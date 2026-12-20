import { act, renderHook, waitFor } from '@testing-library/react';
import { MarketDataService } from '../services/api/marketDataService';
import usePositionRisk from './usePositionRisk';

jest.mock('../services/api/marketDataService', () => ({ MarketDataService: { getPortfolioRiskMatrix: jest.fn() } }));

const book = (...rows) => rows.map(([symbol, weightPct]) => ({ symbol, weightPct }));

beforeEach(() => MarketDataService.getPortfolioRiskMatrix.mockReset());

test('the exact weights are sent, small positions included', async () => {
  MarketDataService.getPortfolioRiskMatrix.mockResolvedValue({ rows: [] });
  renderHook(() => usePositionRisk(book(['SPY', 12.3456], ['TINY', 0.04], ['GONE', 0])));
  await waitFor(() => expect(MarketDataService.getPortfolioRiskMatrix).toHaveBeenCalled());
  expect(MarketDataService.getPortfolioRiskMatrix.mock.calls[0][0]).toEqual(book(['SPY', 12.3456], ['TINY', 0.04]));
});

test('another book never shows the last one\'s results; the same holdings keep theirs while re-read', async () => {
  let release;
  MarketDataService.getPortfolioRiskMatrix.mockResolvedValueOnce({ rows: [{ symbol: 'SPY' }] })
    .mockImplementationOnce(() => new Promise(() => {})).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const { result, rerender } = renderHook(({ positions }) => usePositionRisk(positions), { initialProps: { positions: book(['SPY', 50]) } });
  await waitFor(() => expect(result.current.status).toBe('ready'));
  // A revaluation that does not move a weight by a tenth asks for nothing.
  rerender({ positions: book(['SPY', 50.02]) });
  expect(MarketDataService.getPortfolioRiskMatrix).toHaveBeenCalledTimes(1);
  // The same holding at a new weight keeps its rows until the new read lands.
  rerender({ positions: book(['SPY', 55]) });
  expect(result.current.data).toEqual({ rows: [{ symbol: 'SPY' }] });
  // A different book: the old rows go at once.
  rerender({ positions: book(['SPY', 55], ['TLT', 10]) });
  expect(result.current.data).toBeNull();
  expect(result.current.status).toBe('loading');
  await waitFor(() => expect(release).toBeInstanceOf(Function));
  await act(async () => { release({ rows: [{ symbol: 'SPY' }, { symbol: 'TLT' }] }); });
  await waitFor(() => expect(result.current.data.rows).toHaveLength(2));
});
