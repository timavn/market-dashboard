import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw, X } from 'lucide-react';
import { analystWorkspaceApi as api } from '../../services/analyst/analystClient';
import AnalystSpinner from './AnalystSpinner';
import SecurityRangeMeter from './SecurityRangeMeter';
import SecurityRangeChart from './SecurityRangeChart';
import { MarketDataService } from '../../services/api/marketDataService';
import usePositionRisk from '../../hooks/usePositionRisk';
import { CASH_GROUP, groupRows, OPTIONS_GROUP, rangePosition, readingFromRecord, sheetAction } from '../../utils/positioningSheet';
import { ExposureStrip } from './ExposureTree';
import { useSurfaceActivity } from '../common/PersistentSurface';
import useOptionUnderlyings from '../../hooks/useOptionUnderlyings';
import useSecurityRisk from '../../hooks/useSecurityRisk';
import useEarningsDates from '../../hooks/useEarningsDates';
import { earningsWhen } from '../../utils/earningsDate';
import { buildExposureTree, heldSymbols, optionUnderlyings } from '../../utils/exposureTree';
import './AnalystMarketBrief.css';
import './ExposureTree.css';
import './AnalystPositioning.css';

// Positioning (The Analyst): the second stop of the morning, after the Brief. One row per holding: what backs it,
// what is new, what has come off, and the action the rule gives (user-specified 2027-01-01). The server decides
// every row (src/services/analyst/backingLedger.cjs); this file lays them out. Like the Brief it starts no review
// and saves no chat. The Opportunities tab is a framework: implied volatility against its own year, nothing more.

// The last sheets read, for as long as the page is open: reopening shows them while new ones are read.
let kept = { view: null, board: null };
export const forgetPositioning = () => { kept = { view: null, board: null }; };

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const pct = (value, digits = 1) => (isNum(value) ? `${Math.abs(value).toFixed(digits)}%` : '—');
const trim = value => String(Number(value.toFixed(2)));
const shortDay = value => {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return iso ? new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }) : null;
};
const pacificTime = value => {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
};
const SHORT_PRODUCT = { 'Real-Time Alert': 'RTA', 'Real-Time Alerts': 'RTA', 'ETF Pro': 'ETFP', 'Portfolio Solutions': 'PS', 'Investing Ideas': 'Ideas', 'Signal Strength': 'Signal', 'Risk Range': 'Range' };
const productName = call => SHORT_PRODUCT[call.product] || call.product;
const Side = ({ side }) => <td className={side === 'short' ? 'is-short' : side === 'long' ? 'is-long' : undefined}>{side === 'short' ? 'Short' : side === 'long' ? 'Long' : '—'}</td>;

/** The rule's action in words. Sizes are shares of NLV, never share counts. */
export function actionText(action) {
  if (!action) return null;
  if (action.kind === 'remove') return 'Remove';
  if (action.kind === 'reduce') return isNum(action.toPct) ? `Reduce to MIN ${trim(action.toPct)}%` : 'Reduce';
  return isNum(action.toPct) ? `Room to MAX ${trim(action.toPct)}%` : 'Add';
}
const Action = ({ action }) => <td className={action ? (action.kind === 'add' ? 'is-add' : 'is-act') : undefined}>{actionText(action) || ''}</td>;

