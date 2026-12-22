import React, { useMemo, useRef, useState } from 'react';
import LoadingIndicator from '../common/LoadingIndicator';
import PopoverSelect from '../common/PopoverSelect';
import { useSurfaceActivity } from '../common/PersistentSurface';
import useFuturesBoard from '../../hooks/useFuturesBoard';
import { delayedMarkerMarketContext } from '../../utils/delayedMarkerMarketContext';
import AnalystSpinner from './AnalystSpinner';
import DelayedDataMarker from './DelayedDataMarker';
import { rangeWidthRun, rangeWidthSentence } from '../../utils/rangeWidthRun';
import RangeWidthTicks from './RangeWidthTicks';
import './FuturesSheet.css';

// The dock's Futures window: one spreadsheet row per contract, grouped by asset class. Figures come from /api/futures/board
// (src/services/futuresBoard.cjs); a reading nobody publishes is a dash, never an estimate.

const DASH = '–';
// Every contract trades Sunday evening to Friday 17:00 New York, except crypto, which CME trades every day.
const FUTURES_MARKET = delayedMarkerMarketContext({ symbol: 'ES=F' });
const CRYPTO_MARKET = delayedMarkerMarketContext({ secType: 'CRYPTO' });
const ARROWS = { BULLISH: ['↑', 'Bullish', 'is-positive'], BEARISH: ['↓', 'Bearish', 'is-negative'], NEUTRAL: ['→', 'Neutral', ''] };
const SOURCE_LABELS = { contractQuotes: 'Prices', histories: 'Price history', rangeQuotes: 'Range prices', riskRanges: 'Risk Ranges',
  riskRangeHistory: 'Range history', cryptoQuantHistory: 'Crypto Quant history', cryptoQuant: 'Crypto Quant', hedgai: 'Tick', securityIntelligence: 'Trade', publishedStatements: 'Metals Trade',
  alphaCodeWatch: 'Alpha Codes', volatility: 'Implied volatility', cftc: 'CFTC' };

const known = (value) => typeof value === 'number' && Number.isFinite(value);
const fixed = (value, digits) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const whole = (value) => (known(value) ? fixed(value, 0) : DASH);
const toneOf = (value) => (!known(value) || value === 0 ? '' : value > 0 ? 'is-positive' : 'is-negative');

/** A contract's price as its exchange quotes it: decimals, or points and 32nds with the part of a 32nd cut to one digit. */
export function formatContractPrice(value, format = {}) {
  if (!known(value)) return DASH;
  if (!format.thirtySeconds) return fixed(value, format.digits ?? 2);
  const parts = format.thirtySeconds;
  const total = Math.round(value * 32 * parts);
  const points = Math.floor(total / (32 * parts));
  const left = total - points * 32 * parts;
  const ticks = String(Math.floor(left / parts)).padStart(2, '0');
  return `${points}'${ticks}${parts > 1 ? `.${Math.floor(((left % parts) / parts) * 10)}` : ''}`;
}

/** A published range bound: whole numbers for large levels, three decimals for exchange rates. */
export const formatRangeLevel = (value) => (!known(value) ? DASH
  : fixed(value, Math.abs(value) >= 1000 ? 0 : Math.abs(value) < 2 ? 3 : 2));

// Moves carry no sign: green is up and red is down, as on the rest of the dashboard.
const move = (value) => {
  if (!known(value)) return { text: DASH, tone: 'is-empty' };
  const rounded = Number(value.toFixed(2));
  return { text: `${fixed(Math.abs(rounded), 2)}%`, tone: toneOf(rounded) };
};
const plain = (value, text) => (known(value) ? { text } : { text: DASH, tone: 'is-empty' });
const signed = (value) => (known(value) ? { text: whole(value), tone: toneOf(value) } : { text: DASH, tone: 'is-empty' });

const signal = (name, reading, detail) => {
  const arrow = ARROWS[reading?.direction];
  if (!arrow) return { text: DASH, tone: 'is-empty', title: `No published ${name}` };
  return { text: arrow[0], tone: arrow[2], label: `${name}: ${arrow[1]}`,
    title: [`${name}: ${arrow[1]}`, ...detail, reading.date].filter(Boolean).join(' · ') };
};

