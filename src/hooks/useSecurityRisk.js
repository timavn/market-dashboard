import { useEffect, useState } from 'react';
import { MarketDataService } from '../services/api/marketDataService';
import { startVisibilityAwarePolling } from '../utils/visibilityAwarePolling';

const BATCH_SIZE = 50;
export const SECURITY_RISK_REFRESH_MS = 5 * 60 * 1000;
const NONE = { beta: null, sizing: null };

/** A security's one-year beta to SPY and its Sizing v2.0 MIN and MAX (% of NLV), each only when its record has it. */
export function riskFromRecord(record) {
  const beta = record?.risk?.beta;
  const sizing = record?.risk?.sizing;
  const { minPct, maxPct } = sizing?.value || {};
  return {
    beta: beta?.status === 'available' && Number.isFinite(beta.value) ? beta.value : null,
    sizing: sizing?.status === 'available' && Number.isFinite(minPct) && Number.isFinite(maxPct) ? { min: minPct, max: maxPct } : null,
  };
}

/**
 * symbol -> { beta, sizing } from the central security record, read while `active` and every five minutes. Null until
 * the first read of these symbols ends. A batch that fails leaves its symbols with neither, never an earlier read.
 */
export default function useSecurityRisk(symbols, active) {
  const key = symbols.join(',');
  const [state, setState] = useState({ key: null, risk: null });
  useEffect(() => {
    if (!active || !key) return undefined;
    const wanted = key.split(',');
    const controller = new AbortController();
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      const batches = Array.from({ length: Math.ceil(wanted.length / BATCH_SIZE) }, (_, index) => wanted.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE));
      const results = await Promise.all(batches.map((batch) => MarketDataService.getSecurityRecords(batch, { fields: 'risk', signal: controller.signal })
        .catch(() => null)));
      pending = false;
      if (disposed) return;
      const rows = Object.assign({}, ...results.map((result) => result?.rows || {}));
      setState({ key, risk: Object.fromEntries(wanted.map((symbol) => [symbol, rows[symbol] ? riskFromRecord(rows[symbol]) : NONE])) });
    };
    const stop = startVisibilityAwarePolling({ poll, intervalMs: SECURITY_RISK_REFRESH_MS, pollOnStart: true });
    return () => { disposed = true; controller.abort(); stop(); };
  }, [active, key]);
  return state.key === key ? state.risk : null;
}
