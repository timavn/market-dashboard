import React, { useState } from 'react';
import { BookCalendar, BookPanels, useBookRails, SIDE_TONE } from './AnalystKalshiBook';

// The Options Review's side panels (user-specified 2026-12-15), drawn by the Predictive Markets panels' own code so the
// two reviews match: the account and a calendar of what expires each day on the left, the open options on the right.
// Sizes are what each position cost as a share of net liquidation value. Read-only (src/services/optionsBook.cjs).

const isNum = value => typeof value === 'number' && Number.isFinite(value);
// Color carries the sign; nothing here prints a plus or minus (user-specified 2026-12-15).
const money = value => (isNum(value) ? `$${Math.round(Math.abs(value)).toLocaleString('en-US')}` : 'N/A');
const share = value => (isNum(value) ? `${value.toFixed(1)}%` : 'N/A');
const price = value => (isNum(value) ? value.toFixed(2) : 'N/A');
const tone = value => (!isNum(value) || Math.round(value) === 0 ? 'is-muted' : value > 0 ? 'is-positive' : 'is-negative');
const BIAS = { LONG: 'Bullish', SHORT: 'Bearish' };
const WEEKS = 8;

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const shortDay = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: '2-digit' });
const daysTo = day => Math.max(0, Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today()}T12:00:00Z`)) / 86_400_000));
const contractLabel = line => `${line.contracts < 0 ? 'Sold ' : ''}${Number(line.strike)} ${line.right === 'put' ? 'Put' : 'Call'}`;
const sum = (lines, key) => (lines.some(line => !isNum(line[key])) ? null : lines.reduce((total, line) => total + line[key], 0));

const groupBy = (lines, key) => [...lines.reduce((groups, line) => groups.set(line[key], [...(groups.get(line[key]) || []), line]), new Map())];

/** Each expiry as the calendar's day: its net, and what each underlying holds in it. */
export function expiryDates(lines) {
  return groupBy(lines, 'expiry').sort(([left], [right]) => left.localeCompare(right)).map(([day, held]) => {
    const of = side => held.filter(line => line.direction === side).reduce((total, line) => total + (line.pct || 0), 0);
    const [long, short] = [of('LONG'), of('SHORT')];
    return { day, pct: long + short, netPct: Math.abs(long - short), side: long > short ? 'LONG' : short > long ? 'SHORT' : null,
      sections: held.map(line => ({ label: line.symbol, side: line.direction, pct: line.pct })) };
  });
}

function Bias({ lines }) {
  const sides = [...new Set(lines.map(line => line.direction))];
  return sides.length === 1 ? <span className={SIDE_TONE[sides[0]]}>{BIAS[sides[0]]}</span> : <span className="is-muted">Mixed</span>;
}

const Cells = ({ lines, total }) => <><td className={tone(sum(lines, 'pnl'))}>{money(sum(lines, 'pnl'))}</td><td>{total}</td></>;

function Ledger({ lines, narrow }) {
  const [closed, setClosed] = useState(() => new Set());
  const toggle = symbol => setClosed((current) => {
    const next = new Set(current);
    if (!next.delete(symbol)) next.add(symbol);
    return next;
  });
  return <div className="analyst-book__scroll"><table className="analyst-drivers__table analyst-book__ledger" aria-label="Open options">
    <thead><tr><th>Option</th><th title="What the position gains from">Bias</th><th title="Contracts">{narrow ? 'Qty' : 'Contracts'}</th><th title="Per share">Cost</th>
      <th title="Per share">Market</th><th title="Cost as a share of the account">Size</th><th>P&amp;L</th><th title="Days to expiry">Days</th></tr></thead>
    <tbody>
      {groupBy(lines, 'symbol').map(([symbol, held]) => {
        const open = !closed.has(symbol);
        return <React.Fragment key={symbol}>
          <tr className="analyst-book__category"><td><button type="button" className="analyst-book__fold" aria-expanded={open} onClick={() => toggle(symbol)}>
            <span className="analyst-book__caret" aria-hidden="true">{open ? '▾' : '▸'}</span>{symbol}</button></td>
          <td><Bias lines={held} /></td><td /><td /><td /><td>{share(sum(held, 'pct'))}</td><Cells lines={held} /></tr>
          {open && held.map(line => <tr key={`${line.expiry}-${line.strike}-${line.right}`} className="analyst-book__bet">
            <td title={`${symbol} ${shortDay(line.expiry)} ${contractLabel(line)}`}>{shortDay(line.expiry)} {contractLabel(line)}</td>
            <td><Bias lines={[line]} /></td><td>{Math.abs(line.contracts)}</td><td>{price(line.avg)}</td><td>{price(line.mark)}</td>
            <td>{share(line.pct)}</td><Cells lines={[line]} total={daysTo(line.expiry)} /></tr>)}
        </React.Fragment>;
      })}
      <tr className="analyst-book__total"><td>All options</td><td /><td /><td /><td /><td>{share(sum(lines, 'pct'))}</td><Cells lines={lines} /></tr>
    </tbody>
  </table></div>;
}

export default function AnalystOptionsBook({ book }) {
  const { anchor, rails } = useBookRails();
  const lines = book?.lines || [];
  const held = book ? book.total : {};
  const figures = <dl className="analyst-book__figures" aria-label="Account figures">
    {[['Avail', money(book?.availableFunds), 'IBKR available funds, margin included'],
      ['Acct', money(book?.netLiquidation), 'Net liquidation value'],
      ['Options', money(held.value), 'What the open options are worth now'],
      ['Cost', money(held.cost), 'What the open options cost'],
      ['Size', share(held.pct), 'Cost as a share of the account'],
      ['P&L', <span key="pnl" className={tone(held.pnl)}>{money(held.pnl)}</span>, 'Open profit or loss'],
    ].map(([label, value, title]) => <div key={label} className="analyst-book__figure" title={title}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
  const groups = groupBy(lines, 'symbol').map(([label, own]) => ({ label,
    bets: own.map(line => ({ market: contractLabel(line), day: line.expiry, direction: line.direction, pct: line.pct || 0, cost: line.cost })) }));
  const ledger = lines.length ? <Ledger lines={lines} narrow={Boolean(rails)} />
    : <p className="analyst-book__foot analyst-book__empty">{book ? 'No open options.' : 'IBKR positions unavailable.'}</p>;
  return <BookPanels anchor={anchor} rails={rails} rightLabel="Open options" figures={figures}
    calendar={<BookCalendar label="Expiration calendar" dates={expiryDates(lines)} groups={groups} roll={book?.netLiquidation} weeks={WEEKS} emptyDay="No options expire this day" />}
    ledger={<>{ledger}{book?.unread > 0 && <p className="analyst-book__foot">{book.unread} more could not be read from IBKR.</p>}</>} />;
}