// Range structure reads the published range against its earlier publications, as the Predictive Markets board does.
const RUNS = { high: { 1: 'HH', '-1': 'LH' }, low: { 1: 'HL', '-1': 'LL' } };
const STEPS = { '+': ['is-higher', 'higher'], '-': ['is-lower', 'lower'], '=': ['', 'unchanged'] };
const sessionDay = (value) => new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const WIDTH_STEPS = { '+': 'wider', '-': 'narrower', '=': 'unchanged' };
const widthText = (value, unit) => (unit === 'bp' ? `${value} bp` : `${value.toFixed(1)}%`);

/** One leg's run (HH 2, LL 3) and its session-to-session ticks, oldest to today. */
const leg = (row, side) => {
  const reading = row.structure?.[side];
  if (!reading) return { text: DASH, tone: 'is-empty' };
  const name = RUNS[side][reading.direction];
  const levels = row.structure.sessions.map((session) => `${sessionDay(session.date)} ${formatRangeLevel(session[side])}`).join(' · ');
  return { title: levels, label: `${side === 'high' ? 'Highs' : 'Lows'}: ${name ? `${name} ${reading.run}` : 'no run'}; ${[...reading.steps].map((step) => STEPS[step][1]).join(', ')}`,
    text: <span className="futures-sheet__leg">
      <b className={reading.direction > 0 ? 'is-positive' : reading.direction < 0 ? 'is-negative' : 'is-empty'}>{name ? `${name} ${reading.run}` : DASH}</b>
      <span className="futures-sheet__ticks">{[...reading.steps].map((step, index) => <i key={index} className={STEPS[step][0] || undefined} />)}</span>
    </span> };
};

/** Width against the session before, a tick a session; a click shows each session's percent change above the ticks. */
const widthLeg = (row) => {
  const sessions = row.structure?.sessions;
  if (!sessions?.length) return { text: DASH, tone: 'is-empty' };
  const widths = sessions.map((session) => session.width);
  const reading = rangeWidthRun(widths);
  const format = (width) => widthText(width, row.structure.unit);
  const sentence = rangeWidthSentence(reading, widths, format);
  const listed = sessions.map((session) => `${sessionDay(session.date)} ${format(session.width)}`).join(' · ');
  return { title: `${sentence} · ${listed}`, label: `Width: ${sentence}; ${[...reading.steps].map((step) => WIDTH_STEPS[step]).join(', ')}`,
    text: <RangeWidthTicks widths={widths} className="futures-sheet__ticks" label={`Width: ${sentence}; ${[...reading.steps].map((step) => WIDTH_STEPS[step]).join(', ')}`} /> };
};

/** 1,240,000 → 1.24M, 33,400 → 33.4K: volume short enough to compare down a column. */
const compact = (value) => (!known(value) ? DASH : value >= 1e6 ? `${(value / 1e6).toFixed(2)}M`
  : value >= 1e3 ? `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}K` : fixed(value, 0));
const MONTHS_HEADER = <div className="futures-sheet-months__row is-header" aria-hidden="true">
  <span>Month</span><span>Today</span><span>Share</span><span>3D avg</span></div>;
/** A month in the list with its volume: today so far, its share of today's across the listed months, and its three-session average. */
const monthOption = (item) => (!('volume' in item) ? item.month
  : <span className="futures-sheet-months__row" title={`${item.symbol} · volume today, share of today's volume across these months, average of the last three sessions`}>
    <span>{item.month}</span><span>{compact(item.volume)}</span><span>{known(item.share) ? `${Math.round(item.share)}%` : DASH}</span>
    <span>{compact(item.average)}</span>
  </span>);

/** The row's delivery month; a click lists the others still trading and the row follows the one picked. */
const monthCell = (row, { pick, loading }) => {
  if (!row.contract) return { text: DASH, tone: 'is-empty' };
  const { symbol, month } = row.contract;
  if (!(row.months?.length > 1)) return { text: month, title: symbol };
  return { title: symbol, tone: `is-select${symbol === row.activeContract ? '' : ' is-picked'}`,
    text: <PopoverSelect ariaLabel={`${row.name} month`} value={symbol} onChange={(value) => pick(row, value)}
      options={row.months.map((item) => ({ value: item.symbol, label: monthOption(item) }))}
      header={row.months.some((item) => 'volume' in item) ? MONTHS_HEADER : null}
      buttonLabel={loading ? <AnalystSpinner size={10} elapsed label="Loading month" /> : month}
      menuClassName="futures-sheet-months" menuMinWidth={64} menuOffset={1} /> };
};

