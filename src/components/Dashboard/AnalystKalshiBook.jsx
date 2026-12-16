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

const lineLabel = line => [line.subtitle || [ABOVE[line.strikeType], isNum(line.strike) ? line.strike.toLocaleString('en-US', { maximumFractionDigits: 4 }) : line.ticker]
  .filter(Boolean).join(' '), line.tag].filter(Boolean).join(' · ');

/**
 * The weeks from this one (the next, on a quiet weekend) to the last settlement date (six at most; later dates are listed under the grid). Saturday
 * and Sunday get a column only when something shown settles on one.
 */
export function settlementCalendar(dates, now = today(), maxWeeks = WEEKS) {
  // On a weekend with nothing settling before Monday, the week that is over is not drawn.
  const weekday = (utc(now).getUTCDay() + 6) % 7;
  const monday = addDays(now, -weekday);
  const start = weekday > 4 && !dates.some(date => date.day >= now && date.day < addDays(monday, 7)) ? addDays(monday, 7) : monday;
  const end = addDays(start, maxWeeks * 7 - 1);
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

export const SIDE_TONE = { LONG: 'is-positive', SHORT: 'is-negative' };
/** A day's net share of the roll; a report saved before the net limit carries only the gross. */
const netOf = entry => (isNum(entry?.netPct) ? entry.netPct : entry?.pct ?? null);
const sideFirst = side => (left, right) => (left.side === side ? 0 : 1) - (right.side === side ? 0 : 1) || (right.pct || 0) - (left.pct || 0);
// A line's direction; a report saved before lines carried one reads it from the strike and what was bought.
const LINE_WAY = { greater: ['LONG', 'SHORT'], greater_or_equal: ['LONG', 'SHORT'], less: ['SHORT', 'LONG'], less_or_equal: ['SHORT', 'LONG'] };
const wayOfLine = line => (['LONG', 'SHORT'].includes(line.direction) ? line.direction : LINE_WAY[line.strikeType]?.[line.side === 'YES' ? 0 : 1] || null);
/** One market's bet on a day as a row per side: a market held both ways reads once long and once short. */
const partsOf = (bet) => {
  if (bet.direction !== 'MIXED' || !bet.lines?.length) return [{ market: bet.market, side: ['LONG', 'SHORT'].includes(bet.direction) ? bet.direction : null, pct: bet.pct, cost: bet.cost }];
  const parts = new Map();
  bet.lines.forEach((line) => {
    const side = wayOfLine(line);
    const part = parts.get(side) || { market: bet.market, side, pct: 0, cost: 0 };
    parts.set(side, { ...part, pct: part.pct + (line.pct || 0), cost: part.cost + (line.cost || 0) });
  });
  return [...parts.values()];
};
/**
 * A day's categories, each once: its net (longs less shorts, undirected bets added) in its larger side's colour, the
 * day's net side first and the largest first; under each, its markets by side (open bets only; a settled day keeps its
 * categories but not its markets). User-specified 2026-12-07.
 */
const categoriesOf = (entry, groups, separateLabel) => {
  if (!entry) return [];
  const labels = new Map();
  (entry?.sections || []).filter(section => section.label !== separateLabel).forEach((section) => {
    const own = labels.get(section.label) || { label: section.label, LONG: 0, SHORT: 0, flat: 0, buys: new Set() };
    own[section.side === 'LONG' || section.side === 'SHORT' ? section.side : 'flat'] += section.pct || 0;
    own.buys.add(section.buy || null);
    labels.set(section.label, own);
  });
  return [...labels.values()].map((own) => {
    const side = own.LONG > own.SHORT ? 'LONG' : own.SHORT > own.LONG ? 'SHORT' : null;
    const markets = (groups || []).filter(group => group.label === own.label).flatMap(group => group.bets || [])
      .filter(bet => bet.day === entry.day)
      // A market held both ways keeps its two sides together, the category's side first; markets run by their lead row.
      .map(bet => partsOf(bet).sort(sideFirst(side))).sort((left, right) => sideFirst(side)(left[0], right[0])).flat();
    return { label: own.label, side, pct: Math.abs(own.LONG - own.SHORT) + own.flat, buy: own.buys.size === 1 ? [...own.buys][0] : null, markets };
  }).sort(sideFirst(entry.side));
};
const tenth = value => (isNum(value) ? value.toFixed(1) : 'N/A');

function Square({ cell, first, limits, roll, groups, selected, onSelect }) {
  const { perDatePct, separatePct, separateLabel } = limits;
  const { day, entry, past } = cell;
  const label = first || utc(day).getUTCDate() === 1 ? dayText(day, { month: 'short', day: 'numeric' }) : String(utc(day).getUTCDate());
  const net = netOf(entry);
  // Past days read grey; a day still to settle takes its net side's colour, and a tint when the net is over the limit.
  const over = !past && isNum(entry?.netPct) && net > perDatePct + 0.05;
  const toneOf = side => (past ? 'is-muted' : SIDE_TONE[side] || 'is-muted');
  const apart = entry?.separate > 0 && roll ? (entry.separate / roll) * 100 : null;
  // A day with more lines than its square holds gets an arrow in its top right corner: opened, the square runs down
  // over the days beneath it, on top of them (user-specified 2026-12-07).
  const square = useRef(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const node = square.current;
    if (!node || open) return undefined;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    watch?.observe(node);
    return () => watch?.disconnect();
  }, [open, entry, groups]);
  const body = <div className="analyst-book__square" ref={square}>
    <span className="analyst-book__date">{label}</span>
    {/* The day's net, then what it holds in all (the gross) in brackets. */}
    {(entry || !past) && <span><strong className={`analyst-book__net ${toneOf(entry?.side)}`}>{share(net ?? 0)}</strong>
      {entry && isNum(entry.netPct) && entry.pct > 0 && <span className="analyst-book__gross">({share(entry.pct)})</span>}</span>}
    {isNum(apart) && <span className={`analyst-book__in is-tier2 ${past ? 'is-muted' : apart > separatePct + 0.05 ? 'is-negative' : ''}`}>
      <span>{separateLabel}</span><span>{apart.toFixed(1)}</span></span>}
    {categoriesOf(entry, groups, separateLabel).map(section => <React.Fragment key={section.label}>
      <span className={`analyst-book__in is-tier2 ${toneOf(section.side)}`}><span>{section.label}</span><span>{tenth(section.pct)}</span></span>
      {section.markets.map(bet => <span key={`${bet.market}-${bet.side}`} className={`analyst-book__in is-tier3 ${toneOf(bet.side)}`}>
        <span>{bet.market}</span><span>{tenth(bet.pct)}</span></span>)}
    </React.Fragment>)}
  </div>;
  // Every day is a button: one with nothing settling opens to say so. The square never grows with what it holds.
  return <td className={['analyst-book__day', past && 'is-past', cell.today && 'is-today', selected && 'is-selected',
    over && (entry.side === 'LONG' ? 'is-over-long' : 'is-over-short'), long && open && 'is-open'].filter(Boolean).join(' ')}>
    <button type="button" className="analyst-book__pick" aria-pressed={selected} aria-label={`Show ${fullDay(day)}`} onClick={() => onSelect(day)}>{body}</button>
    {long && <button type="button" className="analyst-book__more" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${fullDay(day)}`}
      onClick={() => setOpen(value => !value)}>{open ? '▴' : '▾'}</button>}
  </td>;
}

/** The selected day in full: the net, each category with what was bought, then its markets; share of the roll and cost. */
function DayDetail({ day, entry, limits, roll, groups, past, emptyDay }) {
  if (!day) return null;
  if (!entry) {
    return <table className="analyst-book__detail" aria-label={`${fullDay(day)} bets`}>
      <thead><tr><th scope="col">{fullDay(day)}</th><th /><th scope="col" className="is-muted">{share(0)}</th><th /></tr></thead>
      <tbody><tr className="is-muted"><td>{emptyDay}</td><td /><td /><td /></tr></tbody>
    </table>;
  }
  const dollars = pct => (roll && isNum(pct) ? money((roll * pct) / 100) : 'N/A');
  const toneOf = side => (past ? 'is-muted' : SIDE_TONE[side] || 'is-muted');
  const apart = entry.separate > 0 && roll ? (entry.separate / roll) * 100 : null;
  return <table className="analyst-book__detail" aria-label={`${fullDay(entry.day)} bets`}>
    <thead><tr><th scope="col">{fullDay(entry.day)}</th><th /><th scope="col" className={toneOf(entry.side)}>{share(netOf(entry))}</th><th /></tr></thead>
    <tbody>
      {categoriesOf(entry, groups, limits.separateLabel).map(section => <React.Fragment key={section.label}>
        <tr className={`is-tier2 ${toneOf(section.side)}`}>
          <td>{section.label}</td><td>{SIDE[section.buy]?.[0] || ''}</td><td>{share(section.pct)}</td><td>{dollars(section.pct)}</td></tr>
        {section.markets.map(bet => <tr key={`${bet.market}-${bet.side}`} className={`is-tier3 ${toneOf(bet.side)}`}>
          <td>{bet.market}</td><td /><td>{share(bet.pct)}</td><td>{money(bet.cost)}</td></tr>)}
      </React.Fragment>)}
      {isNum(apart) && <tr className="is-tier2 is-muted"><td>{limits.separateLabel}</td><td /><td>{share(apart)}</td><td>{money(entry.separate)}</td></tr>}
    </tbody>
  </table>;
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
// The calendar panel takes a fifth of the bets panel's width, and the Analyst window moves right by that much so the
// three still fill the same span (user-specified 2026-12-07).
const ACCOUNT_SHARE = 0.2;
const SHIFT = '--analyst-window-shift';
const MARGIN = 8;
// One book docks at a time: the newest report's, when a chat holds more than one.
const books = [];
const watchers = new Set();
const announce = () => watchers.forEach(watch => watch());

/** A book's anchor in the report and where its two panels dock. */
export function useBookRails() {
  const anchor = useRef(null);
  return { anchor, rails: useRails(anchor) };
}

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
    const frameWindow = host.closest('.dashboard-workspace-window');
    let shifted = 0;
    const shiftWindow = shift => {
      shifted = frameWindow ? shift : 0;
      if (shift) frameWindow?.style.setProperty(SHIFT, `${shift}px`);
      else frameWindow?.style.removeProperty(SHIFT);
    };
    const place = () => {
      const frame = host.getBoundingClientRect();
      // Measured as if the window sat centred: the shift this hook applied comes back out.
      const left = frame.left - shifted;
      const right = frame.right - shifted;
      const room = Math.min(left, window.innerWidth - right) - GAP - MARGIN;
      const width = Math.min(RAIL_MAX_WIDTH, Math.floor(room));
      const shift = room >= RAIL_MIN_WIDTH && frameWindow ? Math.round(width * ACCOUNT_SHARE) : 0;
      shiftWindow(shift);
      const next = room >= RAIL_MIN_WIDTH ? { host, accountWidth: width + shift, betsWidth: width - shift, left: left + shift, right: right + shift,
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
      shiftWindow(0);
    };
  }, [anchor, newest]);
  return rails;
}

/** The calendar of what each day holds, the days outside it, and the picked day in full. */
export function BookCalendar({ label, dates, past = [], groups, limits = {}, roll, weeks, emptyDay }) {
  const held = new Set(dates.map(date => date.day));
  const calendar = settlementCalendar([...past.filter(date => !held.has(date.day)), ...dates]
    .sort((left, right) => left.day.localeCompare(right.day)), undefined, weeks);
  const outside = [...calendar.earlier.filter(date => held.has(date.day)), ...calendar.later];
  const cells = calendar.rows.flat();
  const [picked, setPicked] = useState(null);
  // Until a day is picked the detail shows today's bets, or the next day with any.
  const chosen = cells.find(cell => cell.day === picked) || cells.find(cell => cell.entry && !cell.past) || null;
  return <>
    <div className="analyst-book__months"><table className="analyst-book__calendar" aria-label={label}>
      <thead><tr>{calendar.columns.map(name => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{calendar.rows.map((week, index) => <tr key={week[0].day}>
        {week.map((cell, column) => <Square key={cell.day} cell={cell} first={index === 0 && column === 0} limits={limits} roll={roll} groups={groups}
          selected={chosen?.day === cell.day} onSelect={setPicked} />)}</tr>)}</tbody>
    </table></div>
    {outside.length > 0 && <p className="analyst-book__foot">
      {outside.map(date => `${dayText(date.day, { month: 'short', day: 'numeric', year: 'numeric' })} ${share(netOf(date))}${isNum(limits.perDatePct) ? ` of ${limit(limits.perDatePct)}` : ''}`).join(' · ')}</p>}
    {/* A fixed box: picking a busier day scrolls the detail and never shrinks the calendar's weeks. */}
    <div className="analyst-book__detail-box">
      <DayDetail day={chosen?.day} entry={chosen?.entry} limits={limits} roll={roll} groups={groups} past={chosen?.past} emptyDay={emptyDay} />
    </div>
  </>;
}

/** The two panels beside the Analyst window, or one section inside the report without the room. Every book uses these. */
export function BookPanels({ anchor, rails, figures, calendar, ledger, rightLabel }) {
  if (!rails) return <section ref={anchor} className="analyst-book" aria-label="Account">{figures}{calendar}{ledger}</section>;
  const rail = (side, left) => ({ className: `analyst-book-rail analyst-book-rail--${side}`,
    style: { left, top: rails.top, width: side === 'account' ? rails.accountWidth : rails.betsWidth, maxHeight: rails.height, ...(side === 'account' ? { height: rails.height } : {}) } });
  // The anchor holds the book's place in the report and hides the Bankroll heading above it.
  return <>
    <span ref={anchor} className="analyst-book-anchor" hidden />
    {createPortal(<>
      <aside {...rail('account', rails.left - GAP - rails.accountWidth)} aria-label="Account">
        <div className="analyst-prediction-report analyst-book">{figures}{calendar}</div>
      </aside>
      <aside {...rail('bets', rails.right + GAP)} aria-label={rightLabel}>
        <div className="analyst-prediction-report analyst-book">{ledger}</div>
      </aside>
    </>, rails.host)}
  </>;
}

export default function AnalystKalshiBook({ book }) {
  const { limits, groups, dates } = book;
  // Past days come from the days remembered after they settled; a held line awaiting settlement stays with the dates.
  const past = Array.isArray(book.past) ? book.past : [];
  const todayNet = netOf([...dates, ...past].find(date => date.day === today())) ?? 0;
  // Asset classes start folded to their summary row; an open one lists its settlement dates, each with its bets and lines.
  const [opened, setOpened] = useState(() => new Set());
  const toggle = id => setOpened((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const wayOf = bets => {
    const ways = [...new Set(bets.map(bet => bet.direction).filter(Boolean))];
    return WAY[ways.length === 1 ? ways[0] : ways.length ? 'MIXED' : ''] || ['', ''];
  };
  const total = (bets, key) => (bets.some(bet => !isNum(bet[key])) ? null : bets.reduce((sum, bet) => sum + bet[key], 0));
  const rows = [];
  for (const group of groups) {
    const groupWay = wayOf(group.bets);
    const open = opened.has(group.id);
    rows.push(<Row key={group.id} className="analyst-book__category" roll={book.roll} pnl={group.pnl} pays={group.pays} size={group.pct}
      buy={<span className={groupWay[1]}>{groupWay[0]}</span>} contracts={count(group.pays)}
      label={<button type="button" className="analyst-book__fold" aria-expanded={open} onClick={() => toggle(group.id)}>
        <span className="analyst-book__caret" aria-hidden="true">{open ? '▾' : '▸'}</span>{group.label}{group.separate && <span className="is-muted"> · separate</span>}</button>} />);
    if (!open) continue;
    const days = [...new Set(group.bets.map(bet => bet.day || ''))];
    for (const day of days) {
      const bets = group.bets.filter(bet => (bet.day || '') === day);
      const dayWay = wayOf(bets);
      rows.push(<Row key={`${group.id}-${day}`} className="analyst-book__when" roll={book.roll} pnl={total(bets, 'pnl')} pays={total(bets, 'pays')}
        size={total(bets, 'pct')} buy={<span className={dayWay[1]}>{dayWay[0]}</span>} label={day ? fullDay(day) : 'Awaiting settlement'} />);
      for (const bet of bets) {
        const way = WAY[bet.direction] || ['', ''];
        const key = `${group.id}-${bet.market}-${bet.day}`;
        rows.push(<Row key={key} className="analyst-book__bet" roll={book.roll} pnl={bet.pnl} pays={bet.pays} size={bet.pct}
          sizeClass={bet.over ? 'is-negative' : undefined} buy={<span className={way[1]}>{way[0]}</span>} label={bet.market} />);
        bet.lines.forEach((line, index) => {
          const side = SIDE[line.side] || [line.side, ''];
          rows.push(<Row key={`${key}-${line.ticker || index}`} className="analyst-book__line" label={lineLabel(line)} title={line.ticker}
            buy={<span className={side[1]}>{side[0]}</span>} contracts={count(line.contracts)}
            avg={cents(line.contracts ? line.cost / line.contracts : null)} mark={cents(line.bid)}
            roll={book.roll} pnl={line.pnl} pays={line.contracts} size={line.pct} sizeClass="is-muted" />);
        });
      }
    }
  }
  const { anchor, rails } = useBookRails();
  const figures = <>
    <dl className="analyst-book__figures" aria-label="Account limits">
      {[['Avail', money(book.inPlay.room)],
        ['Acct', money(book.roll)],
        [limit(limits.perBetPct), isNum(book.roll) ? money((book.roll * limits.perBetPct) / 100) : 'N/A'],
        ['Current', `${share(book.inPlay.pct)} / ${limit(limits.inPlayPct)}`],
        ['Net day', `${share(todayNet)} / ${limit(limits.perDatePct)}`],
        [book.separate.label, `${share(book.separate.pct)} / ${limit(limits.separatePct)}`],
      ].map(([label, value]) => <div key={label} className="analyst-book__figure"><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    {limits.halved && <p className="analyst-book__foot is-negative">{money(book.roll - limits.high)} from high · limits halved</p>}
  </>;
  const settling = <BookCalendar label="Settlement calendar" dates={dates} past={past} groups={groups} limits={limits} roll={book.roll}
    emptyDay="No bets settle this day" />;
  // Beside the window the Contracts column reads Qty, so all eight columns fit the panel.
  const ledger = groups.length ? <div className="analyst-book__scroll"><table className="analyst-drivers__table analyst-book__ledger" aria-label="Bets">
    <thead><tr><th>Bet</th><th>Buy</th><th title="Contracts">{rails ? 'Qty' : 'Contracts'}</th><th>Cost</th><th>Market</th><th>Size</th><th>P&amp;L</th><th>Pays</th></tr></thead>
    <tbody>{rows}
      <Row className="analyst-book__total" label="All bets" roll={book.roll} pnl={book.total.pnl} pays={book.total.pays} size={book.total.pct} />
    </tbody>
  </table></div> : <p className="analyst-book__foot analyst-book__empty">No open bets.</p>;
  return <BookPanels anchor={anchor} rails={rails} rightLabel="Open bets" figures={figures} calendar={settling} ledger={ledger} />;
}
