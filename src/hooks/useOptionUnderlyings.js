import { useEffect, useState } from 'react';
import { MarketDataService } from '../services/api/marketDataService';
import { startVisibilityAwarePolling } from '../utils/visibilityAwarePolling';

export const UNDERLYING_REFRESH_MS = 60 * 1000;
const readImplied = async (symbols) => {
  const response = await fetch(`/api/options/implied-volatility?symbols=${symbols.map(encodeURIComponent).join(',')}`, { headers: { Accept: 'application/json' } });
  return response.ok ? (await response.json()).implied : null;
};
const positive = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);

/**
 * symbol -> { spot, vol } for the securities behind held options: the latest price, and IBKR's 30-day implied
 * volatility for an option with no price of its own. `ready` is false until the first read of these symbols ends;
 * a failed price read leaves that price out, so its option shows a dash instead of an old exposure.
 */
export default function useOptionUnderlyings(symbols, active) {
  const key = symbols.join(',');
  const [state, setState] = useState({ key: null, underlyings: {} });
  useEffect(() => {
    if (!active || !key) return undefined;
    const wanted = key.split(',');
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      const [quotes, implied] = await Promise.all([
        MarketDataService.getQuotes(wanted).catch(() => null),
        readImplied(wanted).catch(() => null),
      ]);
      pending = false;
      if (disposed) return;
      setState({ key, underlyings: Object.fromEntries(wanted.map((symbol) => [symbol, {
        spot: positive(quotes?.[symbol]?.price), vol: positive(implied?.[symbol]?.value) }])) });
    };
    const stop = startVisibilityAwarePolling({ poll, intervalMs: UNDERLYING_REFRESH_MS, pollOnStart: true });
    return () => { disposed = true; stop(); };
  }, [active, key]);
  return { ready: !key || state.key === key, underlyings: state.key === key ? state.underlyings : {} };
}
