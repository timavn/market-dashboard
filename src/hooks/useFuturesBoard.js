import { useEffect, useState } from 'react';
import { startVisibilityAwarePolling } from '../utils/visibilityAwarePolling';

export const FUTURES_REFRESH_MS = 60 * 1000;

/** The Futures window's board, re-read every minute while the window is open. The last board stays through a failed read. */
export default function useFuturesBoard(active) {
  const [state, setState] = useState({ board: null, failed: false });
  useEffect(() => {
    if (!active) return undefined;
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch('/api/futures/board', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        const board = await response.json();
        if (!response.ok || !Array.isArray(board?.rows)) throw new Error(board?.error || `HTTP ${response.status}`);
        if (!disposed) setState({ board, failed: false });
      } catch {
        if (!disposed) setState((current) => ({ ...current, failed: true }));
      } finally {
        pending = false;
      }
    };
    const stop = startVisibilityAwarePolling({ poll, intervalMs: FUTURES_REFRESH_MS, pollOnStart: true });
    return () => { disposed = true; stop(); };
  }, [active]);
  return state;
}
