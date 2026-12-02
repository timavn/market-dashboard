import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// The bankroll at the end of the Predictive Markets report, emitted as an ```analyst-kalshi-book JSON block: the room
// left to bet, a calendar of what settles each day against the per-date limit, and every bet by category, market and
// line. Limits are shares of the roll at cost (rules in src/services/predictionBankroll.cjs); nothing here places a bet.
// With room on both sides of the Analyst window the bankroll docks left of it and the bets right of it, both in view
// while the report scrolls, and the report ends with its last section; without the room it reads at the report's end.
export function parseKalshiBook(text) {
  try {
    const value = JSON.parse(String(text || ''));
    const roll = value?.bankroll;
    if (!roll || typeof roll !== 'object' || !Array.isArray(roll.groups) || !roll.limits) return null;
    return { ...roll, dates: Array.isArray(roll.dates) ? roll.dates : [], asOf: value.asOf || null };
  } catch {
    return null;
  }
}

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const money = value => (isNum(value) ? `${Math.round(value) < 0 ? '−' : ''}$${Math.round(Math.abs(value)).toLocaleString('en-US')}` : 'N/A');
const signed = value => (isNum(value) ? `${Math.round(value) > 0 ? '+' : ''}${money(value)}` : 'N/A');
const tone = value => (!isNum(value) || Math.round(value) === 0 ? 'is-muted' : value > 0 ? 'is-positive' : 'is-negative');
const share = value => (isNum(value) ? `${value.toFixed(1)}%` : 'N/A');
const limit = value => `${Number(value.toFixed(1))}%`;
const cents = value => (isNum(value) ? `${Math.round(value * 100)}¢` : 'N/A');
const count = value => (isNum(value) ? Math.round(value).toLocaleString('en-US') : 'N/A');
const SIDE = { YES: ['Yes', 'is-positive'], NO: ['No', 'is-negative'] };
const WAY = { LONG: ['Long', 'is-positive'], SHORT: ['Short', 'is-negative'], MIXED: ['Mixed', 'is-muted'] };
const ABOVE = { greater: 'Above', greater_or_equal: 'Above', less: 'Below', less_or_equal: 'Below' };

const utc = day => new Date(`${day}T12:00:00Z`);
const iso = date => date.toISOString().slice(0, 10);
const addDays = (day, days) => iso(new Date(utc(day).getTime() + days * 86_400_000));
const dayText = (day, options) => utc(day).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const fullDay = day => dayText(day, { weekday: 'short', month: 'short', day: 'numeric' });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const WEEKS = 6;
const SHOWN = 2;

const lineLabel = line => [line.subtitle || [ABOVE[line.strikeType], isNum(line.strike) ? line.strike.toLocaleString('en-US', { maximumFractionDigits: 4 }) : line.ticker]
  .filter(Boolean).join(' '), line.tag].filter(Boolean).join(' · ');

/**
 * The weeks from this one (the next, on a quiet weekend) to the last settlement date (six at most; later dates are listed under the grid). Saturday
 * and Sunday get a column only when something shown settles on one.
 */
export function settlementCalendar(dates, now = today()) {
  // On a weekend with nothing settling before Monday, the week that is over is not drawn.
  const weekday = (utc(now).getUTCDay() + 6) % 7;
  const monday = addDays(now, -weekday);
  const start = weekday > 4 && !dates.some(date => date.day >= now && date.day < addDays(monday, 7)) ? addDays(monday, 7) : monday;
  const end = addDays(start, WEEKS * 7 - 1);
  const shown = dates.filter(date => date.day >= start && date.day <= end);
  const last = shown.length ? shown[shown.length - 1].day : now;
  const weeks = Math.floor((utc(last) - utc(start)) / (7 * 86_400_000)) + 1;
  const weekend = shown.filter(date => utc(date.day).getUTCDay() % 6 === 0).map(date => utc(date.day).getUTCDay());
  const columns = [0, 1, 2, 3, 4, ...(weekend.includes(6) ? [5] : []), ...(weekend.includes(0) ? [6] : [])];
  const byDay = new Map(shown.map(date => [date.day, date]));
  return { columns: columns.map(offset => dayText(addDays(start, offset), { weekday: 'short' })),
    rows: Array.from({ length: weeks }, (_, week) => columns.map((offset) => {
      const day = addDays(start, week * 7 + offset);
      return { day, entry: byDay.get(day) || null, past: day < now, today: day === now };
    })),
    later: dates.filter(date => date.day > end), earlier: dates.filter(date => date.day < start) };
}

