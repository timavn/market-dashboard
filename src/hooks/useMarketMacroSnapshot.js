import { useEffect, useState } from 'react';
import { MARKET_MACRO_SYMBOLS, buildMarketMacro, mergeMarketMacro, restoreMarketMacro, retainMarketMacro } from '../utils/marketMacro';

export const MARKET_MACRO_POLL_INTERVAL_MS = 60_000;
export const MARKET_MACRO_REQUEST_TIMEOUT_MS = 30_000;
export const MARKET_MACRO_STORAGE_KEY = 'market-dashboard:market-macro-reference:v1';

function readSnapshot() {
  try {
    return restoreMarketMacro(JSON.parse(window.localStorage.getItem(MARKET_MACRO_STORAGE_KEY)));
  } catch { return null; }
}

function saveSnapshot(snapshot) {
  if (!snapshot) return;
  try {
    window.localStorage.setItem(MARKET_MACRO_STORAGE_KEY, JSON.stringify(snapshot));
  } catch { /* Keep the verified in-memory readings when storage is unavailable. */ }
}

// Rates and Currency readings for the daily strip: one request a minute to the API's quote
// endpoint, keeping the last verified readings through failed refreshes and page reloads.
export default function useMarketMacroSnapshot({ enabled = true } = {}) {
  const [snapshot, setSnapshot] = useState(() => enabled ? readSnapshot() : null);
  const [loading, setLoading] = useState(enabled);

  useEffect(() => {
    if (!enabled) {
      setSnapshot(null);
      setLoading(false);
      return undefined;
    }
    let disposed = false;
    let timer;
    let controller;
    // One request at a time: becoming visible mid-request starts no second one, and each request's timeout
    // stops only that request.
    let running = false;
    const refresh = async () => {
      if (disposed || running) return;
      clearTimeout(timer);
      if (document.visibilityState !== 'hidden') {
        running = true;
        controller = new AbortController();
        const requestController = controller;
        const timeout = setTimeout(() => requestController.abort(), MARKET_MACRO_REQUEST_TIMEOUT_MS);
        let incoming = null;
        try {
          const response = await fetch(`/api/quotes?symbols=${encodeURIComponent(MARKET_MACRO_SYMBOLS.join(','))}`, { cache: 'no-store', signal: requestController.signal });
          if (response.ok) incoming = buildMarketMacro(await response.json());
        } catch { /* A failed refresh leaves the last verified readings in place. */ }
        clearTimeout(timeout);
        running = false;
        if (disposed) return;
        setSnapshot(current => {
          const next = incoming ? mergeMarketMacro(current, incoming) : retainMarketMacro(current);
          if (incoming) saveSnapshot(next);
          return next;
        });
        setLoading(false);
      }
      timer = setTimeout(refresh, MARKET_MACRO_POLL_INTERVAL_MS);
    };
    refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  return { snapshot, loading };
}
