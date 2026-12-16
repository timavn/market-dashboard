import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// Marks expire one by one; the caller repaints for them at most this often.
export const EXPIRY_REPAINT_MS = 5 * 1000;

/**
 * Re-render the caller as each timestamp passes its age limit, even when the
 * normal refresh is delayed or hung. `evidence` is a memoized list of
 * [timestamp, maxAgeMs] pairs. Returns a function that repaints at once.
 */
export function useExpiryRepaint(evidence, { active = true } = {}) {
  const [tick, setTick] = useState(0);
  const repaintedAtRef = useRef(0);
  const expirations = useMemo(() => evidence.map(([value, maxAgeMs]) => (
    Date.parse(String(value || '')) + maxAgeMs
  )).filter(Number.isFinite), [evidence]);

  useEffect(() => {
    if (!active) return undefined;
    const now = Date.now();
    // Whatever has already expired was judged by the render that just ran.
    const next = Math.min(...expirations.filter((value) => value > now));
    if (!Number.isFinite(next)) return undefined;
    const delayMs = Math.max(next - now + 25, repaintedAtRef.current + EXPIRY_REPAINT_MS - now);
    const timeoutId = window.setTimeout(() => {
      repaintedAtRef.current = Date.now();
      setTick((value) => value + 1);
    }, Math.min(delayMs, 2_147_483_647));
    return () => window.clearTimeout(timeoutId);
  }, [active, expirations, tick]);

  return useCallback(() => setTick((value) => value + 1), []);
}

export default useExpiryRepaint;