const markOf = holding => [holding?.marketPrice, holding?.currentPrice, holding?.price, holding?.lastPrice].find(value => isNum(value) && value > 0) ?? null;
const dayOf = holding => (holding?.dayChangePercent === null || holding?.dayChangePercent === undefined || holding.dayChangePercent === '' || !Number.isFinite(Number(holding.dayChangePercent)) ? null : Number(holding.dayChangePercent));
const money = value => (isNum(value) ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
const signed = (value, digits = 2, suffix = '%') => (isNum(value) ? `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}${suffix}` : '—');
const plain = (value, digits = 1, suffix = '') => (isNum(value) ? `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}${suffix}` : '—');
const tone = value => (isNum(value) && value > 0 ? 'is-long' : isNum(value) && value < 0 ? 'is-short' : undefined);
const rowKey = row => `${row.ticker}-${row.option || ''}-${row.side}`;
const SIGNAL = { BULLISH: ['Bull', 'is-long'], BEARISH: ['Bear', 'is-short'], NEUTRAL: ['Neut', 'is-muted'] };
function Signal({ signal, name }) {
  const [word, className] = SIGNAL[signal?.value] || ['—', 'is-muted'];
  return <td className={className} title={signal ? `${name} ${signal.value.toLowerCase()}${signal.source ? ` · ${signal.source}` : ''}${shortDay(signal.asOf) ? ` ${shortDay(signal.asOf)}` : ''}` : undefined}>{word}</td>;
}

/** The products on a row: what backs it, new ones boxed blue, ones that came off this week struck red. */
function Chips({ row }) {
  if (row.status === 'cash') return <span className="is-muted">Cash</span>;
  const chip = (call, className) => <span key={`${className}-${call.product}-${call.detail}-${call.date}`} className={`positioning__chip${className ? ` ${className}` : ''}`}
    title={[call.product, call.detail, shortDay(call.date)].filter(Boolean).join(', ')}>{productName(call)}</span>;
  const rangeStarted = row.added.filter(call => !row.backing.some(item => item.product === call.product));
  const off = row.cameOff.filter(call => call.recent);
  return <>
    {row.backing.length === 0 && <span className="is-off">None</span>}
    {row.backing.map(call => chip(call, call.isNew ? 'is-new' : ''))}
    {rangeStarted.map(call => chip(call, 'is-new'))}
    {row.against.map(call => chip(call, 'is-against'))}
    {off.map(call => chip(call, 'is-gone'))}
  </>;
}

/** The weight against MIN and MAX on one scale; the marker turns blue outside the band. */
function Band({ row }) {
  const weight = isNum(row.weightPct) ? Math.abs(row.weightPct) : null;
  if (!isNum(row.minPct) || !isNum(row.maxPct) || row.maxPct >= 100 || weight === null || row.option) return '—';
  const scale = Math.max(row.maxPct * 1.25, weight * 1.05);
  const outside = weight > row.maxPct || weight < row.minPct;
  const label = `${trim(weight)}% of NLV · MIN ${trim(row.minPct)}% · MAX ${trim(row.maxPct)}%`;
  return <span className="positioning__band" role="img" aria-label={label} title={label}>
    <span style={{ left: `${(row.minPct / scale) * 100}%`, width: `${((row.maxPct - row.minPct) / scale) * 100}%` }} />
    <b className={outside ? 'is-outside' : undefined} style={{ left: `${(weight / scale) * 100}%` }} />
  </span>;
}

const COLUMNS = [['Ticker', 58], ['Pos', 40], ['Price', 58], ['Day', 54], ['Risk Range', 92], ['Trade', 42], ['Trend', 42], ['Products', null], ['ATR', 42], ['IV rank', 48], ['Corr', 42], ['NLV', 44], ['Min – Max', 70], ['Action', 132]];
// With a holding opened beside it the sheet drops what the detail panel already lists.
const IN_DETAIL = new Set(['ATR', 'IV rank', 'Corr']);
function SheetTable({ label, rows, selected, onSelect }) {
  return <table className="positioning__sheet" aria-label={label}>
    <colgroup>{COLUMNS.map(([name, width]) => <col key={name} className={IN_DETAIL.has(name) ? 'positioning__extra' : undefined} style={width ? { width } : undefined} />)}</colgroup>
    <thead><tr>{COLUMNS.map(([name]) => <th key={name} scope="col" className={IN_DETAIL.has(name) ? 'positioning__extra' : undefined}>{name}</th>)}</tr></thead>
    <tbody>{rows.map((row) => {
      const key = rowKey(row);
      const at = selected === key;
      return <tr key={key} className={`${row.sheet ? `is-${row.sheet.tone}` : ''}${at ? ' is-selected' : ''}`} aria-selected={at} onClick={() => onSelect(at ? null : key)}>
        <td title={row.security || undefined}><button type="button" className="positioning__open" aria-expanded={at} aria-label={`${row.option || row.ticker} detail`}
          onClick={(event) => { event.stopPropagation(); onSelect(at ? null : key); }}>{row.option || row.ticker}</button></td>
        <Side side={row.side} />
        <td>{row.option ? '—' : money(row.price)}</td>
        <td className={tone(row.dayPct)}>{row.option ? '—' : signed(row.dayPct)}</td>
        <td>{row.riskRange && !row.option && isNum(row.price) ? <SecurityRangeMeter compact range={{ ...row.riskRange, price: row.price }} />
          : row.riskRange ? `${trim(row.riskRange.low)} – ${trim(row.riskRange.high)}` : '—'}</td>
        <Signal signal={row.reading.trade} name="Trade" /><Signal signal={row.reading.trend} name="Trend" />
        <td className="positioning__calls"><Chips row={row} /></td>
        <td className="positioning__extra">{plain(row.reading.atrPct, 1, '%')}</td>
        <td className={`positioning__extra${isNum(row.iv?.ivRank) ? (row.iv.ivRank >= 80 ? ' is-off' : row.iv.ivRank <= 20 ? ' is-new' : '') : ''}`}>{plain(row.iv?.ivRank, 0)}</td>
        <td className="positioning__extra">{row.option ? '—' : plain(row.risk?.bookCorrelation, 2)}</td>
        <td>{pct(row.weightPct)}</td>
        <td><Band row={row} /></td>
        <td className={row.sheet ? `positioning__action is-${row.sheet.tone}` : undefined} title={row.sheet?.why}>{row.sheet?.text || ''}</td>
      </tr>;
    })}</tbody>
  </table>;
}

function Queue({ rows, onSelect }) {
  if (!rows.length) return <p className="positioning__quiet">Nothing to act on.</p>;
  return <table className="positioning__queue" aria-label="Action queue">
    <thead><tr>{['Ticker', 'Action', 'Why', 'NLV', 'Min – Max'].map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={rowKey(row)} className={`is-${row.sheet.tone}`} onClick={() => onSelect(rowKey(row))}>
      <td>{row.option || row.ticker}</td><td className={`positioning__action is-${row.sheet.tone}`}>{row.sheet.text}</td><td className="positioning__why">{row.sheet.why}</td>
      <td>{pct(row.weightPct)}</td><td>{isNum(row.minPct) && isNum(row.maxPct) && row.maxPct < 100 ? `${trim(row.minPct)} – ${trim(row.maxPct)}%` : '—'}</td>
    </tr>)}</tbody>
  </table>;
}

