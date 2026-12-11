import { useEffect, useState } from 'react';
import { analystApi } from '../services/analyst/analystClient';

// One Analyst call per distinct set of readings, shared by every note of the section.
const requests = new Map();
const REQUEST_LIMIT = 12;

const factsFor = detail => ({
  section: detail.id,
  status: detail.status,
  asOf: detail.asOf || '',
  methodology: detail.methodology || '',
  groups: detail.groups.map(group => ({
    id: group.id, title: group.title, note: group.narrative || '',
    // A security row is known by its ticker and name; its label is only a rank.
    rows: group.rows.map(row => ({
      label: row.ticker ? [row.ticker, row.name, `(${row.label})`].filter(Boolean).join(' ') : row.label,
      value: row.value, definition: row.definition || '',
    })),
  })),
});

function requestNote(key, facts) {
  if (!requests.has(key)) {
    const request = analystApi.cardNote(facts);
    requests.set(key, request);
    request.catch(() => requests.delete(key));
    if (requests.size > REQUEST_LIMIT) requests.delete(requests.keys().next().value);
  }
  return requests.get(key);
}

/**
 * The Analyst's "What's happening" and "Why it matters" for an expanded window, requested when
 * the window opens. The text stays tied to the readings it was written from: newer readings do
 * not start another call while the window stays open; the next opening does.
 */
export default function useMarketCardNote({ enabled, detail }) {
  const [state, setState] = useState({ status: 'idle', notes: null, asOf: null, startedAt: null });
  const facts = factsFor(detail);
  const key = JSON.stringify(facts);
  const active = Boolean(enabled && facts.groups.some(group => group.rows.some(row => row.value !== '—')));

  useEffect(() => {
    if (!active) return undefined;
    let disposed = false;
    setState({ status: 'loading', notes: null, asOf: null, startedAt: new Date().toISOString() });
    requestNote(key, facts).then((result) => {
      if (!disposed) setState({ status: 'ready', notes: result.notes || {}, asOf: detail.asOf || null, startedAt: null });
    }).catch(() => {
      if (!disposed) setState({ status: 'failed', notes: null, asOf: null, startedAt: null });
    });
    return () => { disposed = true; };
    // Only opening starts a request; see the note above about newer readings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  return state;
}

export const resetMarketCardNotes = () => requests.clear();
