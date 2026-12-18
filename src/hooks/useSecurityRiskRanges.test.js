import { act, renderHook, waitFor } from '@testing-library/react';
import { MarketDataService } from '../services/api/marketDataService';
import useSecurityRiskRanges from './useSecurityRiskRanges';

jest.mock('../services/api/marketDataService', () => ({ MarketDataService: { getSecurityRecords: jest.fn() } }));

const record = asOf => ({ rows: { DRAM: { research: { riskRange: { status: 'available', match: 'direct', value: { lrr: 35, hrr: 46 }, asOf } } } } });

afterEach(() => jest.useRealTimers());

test('a range kept through failed refreshes ends with its session', async () => {
  jest.useFakeTimers({ now: new Date('2026-11-06T20:00:00Z') });
  MarketDataService.getSecurityRecords.mockResolvedValueOnce(record('2026-11-06')).mockRejectedValue(new Error('offline'));
  const { result, rerender } = renderHook(() => useSecurityRiskRanges(['DRAM']));
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(result.current.DRAM).toMatchObject({ low: 35, high: 46 }));
  // Friday's range still stands over the weekend, and ends on Monday.
  jest.setSystemTime(new Date('2026-11-08T20:00:00Z')); rerender();
  expect(result.current.DRAM).toMatchObject({ low: 35 });
  jest.setSystemTime(new Date('2026-11-09T15:00:00Z')); rerender();
  expect(result.current.DRAM).toBeNull();
});
