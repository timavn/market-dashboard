import { useEffect, useState } from 'react';
import { MarketDataService } from '../services/api/marketDataService';

const BATCH_SIZE = 50;
// The record itself is read from Yahoo every six hours; this picks up a retry after a failed read.
export const EARNINGS_REFRESH_MS = 15 * 60_000;
const REASON = { 'not-a-stock': 'A fund reports no earnings', 'no-date-published': 'Yahoo Finance lists no next earnings date' };

const todayInNewYork = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** { date, endDate, session, estimated } when the stock has a report ahead, or { date: null, reason }. */
export function earningsFromRecord(record, today = todayInNewYork()) {
  const next = record?.earnings?.next;
  if (next?.status === 'available' && (next.value.endDate || next.value.date) >= today) return next.value;
  const reason = next?.status === 'available' ? 'no-date-published' : next?.reason;
  return { date: null, reason: REASON[reason] || 'Earnings date unavailable' };
}

/** symbol -> its next earnings date, from the central security record. A symbol not read yet has no entry. */
export default function useEarningsDates(symbols = []) {
  const [records, setRecords] = useState({});
  const key = [...new Set(symbols.map(symbol => String(symbol || '').trim().toUpperCase()).filter(Boolean))].sort().join(',');
  useEffect(() => {
    if (!key) return undefined;
    let active = true;
    const controller = new AbortController();
    const load = () => {
      const requested = key.split(',');
      for (let offset = 0; offset < requested.length; offset += BATCH_SIZE) {
        Promise.resolve().then(() => MarketDataService.getSecurityRecords(requested.slice(offset, offset + BATCH_SIZE), { fields: 'earnings', signal: controller.signal }))
          .then(payload => { if (active && payload?.rows) setRecords(previous => ({ ...previous, ...payload.rows })); })
          .catch(() => { /* The next refresh retries; a date already read stays until it passes. */ });
      }
    };
    load();
    const timer = setInterval(load, EARNINGS_REFRESH_MS);
    return () => { active = false; controller.abort(); clearInterval(timer); };
  }, [key]);
  return Object.fromEntries(Object.entries(records).map(([symbol, record]) => [symbol, earningsFromRecord(record)]));
}