function Square({ cell, first, limits, roll }) {
  const { perDatePct, separatePct, separateLabel } = limits;
  const [open, setOpen] = useState(false);
  const { day, entry } = cell;
  const label = first || utc(day).getUTCDate() === 1 ? dayText(day, { month: 'short', day: 'numeric' }) : String(utc(day).getUTCDate());
  const sections = [...(entry?.sections || [])].filter(section => section.label !== separateLabel).sort((left, right) => (right.pct || 0) - (left.pct || 0));
  // The separate bet takes a line of its own on its day, leaving one fewer for the categories.
  const fits = SHOWN - (entry?.separate > 0 ? 1 : 0);
  const crowded = sections.length > fits;
  const dayTone = entry && isNum(entry.pct) && entry.pct > perDatePct + 0.05 ? 'is-negative' : 'is-positive';
  const apart = entry?.separate > 0 && roll ? (entry.separate / roll) * 100 : null;
  const apartTone = isNum(apart) && apart > separatePct + 0.05 ? 'is-negative' : 'is-positive';
  return <td className={['analyst-book__day', entry && 'is-settling', cell.past && 'is-past', cell.today && 'is-today', open && 'is-open'].filter(Boolean).join(' ')}>
    <div className="analyst-book__square">
      <span className="analyst-book__date">{label}</span>
      {/* Every day still to settle shows its share of the per-date limit, green within it and red over; the separate
          bet shows against its own limit on its day. Under them, what settles that day by category. */}
      {!cell.past && <span className="analyst-book__settling">
        <strong className={dayTone}>{share(entry?.pct ?? 0)}</strong> of <strong className={dayTone}>{limit(perDatePct)}</strong></span>}
      {entry?.separate > 0 && <span className="analyst-book__settling">
        {separateLabel} <strong className={apartTone}>{share(apart)}</strong> of <strong className={apartTone}>{limit(separatePct)}</strong></span>}
      {(open ? sections : sections.slice(0, fits)).map(section => <span key={section.label} className="analyst-book__in">{section.label} {share(section.pct)}</span>)}
      {crowded && <button type="button" className="analyst-book__more" aria-expanded={open}
        aria-label={`${open ? 'Show less of' : 'Show all of'} ${fullDay(day)}`} onClick={() => setOpen(value => !value)}>{open ? '−' : '+'}</button>}
    </div>
  </td>;
}

// Size and Pays are shares of the account: what the bet cost, and what it pays if it wins.
const Row = ({ className, label, title, buy, contracts, avg, mark, pnl, pays, roll, size, sizeClass }) => <tr className={className}>
  <td title={title}>{label}</td><td>{buy}</td><td>{contracts}</td><td>{avg}</td><td>{mark}</td>
  <td className={sizeClass}>{share(size)}</td><td className={tone(pnl)}>{signed(pnl)}</td><td>{share(roll && isNum(pays) ? (pays / roll) * 100 : null)}</td>
</tr>;

// The panels sit in the empty space either side of the Analyst window, like the Source panel on its right.
const RAIL_MIN_WIDTH = 360;
const RAIL_MAX_WIDTH = 480;
const GAP = 12;
const MARGIN = 8;
// One book docks at a time: the newest report's, when a chat holds more than one.
const books = [];
const watchers = new Set();
const announce = () => watchers.forEach(watch => watch());

