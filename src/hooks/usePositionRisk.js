import { useEffect, useMemo, useRef, useState } from 'react';
import { MarketDataService } from '../services/api/marketDataService';

// Labels and risk numbers for the positions on screen. The read repeats when the
// book changes (a weight moves by a tenth of a percent of NAV, or a holding comes
// or goes), not on every revaluation; what it sends is each position's exact weight.
export default function usePositionRisk(positions, { enabled = true } = {}) {
  const held = useMemo(() => (positions || []).filter(position => position?.symbol && Number.isFinite(position.weightPct) && position.weightPct !== 0)
    .sort((left, right) => left.symbol.localeCompare(right.symbol)), [positions]);
  const signature = useMemo(() => JSON.stringify(held.map(position => [position.symbol, Math.round(position.weightPct * 10) / 10])), [held]);
  const symbols = useMemo(() => JSON.stringify(JSON.parse(signature).map(([symbol]) => symbol)), [signature]);
  const latest = useRef(held);
  latest.current = held;
  const [state, setState] = useState({ status: 'idle', signature: null, symbols: null, data: null });

  useEffect(() => {
    const book = latest.current.map(({ symbol, weightPct }) => ({ symbol, weightPct }));
    if (!enabled || book.length === 0) return undefined;
    const controller = new AbortController();
    setState(current => ({ ...current, status: 'loading' }));
    Promise.resolve().then(() => MarketDataService.getPortfolioRiskMatrix(book, { signal: controller.signal })).then(
      data => setState({ status: 'ready', signature, symbols, data }),
      () => { if (!controller.signal.aborted) setState(current => ({ ...current, status: 'error' })); },
    );
    return () => controller.abort();
  }, [enabled, signature, symbols]);

  // Results measured for other holdings are not this book's: they go at once, without waiting
  // for the new read. The same holdings at drifted weights keep theirs until it lands.
  return state.symbols === symbols || state.data === null ? state : { ...state, status: state.status === 'ready' ? 'loading' : state.status, data: null };
}