const COLUMNS = [
  { title: 'Contract', columns: [
    { key: 'name', label: 'Name', width: 116, align: 'left', read: (row) => ({ text: row.name }) },
    { key: 'symbol', label: 'Sym', width: 38, align: 'left', read: (row) => ({ text: row.id }) },
    { key: 'month', label: 'Month', width: 46, align: 'left', help: 'The delivery month with the most volume over the last three sessions. Click one to show another month; a picked month is blue', read: monthCell },
  ] },
  { title: 'Price', columns: [
    { key: 'last', label: 'Last', width: 74, read: (row) => (row.price ? { text: <>{formatContractPrice(row.price.value, row.format)}
      <DelayedDataMarker status="delayed" updatedAt={row.price.asOf} {...(row.group === 'crypto' ? CRYPTO_MARKET : FUTURES_MARKET)} /></> } : { text: DASH, tone: 'is-empty' }) },
    { key: 'day', label: 'Day', width: 50, help: "Against this delivery month's prior close", read: (row) => move(row.changes.day) },
    { key: 'd15', label: '15D', width: 50, help: 'Against 15 sessions ago, same delivery month', read: (row) => move(row.changes.d15) },
    { key: 'm1', label: '1M', width: 50, help: 'Against one calendar month ago, same delivery month', read: (row) => move(row.changes.m1) },
    { key: 'm3', label: '3M', width: 50, help: 'Against three calendar months ago, same delivery month', read: (row) => move(row.changes.m3) },
    { key: 'm6', label: '6M', width: 54, help: 'Against six calendar months ago, same delivery month', read: (row) => move(row.changes.m6) },
  ] },
  { title: 'Signals', columns: [
    { key: 'published', label: 'Published on', width: 96, align: 'left', help: 'What Hedgeye publishes the signals and range on',
      read: (row) => (row.published ? { text: <>{row.published.label}{row.published.inverse && <i>inv</i>}</>,
        title: row.published.inverse ? `Signals and range are for the ${row.published.label}, which moves opposite to the contract. Setup is for the contract.` : undefined }
        : { text: DASH, tone: 'is-empty' }) },
    { key: 'tick', label: 'Ti', width: 26, align: 'center', help: 'Tick', read: (row) => signal('Tick', row.tick, [row.tick?.ticker && `HedgAI ${row.tick.ticker}`]) },
    { key: 'trade', label: 'Ta', width: 26, align: 'center', help: 'Trade', read: (row) => signal('Trade', row.trade, [row.trade?.source]) },
    { key: 'trend', label: 'Te', width: 26, align: 'center', help: 'Trend',
      read: (row) => signal('Trend', row.trend, [row.alphaBreaks?.trend ? `Alpha Code ${row.alphaBreaks.trend.level}` : row.trend?.source]) },
  ] },
  { title: 'Risk Range', columns: [
    { key: 'low', label: 'Low', width: 54, read: (row) => ({ ...plain(row.range?.low, formatRangeLevel(row.range?.low)), title: row.range?.date }) },
    { key: 'high', label: 'High', width: 54, read: (row) => ({ ...plain(row.range?.high, formatRangeLevel(row.range?.high)), title: row.range?.date }) },
  ] },
  { title: 'Range structure', columns: [
    { key: 'highs', label: 'Highs', width: 100, align: 'left', help: 'Range top against the session before: run of higher or lower highs, then each session, oldest to today',
      read: (row) => leg(row, 'high') },
    { key: 'lows', label: 'Lows', width: 100, align: 'left', help: 'Range bottom against the session before: run of higher or lower lows, then each session, oldest to today',
      read: (row) => leg(row, 'low') },
    { key: 'width', label: 'Width', width: 66, align: 'center', help: 'Range width against the session before, oldest to today: green wider, red narrower. Click the ticks for each session\'s percent change',
      read: widthLeg },
  ] },
  { title: '', columns: [
    { key: 'setup', label: 'Setup', width: 46, align: 'center', help: 'Long: Trade and Trend both Bullish in the bottom third of the range. Short: both Bearish in the top third.',
      read: (row) => (row.setup.side ? { text: row.setup.side === 'LONG' ? 'Long' : 'Short', tone: row.setup.side === 'LONG' ? 'is-positive' : 'is-negative' }
        : { text: DASH, tone: 'is-empty', title: row.setup.reason || undefined }) },
  ] },
  { title: 'Volatility', columns: [
    { key: 'atrPct', label: '14D ATR', width: 50, help: 'Average true range of the last 14 completed sessions, as % of price',
      read: (row) => plain(row.volatility.atrPct, `${row.volatility.atrPct?.toFixed(2)}%`) },
    { key: 'realized', label: '21D RV', width: 48, help: 'Realized volatility of the last 21 daily returns, annualized',
      read: (row) => plain(row.volatility.realized, `${row.volatility.realized?.toFixed(1)}%`) },
    { key: 'implied', label: 'IV', width: 48, help: "Cboe's implied volatility index for the market, where one exists",
      read: (row) => ({ ...plain(row.volatility.implied?.value, `${row.volatility.implied?.value.toFixed(1)}%`), title: row.volatility.implied?.symbol }) },
  ] },
  { title: 'Per contract ($)', columns: [
    { key: 'point', label: '1 point', width: 68, help: 'Dollar value of a one-point move in the quoted price', read: (row) => plain(row.perContract.point, fixed(row.perContract.point, row.perContract.point < 1 ? 1 : 0)) },
    { key: 'notional', label: 'Notional', width: 66, help: 'Price times the value of one point', read: (row) => plain(row.perContract.notional, whole(row.perContract.notional)) },
    { key: 'atr', label: 'ATR', width: 56, help: "One day's average true range, in dollars", read: (row) => plain(row.perContract.atr, whole(row.perContract.atr)) },
    { key: 'atr2', label: '2× ATR', width: 56, help: 'Loss per contract at a two-ATR stop', read: (row) => plain(row.perContract.atr, whole(row.perContract.atr * 2)) },
  ] },
  { title: 'Trading', columns: [
    { key: 'volume', label: 'Volume', width: 70, help: 'Contracts traded this session in the month shown', read: (row) => plain(row.volume, whole(row.volume)) },
    { key: 'next', label: 'Next mo.', width: 56, help: 'The next delivery month against this one: + costs more, − costs less',
      read: (row) => (row.next ? { text: `${row.next.pct > 0 ? '+' : row.next.pct < 0 ? '-' : ''}${Math.abs(row.next.pct).toFixed(2)}%`, title: `${row.next.month} (${row.next.symbol})` }
        : { text: DASH, tone: 'is-empty' }) },
  ] },
  { title: 'CFTC speculators', dated: true, columns: [
    { key: 'net', label: 'Net', width: 70, help: 'Speculators’ net contracts, futures and options combined',
      read: (row) => ({ ...signed(row.positioning?.net), title: row.positioning ? `${row.positioning.cohort}, ${row.positioning.reportDate}` : undefined }) },
    { key: 'week', label: 'W/W', width: 62, help: 'Change on the week', read: (row) => signed(row.positioning?.weekChange) },
    { key: 'z', label: '1Y Z', width: 46, help: 'Net against its own last year; outlined at 2 or more', read: (row) => {
      const z = row.positioning?.zScore1Y;
      return known(z) ? { text: z.toFixed(2), tone: `${toneOf(z)}${Math.abs(z) >= 2 ? ' is-extreme' : ''}` } : { text: DASH, tone: 'is-empty' };
    } },
  ] },
];
const CELLS = COLUMNS.flatMap((group) => group.columns.map((column, index) => ({ ...column, closes: index === group.columns.length - 1 })));
const TOTAL_WIDTH = CELLS.reduce((sum, column) => sum + column.width, 0);