/** The selected holding opened up beside the sheet: its range over time, its figures, every product reference, and what it moves with. */
function Detail({ row, checked, onClose }) {
  const symbols = useMemo(() => [row.ticker], [row.ticker]);
  const report = useEarningsDates(symbols)[row.ticker];
  const position = rangePosition(row.riskRange, row.price);
  const figures = [
    ['Price', row.option ? '—' : money(row.price)], ['Day', row.option ? '—' : signed(row.dayPct)],
    ['NLV', pct(row.weightPct)], ['Min – Max', isNum(row.minPct) && isNum(row.maxPct) && row.maxPct < 100 ? `${trim(row.minPct)} – ${trim(row.maxPct)}%` : '—'],
    ['Risk Range', row.riskRange ? `${trim(row.riskRange.low)} – ${trim(row.riskRange.high)}` : '—'], ['In range', position === null || row.option ? '—' : position > 100 ? 'Above' : position < 0 ? 'Below' : `${Math.round(position)}%`],
    ['Trade', SIGNAL[row.reading.trade?.value]?.[0] || '—'], ['Trend', SIGNAL[row.reading.trend?.value]?.[0] || '—'],
    ['ATR 14d', plain(row.reading.atrPct, 2, '%')], ['Stop, 2× ATR', plain(row.reading.stopPct, 2, '%')],
    ['Volatility', plain(row.risk?.volPct, 1, '%')], ['Beta', plain(row.risk?.beta, 2)],
    ['Corr to book', plain(row.risk?.bookCorrelation, 2)], ['Risk share', plain(row.risk?.riskSharePct, 1, '%')],
    ['IV 30d', plain(row.iv?.ivPct, 1, '%')], ['IV rank', plain(row.iv?.ivRank, 0)],
    ['IV − realized z', plain(row.iv?.premiumZ, 2)], ['Earn. Date', report?.date ? earningsWhen(report) : '—'],
  ];
  const references = [
    ...row.backing.map(call => [call, call.isNew ? 'New' : 'Backing', call.isNew ? 'is-new' : undefined]),
    ...row.added.filter(call => !row.backing.some(item => item.product === call.product)).map(call => [call, 'New', 'is-new']),
    ...row.against.map(call => [call, 'Against', 'is-off']),
    ...row.cameOff.map(call => [call, 'Came off', call.recent ? 'is-off' : 'is-muted']),
  ];
  const peers = row.option ? null : row.risk?.peers;
  return <aside className="positioning__detail" aria-label={`${row.option || row.ticker} detail`}>
    <header><h2>{row.option || row.ticker}</h2><span className={row.side === 'short' ? 'is-short' : 'is-long'}>{row.side === 'short' ? 'Short' : row.side === 'long' ? 'Long' : ''}</span>
      <button type="button" aria-label="Close detail" onClick={onClose}><X size={12} aria-hidden="true" /></button></header>
    {row.security && <p className="positioning__name">{row.security}</p>}
    {row.sheet && <p className={`positioning__verdict is-${row.sheet.tone}`}><b>{row.sheet.text}</b>{row.sheet.why}</p>}
    {!row.option && row.riskRange && <SecurityRangeChart symbol={row.ticker} />}
    <dl className="positioning__figures">{figures.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    <h3>Product references<small>checked {checked || '—'}</small></h3>
    {references.length ? <table aria-label="Product references"><tbody>{references.map(([call, state, className], index) => <tr key={`${state}-${call.product}-${call.date}-${index}`}>
      <td>{call.product}</td><td>{call.detail || ''}</td><td>{shortDay(call.date) || '—'}</td><td className={className}>{state}</td></tr>)}</tbody></table>
      : <p className="positioning__quiet">{row.status === 'cash' ? 'Cash.' : 'No product backs it.'}</p>}
    {peers && (peers.most.length > 0 || peers.least.length > 0) && <>
      <h3>Moves with<small>daily returns, other holdings</small></h3>
      <table aria-label="Moves with"><tbody>
        {peers.most.map(peer => <tr key={`most-${peer.symbol}`}><td>{peer.symbol}</td><td>Most</td><td>{plain(peer.correlation, 2)}</td></tr>)}
        {peers.least.map(peer => <tr key={`least-${peer.symbol}`}><td>{peer.symbol}</td><td>Least</td><td>{plain(peer.correlation, 2)}</td></tr>)}
      </tbody></table></>}
  </aside>;
}

function Roth({ roth }) {
  return <section aria-label={roth.account}>
    <h3>{roth.account} · {roth.product}<small>Statement of {shortDay(roth.asOf) || '—'}, a business day or two behind{roth.publishedDate ? ` · list of ${shortDay(roth.publishedDate)}` : ' · list unavailable'}</small></h3>
    <table aria-label={`${roth.account} positions`}>
      <thead><tr>{['Ticker', 'Position', 'Share of account', 'On the list since', 'Action'].map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{roth.rows.map(row => <tr key={`${row.ticker}-${row.status}`}>
        <td>{row.ticker}</td><Side side={row.side} /><td>{row.status === 'not-held' ? <span className="is-muted">Not held</span> : pct(row.weightPct)}</td>
        <td>{row.status === 'cash' ? 'Cash' : row.status === 'none' ? <span className="is-off">Not on the list</span> : shortDay(row.dateAdded) || row.dateAdded || '—'}</td>
        <Action action={row.action} />
      </tr>)}</tbody>
    </table>
  </section>;
}

/** The Tree window's strip, built the same way from the same holdings, so the two always agree. */
function Exposure({ portfolioData }) {
  const active = useSurfaceActivity();
  const holdings = portfolioData?.holdings;
  const symbols = useMemo(() => optionUnderlyings(holdings), [holdings]);
  const { ready, underlyings } = useOptionUnderlyings(symbols, active);
  const held = useMemo(() => heldSymbols(holdings), [holdings]);
  const risk = useSecurityRisk(held, active);
  const tree = useMemo(() => (ready && holdings ? buildExposureTree({ holdings, nav: portfolioData?.accountSummary?.netLiquidation, underlyings }) : null),
    [ready, holdings, portfolioData, underlyings]);
  if (!tree) return null;
  return <div className="positioning__exposure" aria-label="Exposure"><ExposureStrip tree={tree} risk={risk} /></div>;
}

const OPPORTUNITY_COLUMNS = [
  ['symbol', 'Ticker'], ['held', 'Held'], ['ivPct', '30-day IV'], ['ivRank', 'IV rank'], ['ivPercentile', 'IV percentile'],
  ['realizedPct', 'Realized 21d'], ['premiumPts', 'IV − realized'], ['premiumZ', 'Premium z'], ['earnings', 'Earn. Date'],
];
function Opportunities({ board, held }) {
  const [sort, setSort] = useState({ key: 'ivRank', down: true });
  const symbols = useMemo(() => board.rows.map(row => row.symbol), [board]);
  const earnings = useEarningsDates(symbols);
  const rows = useMemo(() => {
    const value = row => (sort.key === 'symbol' ? row.symbol : sort.key === 'held' ? Number(held.has(row.symbol))
      : sort.key === 'earnings' ? (earnings[row.symbol]?.date || null) : row[sort.key]);
    return [...board.rows].sort((left, right) => {
      const a = value(left);
      const b = value(right);
      // A security with no reading sorts last whichever way the column runs.
      if (a === null || a === undefined) return b === null || b === undefined ? left.symbol.localeCompare(right.symbol) : 1;
      if (b === null || b === undefined) return -1;
      const order = typeof a === 'string' ? a.localeCompare(b) : a - b;
      return (sort.down ? -order : order) || left.symbol.localeCompare(right.symbol);
    });
  }, [board, sort, held, earnings]);
  const num = (value, digits = 0, suffix = '') => (isNum(value) ? `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}${suffix}` : '—');
  return <>
    <div className="positioning__head"><p>{board.rows.length} securities with an implied-volatility history, close of {shortDay(board.asOf) || '—'}.
      {' '}Rank and percentile are against each security’s own past year; under {board.minSessions} sessions there is no rank.</p></div>
    <table aria-label="Option opportunities">
      <thead><tr>{OPPORTUNITY_COLUMNS.map(([key, label]) => <th key={key} scope="col" aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}>
        <button type="button" className="positioning__sort" aria-pressed={sort.key === key}
          onClick={() => setSort(current => ({ key, down: current.key === key ? !current.down : key !== 'symbol' && key !== 'earnings' }))}>{label}</button></th>)}</tr></thead>
      <tbody>{rows.map(row => {
        const report = earnings[row.symbol];
        return <tr key={row.symbol}>
          <td>{row.symbol}</td><td>{held.has(row.symbol) ? 'Held' : ''}</td><td>{num(row.ivPct, 1, '%')}</td>
          <td className={isNum(row.ivRank) ? (row.ivRank >= 80 ? 'is-off' : row.ivRank <= 20 ? 'is-new' : undefined) : 'is-muted'}>{num(row.ivRank)}</td>
          <td>{num(row.ivPercentile)}</td><td>{num(row.realizedPct, 1, '%')}</td><td>{num(row.premiumPts, 1)}</td><td>{num(row.premiumZ, 2)}</td>
          <td>{report?.date ? earningsWhen(report) : '—'}</td>
        </tr>;
      })}</tbody>
    </table>
  </>;
}

function useSheet(path, slot) {
  const [data, setData] = useState(kept[slot]);
  const [busy, setBusy] = useState(null);
  const [failed, setFailed] = useState(null);
  const load = useCallback(async (refresh = false) => {
    setBusy(new Date().toISOString());
    setFailed(null);
    try {
      kept[slot] = await api.request(`${path}${refresh ? '?refresh=1' : ''}`);
      setData(kept[slot]);
    } catch (error) {
      setFailed(error?.message || 'Unavailable');
    }
    setBusy(null);
  }, [path, slot]);
  return { data, busy, failed, load };
}

/** Trade, Trend, ATR and stop distance per ticker from the central security record, read again with each sheet. */
const RECORD_BATCH = 50;
function useReadings(symbols, stamp) {
  const key = symbols.join(',');
  const [state, setState] = useState({ key: null, rows: {} });
  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    let live = true;
    const wanted = key.split(',');
    const batches = Array.from({ length: Math.ceil(wanted.length / RECORD_BATCH) }, (_, index) => wanted.slice(index * RECORD_BATCH, (index + 1) * RECORD_BATCH));
    // A batch that fails leaves its tickers without a reading; the others keep theirs.
    Promise.all(batches.map(batch => Promise.resolve().then(() => MarketDataService.getSecurityRecords(batch, { fields: 'research,risk', signal: controller.signal })).catch(() => null)))
      .then((results) => { if (live) setState({ key, rows: Object.fromEntries(results.flatMap(payload => Object.entries(payload?.rows || {})).map(([symbol, record]) => [symbol, readingFromRecord(record)])) }); });
    return () => { live = false; controller.abort(); };
  }, [key, stamp]);
  return state.key === key ? state.rows : {};
}