/** Where the two panels go, or null when the book reads inside the report: no window, no room, or a newer report's book. */
function useRails(anchor) {
  const [rails, setRails] = useState(null);
  const [newest, setNewest] = useState(false);
  useLayoutEffect(() => {
    const self = {};
    const watch = () => setNewest(books[books.length - 1] === self);
    books.push(self);
    watchers.add(watch);
    announce();
    return () => {
      books.splice(books.indexOf(self), 1);
      watchers.delete(watch);
      announce();
    };
  }, []);
  useLayoutEffect(() => {
    const host = anchor.current?.closest('.analyst-panel');
    if (!host || !newest) {
      setRails(null);
      return undefined;
    }
    const place = () => {
      const frame = host.getBoundingClientRect();
      const room = Math.min(frame.left, window.innerWidth - frame.right) - GAP - MARGIN;
      const next = room >= RAIL_MIN_WIDTH ? { host, width: Math.min(RAIL_MAX_WIDTH, Math.floor(room)), left: frame.left, right: frame.right,
        top: frame.top, height: frame.height } : null;
      setRails(current => (current && next && Object.keys(next).every(key => current[key] === next[key]) ? current : next));
    };
    place();
    // The window resizes from its edge and recenters with the viewport.
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    resized?.observe(host);
    window.addEventListener('resize', place);
    return () => {
      resized?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor, newest]);
  return rails;
}

export default function AnalystKalshiBook({ book }) {
  const { limits, groups, dates } = book;
  const calendar = settlementCalendar(dates);
  const outside = [...calendar.earlier, ...calendar.later];
  const rows = [];
  for (const group of groups) {
    // The asset class's summary: its direction when every bet shares one, its contracts, and its totals.
    const ways = [...new Set(group.bets.map(bet => bet.direction).filter(Boolean))];
    const groupWay = WAY[ways.length === 1 ? ways[0] : ways.length ? 'MIXED' : ''] || ['', ''];
    rows.push(<Row key={group.id} className="analyst-book__category" roll={book.roll} pnl={group.pnl} pays={group.pays} size={group.pct}
      buy={<span className={groupWay[1]}>{groupWay[0]}</span>} contracts={count(group.pays)}
      label={<>{group.label}{group.separate && <span className="is-muted"> · separate</span>}</>} />);
    for (const bet of group.bets) {
      const way = WAY[bet.direction] || ['', ''];
      const key = `${group.id}-${bet.market}-${bet.day}`;
      rows.push(<Row key={key} className="analyst-book__bet" roll={book.roll} pnl={bet.pnl} pays={bet.pays} size={bet.pct}
        sizeClass={bet.over ? 'is-negative' : undefined} buy={<span className={way[1]}>{way[0]}</span>}
        label={<>{bet.market}<span className="is-muted"> · {bet.day ? fullDay(bet.day) : 'awaiting settlement'}</span></>} />);
      bet.lines.forEach((line, index) => {
        const side = SIDE[line.side] || [line.side, ''];
        rows.push(<Row key={`${key}-${line.ticker || index}`} className="analyst-book__line" label={lineLabel(line)} title={line.ticker}
          buy={<span className={side[1]}>{side[0]}</span>} contracts={count(line.contracts)}
          avg={cents(line.contracts ? line.cost / line.contracts : null)} mark={cents(line.bid)}
          roll={book.roll} pnl={line.pnl} pays={line.contracts} size={line.pct} sizeClass="is-muted" />);
      });
    }
  }
  const anchor = useRef(null);
  const rails = useRails(anchor);
  const figures = <dl className="analyst-book__figures" aria-label="Bankroll limits">
    {[['Available', money(book.inPlay.room)],
      ['Account', money(book.roll), limits.halved ? <span className="is-negative">{money(book.roll - limits.high)} from high · limits halved</span> : null],
      ['Current', share(book.inPlay.pct), `of ${limit(limits.inPlayPct)}`],
      [book.separate.label, share(book.separate.pct), `of ${limit(limits.separatePct)}`],
      ['Daily', limit(limits.perDatePct), isNum(book.roll) ? money((book.roll * limits.perDatePct) / 100) : null],
      ['Bet', limit(limits.perBetPct), isNum(book.roll) ? money((book.roll * limits.perBetPct) / 100) : null],
    ].map(([label, value, note]) => <div key={label} className="analyst-book__figure">
      <dt>{label}</dt><dd>{value}{note && <span className="is-muted"> {note}</span>}</dd></div>)}
  </dl>;
  const settling = <>
    <table className="analyst-book__calendar" aria-label="Settlement calendar">
      <thead><tr>{calendar.columns.map(name => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{calendar.rows.map((week, index) => <tr key={week[0].day}>
        {week.map((cell, column) => <Square key={cell.day} cell={cell} first={index === 0 && column === 0} limits={limits} roll={book.roll} />)}</tr>)}</tbody>
    </table>
    {outside.length > 0 && <p className="analyst-book__foot">
      {outside.map(date => `${dayText(date.day, { month: 'short', day: 'numeric', year: 'numeric' })} ${share(date.pct)} of ${limit(limits.perDatePct)}`).join(' · ')}</p>}
  </>;
  // Beside the window the Contracts column reads Qty, so all eight columns fit the panel.
  const ledger = groups.length ? <div className="analyst-book__scroll"><table className="analyst-drivers__table analyst-book__ledger" aria-label="Bets">
    <thead><tr><th>Bet</th><th>Buy</th><th title="Contracts">{rails ? 'Qty' : 'Contracts'}</th><th>Cost</th><th>Market</th><th>Size</th><th>P&amp;L</th><th>Pays</th></tr></thead>
    <tbody>{rows}
      <Row className="analyst-book__total" label="All bets" roll={book.roll} pnl={book.total.pnl} pays={book.total.pays} size={book.total.pct} />
    </tbody>
  </table></div> : <p className="analyst-book__foot analyst-book__empty">No open bets.</p>;
  if (!rails) return <section ref={anchor} className="analyst-book" aria-label="Bankroll">{figures}{settling}{ledger}</section>;
  const rail = (side, left) => ({ className: `analyst-book-rail analyst-book-rail--${side}`,
    style: { left, top: rails.top, width: rails.width, maxHeight: rails.height } });
  // The anchor holds the book's place in the report and hides the Bankroll heading above it.
  return <>
    <span ref={anchor} className="analyst-book-anchor" hidden />
    {createPortal(<>
      <aside {...rail('bankroll', rails.left - GAP - rails.width)} aria-label="Bankroll">
        <h2>Bankroll</h2>
        <div className="analyst-prediction-report analyst-book">{figures}{settling}</div>
      </aside>
      <aside {...rail('bets', rails.right + GAP)} aria-label="Open bets">
        <h2>Bets</h2>
        <div className="analyst-prediction-report analyst-book">{ledger}</div>
      </aside>
    </>, rails.host)}
  </>;
}