const shortDay = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value || '')
  ? new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : null);
const pacificTime = (value) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value)).map(({ type, value: text }) => [type, text]));
  return `${parts.month} ${parts.day} ${parts.hour}:${parts.minute} PT`;
};

function ContractRow({ row, month }) {
  return <tr data-contract={row.id} className={row.setup.side ? `is-${row.setup.side.toLowerCase()}` : undefined}>
    {CELLS.map((column, index) => {
      const { text, tone = '', title, label } = column.read(row, month);
      const Cell = index === 0 ? 'th' : 'td';
      return <Cell key={column.key} scope={index === 0 ? 'row' : undefined} title={title} aria-label={label} data-column={column.key}
        className={`is-${column.align || 'right'}${column.closes ? ' closes-group' : ''}${tone ? ` ${tone}` : ''}`}>{text}</Cell>;
    })}
  </tr>;
}

export default function FuturesSheet() {
  // Months picked in place of the most-traded one, by contract; a row without one keeps following the volume.
  const [picked, setPicked] = useState({});
  const months = Object.values(picked).sort().join(',');
  const { board, failed, months: answered } = useFuturesBoard(useSurfaceActivity(), months);
  const pick = (row, symbol) => setPicked(({ [row.id]: _previous, ...others }) => (
    symbol === row.activeContract ? others : { ...others, [row.id]: symbol }));
  const isLoading = (row) => answered !== months && (picked[row.id] || row.activeContract) !== row.contract?.symbol;
  const [tab, setTab] = useState('all');
  const bodyRef = useRef(null);
  const groups = useMemo(() => (board?.groups || []).filter((group) => tab === 'all' || group.id === tab)
    .map((group) => ({ ...group, rows: board.rows.filter((row) => row.group === group.id) })), [board, tab]);
  const newest = useMemo(() => (board?.rows || []).map((row) => row.price?.asOf).filter(Boolean).sort().at(-1), [board]);
  const missing = Object.entries(board?.sourceStatus || {}).filter(([, status]) => status === 'failed').map(([key]) => SOURCE_LABELS[key] || key);
  const choose = (id) => { setTab(id); if (bodyRef.current) bodyRef.current.scrollTop = 0; };

  return <section className="futures-sheet" aria-label="Futures">
    <header className="futures-sheet__header">
      <h2>Futures</h2>
      {newest && <time dateTime={newest}>{pacificTime(newest)}</time>}
      {(failed || missing.length > 0) && board && <span className="futures-sheet__missing" role="status">
        {failed ? 'Not refreshed' : `Not refreshed: ${missing.join(', ')}`}</span>}
      {board && <div className="futures-sheet__tabs" role="group" aria-label="Asset class">
        {[{ id: 'all', tab: 'All' }, ...board.groups].map((group) => <button key={group.id} type="button" aria-pressed={tab === group.id}
          className={tab === group.id ? 'is-active' : undefined} onClick={() => choose(group.id)}>{group.tab}</button>)}
      </div>}
    </header>
    {!board ? <div className="futures-sheet__empty">{failed ? 'Unavailable' : <LoadingIndicator label="Loading futures" centered />}</div>
      : <div className="futures-sheet__body" ref={bodyRef}>
        <table>
          <colgroup>{CELLS.map((column) => <col key={column.key} style={{ width: `${(column.width / TOTAL_WIDTH) * 100}%` }} />)}</colgroup>
          <thead>
            <tr className="futures-sheet__bands">{COLUMNS.map((group) => <th key={group.title || 'setup'} colSpan={group.columns.length} scope="colgroup" className="closes-group">
              {group.title}{group.dated && board.positioningDate ? ` · ${shortDay(board.positioningDate)}` : ''}</th>)}</tr>
            <tr className="futures-sheet__labels">{CELLS.map((column) => <th key={column.key} scope="col" title={column.help}
              className={`is-${column.align || 'right'}${column.closes ? ' closes-group' : ''}`}>{column.label}</th>)}</tr>
          </thead>
          {groups.map((group) => <tbody key={group.id}>
            <tr className="futures-sheet__class"><th colSpan={CELLS.length} scope="rowgroup">{group.label}</th></tr>
            {group.rows.map((row) => <ContractRow key={row.id} row={row} month={{ pick, loading: isLoading(row) }} />)}
          </tbody>)}
        </table>
      </div>}
  </section>;
}
