import { act, renderHook } from '@testing-library/react';
import useMarketMacroSnapshot, { MARKET_MACRO_REQUEST_TIMEOUT_MS } from './useMarketMacroSnapshot';

const originalFetch = global.fetch;
const show = (state) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => { jest.useFakeTimers(); localStorage.clear(); });
afterEach(() => { jest.useRealTimers(); global.fetch = originalFetch; show('visible'); });

test('becoming visible mid-request starts no second request, and a timeout stops only its own request', async () => {
  const signals = [];
  global.fetch = jest.fn((_url, { signal }) => { signals.push(signal); return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); }); });
  const { unmount } = renderHook(() => useMarketMacroSnapshot());
  expect(global.fetch).toHaveBeenCalledTimes(1);
  await act(async () => { show('hidden'); show('visible'); show('visible'); });
  expect(global.fetch).toHaveBeenCalledTimes(1);
  // The first request times out; the next poll starts one request, which that timer never touches.
  await act(async () => { jest.advanceTimersByTime(MARKET_MACRO_REQUEST_TIMEOUT_MS); });
  expect(signals[0].aborted).toBe(true);
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(global.fetch).toHaveBeenCalledTimes(2);
  await act(async () => { jest.advanceTimersByTime(MARKET_MACRO_REQUEST_TIMEOUT_MS - 1); });
  expect(signals[1].aborted).toBe(false);
  unmount();
});
