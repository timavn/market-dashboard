import { useEffect, useState } from 'react';
import { MarketDataService } from '../services/api/marketDataService';
import { startVisibilityAwarePolling } from '../utils/visibilityAwarePolling';
import { extendedReading } from '../utils/extendedQuotePresentation';

export const EXTENDED_QUOTE_REFRESH_MS = 30_000;

// Display-only prices of stocks and funds outside regular hours, by symbol, refreshed twice a minute. A failed refresh
// keeps the last readings; each one ends by itself with the session it traded in.
export default function useExtendedQuotes(symbols = [], { enabled = true } = {}) {
  const [quotes, setQuotes] = useState({});
  const key = [...new Set(symbols.map(symbol => String(symbol || '').trim().toUpperCase()).filter(Boolean))].sort().join(',');
  useEffect(() => {
    if (!enabled || !key) return undefined;
    let active = true;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const payload = await MarketDataService.getExtendedQuotes(key.split(','), { signal: controller.signal });
        if (active && payload?.quotes) setQuotes(payload.quotes);
      } catch { /* The next refresh retries. */ }
    };
    const stop = startVisibilityAwarePolling({ poll, intervalMs: EXTENDED_QUOTE_REFRESH_MS, pollOnStart: true });
    return () => { active = false; controller.abort(); stop(); };
  }, [enabled, key]);
  return Object.fromEntries(Object.entries(quotes).map(([symbol, quote]) => [symbol, extendedReading(quote)])
    .filter(([, reading]) => reading));
}
