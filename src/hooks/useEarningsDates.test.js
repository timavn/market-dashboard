import { renderHook, waitFor } from '@testing-library/react';
import useEarningsDates, { earningsFromRecord } from './useEarningsDates';
import { MarketDataService } from '../services/api/marketDataService';

jest.mock('../services/api/marketDataService', () => ({ MarketDataService: { getSecurityRecords: jest.fn() } }));

const available = value => ({ earnings: { next: { status: 'available', value, source: 'Yahoo Finance' } } });
const unavailable = reason => ({ earnings: { next: { status: 'unavailable', value: null, reason } } });

test('a date stands through its own day, then reads as none published', () => {
  const report = { date: '2027-01-28', endDate: null, session: 'after-close', estimated: true };
  expect(earningsFromRecord(available(report), '2027-01-28')).toEqual(report);
  expect(earningsFromRecord(available(report), '2027-01-29')).toEqual({ date: null, reason: 'Yahoo Finance lists no next earnings date' });
  expect(earningsFromRecord(available({ ...report, endDate: '2027-02-02' }), '2027-01-29').date).toBe('2027-01-28');
  expect(earningsFromRecord(unavailable('not-a-stock')).reason).toBe('A fund reports no earnings');
  expect(earningsFromRecord(undefined).reason).toBe('Earnings date unavailable');
});

test('reads each symbol once, fifty at a time, and one failed batch costs only its own', async () => {
  const symbols = Array.from({ length: 60 }, (_, index) => `S${String(index).padStart(2, '0')}`);
  MarketDataService.getSecurityRecords.mockImplementation(async batch => {
    if (batch.length === 50) throw new Error('down');
    return { rows: Object.fromEntries(batch.map(symbol => [symbol, available({ date: '2099-01-28', endDate: null, session: null, estimated: false })])) };
  });
  const { result } = renderHook(() => useEarningsDates([...symbols, 's00', null]));
  await waitFor(() => expect(result.current.S59?.date).toBe('2099-01-28'));
  expect(result.current.S00).toBeUndefined();
  expect(MarketDataService.getSecurityRecords.mock.calls.map(([batch, options]) => [batch.length, options.fields])).toEqual([[50, 'earnings'], [10, 'earnings']]);
});