const NO_READING = readingFromRecord(null);
const SUMMARY = 'summary';
const QUEUE = 'queue';
const ROTH = 'roth';

// Inside the Analyst the header leads back to it (onBack); opened from the dock as Portfolio it closes its own window (onClose).
export default function AnalystPositioning({ onBack, onClose, portfolioData }) {
  const [tab, setTab] = useState('positions');
  const [selected, setSelected] = useState(null);
  const [active, setActive] = useState(SUMMARY);
  const modules = useRef({});
  const positions = useSheet('/positioning', 'view');
  const options = useSheet('/positioning/opportunities', 'board');
  const loadPositions = positions.load;
  const loadOptions = options.load;
  useEffect(() => { loadPositions(); }, [loadPositions]);
  // The sheet's IV rank column reads the same board the Opportunities tab shows.
  useEffect(() => { if (!kept.board) loadOptions(); }, [loadOptions]);
  const view = positions.data;
  const board = options.data;

  const quotes = useMemo(() => Object.fromEntries((portfolioData?.holdings || [])
    .filter(holding => !['OPT', 'FOP'].includes(String(holding.secType || '').toUpperCase()))
    .map(holding => [String(holding.symbol || '').toUpperCase(), { price: markOf(holding), dayPct: dayOf(holding) }])), [portfolioData]);
  const tickers = useMemo(() => [...new Set((view?.rows || []).filter(row => row.status !== 'cash').map(row => row.ticker))].sort(), [view]);
  const readings = useReadings(tickers, view?.asOf);
  const book = useMemo(() => (view?.rows || []).filter(row => !row.option && row.status !== 'cash' && isNum(row.weightPct) && row.weightPct !== 0)
    .map(row => ({ symbol: row.ticker, weightPct: row.side === 'short' ? -Math.abs(row.weightPct) : Math.abs(row.weightPct) })), [view]);
  const risk = usePositionRisk(book);
  const riskRows = risk.data?.rows;
  const rows = useMemo(() => {
    const measured = Object.fromEntries((riskRows || []).map(item => [item.symbol, item]));
    const implied = Object.fromEntries((board?.rows || []).map(item => [item.symbol, item]));
    return (view?.rows || []).map((row) => {
      const reading = readings[row.ticker] || NO_READING;
      const quote = quotes[row.ticker] || {};
      const price = isNum(quote.price) ? quote.price : null;
      return { ...row, reading, price, dayPct: quote.dayPct ?? null, risk: measured[row.ticker] || null, iv: implied[row.ticker] || null,
        sheet: sheetAction(row, { price, trade: reading.trade, trend: reading.trend }) };
    });
  }, [view, readings, quotes, riskRows, board]);
  const groups = useMemo(() => groupRows(rows, (ticker) => {
    const row = rows.find(item => item.ticker === ticker);
    return row?.risk?.assetClass || (row?.reading.stock ? 'Equity' : null);
  }), [rows]);
  const queue = useMemo(() => groups.flatMap(group => group.rows).filter(row => row.sheet)
    .sort((left, right) => ['sell', 'reduce', 'trim', 'add'].indexOf(left.sheet.kind) - ['sell', 'reduce', 'trim', 'add'].indexOf(right.sheet.kind)), [groups]);
  const count = kind => queue.filter(row => row.sheet.kind === kind).length;
  const held = useMemo(() => new Set((view?.rows || []).map(row => row.ticker)), [view]);
  const chosen = selected ? rows.find(row => rowKey(row) === selected) || null : null;

  useEffect(() => {
    if (!chosen) return undefined;
    const close = (event) => { if (event.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [chosen]);
  const go = (id) => { setActive(id); modules.current[id]?.scrollIntoView?.({ block: 'start' }); };
  const link = (id, label, note) => <button key={id} type="button" className={`market-brief__link${active === id ? ' is-active' : ''}`} aria-current={active === id || undefined} onClick={() => go(id)}>
    <span>{label}</span><small>{note}</small></button>;
  const refresh = target => (target.busy ? <AnalystSpinner size={12} elapsed since={target.busy} label={target === positions ? 'Reading positions' : 'Reading implied volatility'} />
    : <button type="button" className="market-brief__refresh" aria-label="Refresh" onClick={() => target.load(true)}><RefreshCw size={10} aria-hidden="true" />Refresh</button>);
  const failure = target => target.failed && <span className="market-brief__stamp is-down" role="alert">{target.data ? 'Refresh failed' : target.failed}</span>;
  const tiles = [['Positions', rows.length], ['Sell', count('sell'), 'is-red'], ['Reduce', count('reduce'), 'is-red'], ['Trim', count('trim'), 'is-blue'], ['Add', count('add'), 'is-blue'],
    ['Unbacked', rows.filter(row => row.status === 'none').length], ['Book volatility', plain(risk.data?.portfolio?.volPct, 1, '%')], ['Book beta', plain(risk.data?.portfolio?.beta, 2)]];

  return <div className="market-brief positioning">
    <header className={onClose ? 'market-brief__bar' : 'analyst-chat-header'}>
      {!onClose && <button type="button" className="analyst-chat-back" aria-label="Back to The Analyst" onClick={onBack}><ArrowLeft size={14} /><span>The Analyst</span></button>}
      <span className={onClose ? 'market-brief__title' : 'analyst-chat-title'}>{onClose ? 'Portfolio' : 'Positioning'}</span>
      <div className="positioning__tabs" role="tablist" aria-label="Positioning">
        {[['positions', 'Positions'], ['opportunities', 'Opportunities']].map(([key, label]) => <button key={key} type="button" role="tab" className="positioning__tab"
          aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      {view?.asOf && <time dateTime={view.asOf}>{pacificTime(view.asOf)} PT</time>}
      {onClose && <button type="button" className="market-brief__close" aria-label="Close Portfolio" onClick={onClose}><X size={14} /></button>}
    </header>
    {tab === 'positions' ? <div className={`positioning__body${chosen ? ' has-detail' : ''}`} role="tabpanel" aria-label="Positions">
      {view && !chosen && <nav className="market-brief__rail" aria-label="Contents">
        <div className="market-brief__rail-head"><h3>Contents</h3></div>
        {link(SUMMARY, 'Summary', `${rows.length} positions`)}
        {link(QUEUE, 'Action queue', queue.length ? `${queue.length} to act on` : 'Nothing to act on')}
        {groups.map(group => link(group.label, group.label, `${group.rows.length} · ${pct(group.weightPct)} of NLV`))}
        {view.roth && link(ROTH, view.roth.account, view.roth.product)}
        <div className="market-brief__products"><h3>Checked</h3>
          <div><span>Holdings, products</span><span>{pacificTime(view.asOf) || '—'}</span></div>
          <div className={view.rangesRead ? undefined : 'is-waiting'}><span>Risk Ranges</span><span>{view.rangesRead ? 'Read' : 'Not read'}</span></div>
          <div className={risk.data ? undefined : 'is-waiting'}><span>Risk model</span><span>{shortDay(risk.data?.asOf) || '—'}</span></div>
          <div className={board ? undefined : 'is-waiting'}><span>Implied volatility</span><span>{shortDay(board?.asOf) || '—'}</span></div>
        </div>
      </nav>}
      <div className="market-brief__scroll">
        <section ref={(node) => { modules.current[SUMMARY] = node; }} className="market-brief__module" aria-label="Summary">
          <header><h2>Summary</h2>{failure(positions)}{refresh(positions)}</header>
          {view ? <>
            <dl className="positioning__tiles">{tiles.map(([name, value, className]) => <div key={name}><dt>{name}</dt><dd className={value ? className : undefined}>{value}</dd></div>)}</dl>
            <Exposure portfolioData={portfolioData} />
            {(view.notes.length > 0 || view.weightsAtClose || !view.rangesRead || view.uncovered.length > 0) && <ul className="positioning__notes">
              {view.weightsAtClose && <li>Market shut: sizes are at the {shortDay(view.weightsAtClose)} close.</li>}
              {!view.rangesRead && <li>Risk Ranges were not read: range starts and ends are not judged this time.</li>}
              {view.notes.map(note => <li key={note}>{note}</li>)}
              {view.uncovered.length > 0 && <li>Not covered by the products: {view.uncovered.join(', ')}.</li>}
            </ul>}
          </> : !positions.busy && <p className="positioning__empty">Positioning unavailable.</p>}
        </section>
        {view && <>
          <section ref={(node) => { modules.current[QUEUE] = node; }} className="market-brief__module" aria-label="Action queue">
            <header><h2>Action queue</h2><span className="market-brief__stamp">Blue trims or adds · red sells or reduces · sizes in % of NLV</span></header>
            <Queue rows={queue} onSelect={setSelected} />
          </section>
          {groups.map(group => <section key={group.label} ref={(node) => { modules.current[group.label] = node; }} className="market-brief__module" aria-label={group.label}>
            <header><h2>{group.label}</h2><span className="market-brief__stamp">{group.rows.length} · {pct(group.weightPct)} of NLV{group.label === OPTIONS_GROUP ? ' at premium' : ''}</span></header>
            <SheetTable label={group.label === CASH_GROUP ? 'Cash' : `${group.label} positions`} rows={group.rows} selected={selected} onSelect={setSelected} />
          </section>)}
          {view.roth && <div ref={(node) => { modules.current[ROTH] = node; }} className="market-brief__module"><Roth roth={view.roth} /></div>}
        </>}
      </div>
      {chosen && <Detail row={chosen} checked={view?.asOf ? `${pacificTime(view.asOf)} PT` : null} onClose={() => setSelected(null)} />}
    </div> : <div className="market-brief__scroll" role="tabpanel" aria-label="Opportunities">
      <div className="positioning__head"><p />{failure(options)}{refresh(options)}</div>
      {board ? <Opportunities board={board} held={held} /> : !options.busy && <p className="positioning__empty">Implied volatility history unavailable.</p>}
    </div>}
  </div>;
}
