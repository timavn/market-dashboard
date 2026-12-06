import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LoadingIndicator from '../common/LoadingIndicator';
import { useSurfaceActivity } from '../common/PersistentSurface';
import './PerformanceRecords.css';

// The dock's Performance and Research windows. Performance: Individual and Roth IRA from IBKR's daily account values,
// Kalshi from the stored fills scored to settlement. Research: the Kalshi contract snapshot study.
export const PERFORMANCE_ACCOUNTS = [['individual', 'Individual'], ['roth', 'Roth IRA'], ['kalshi', 'Kalshi']];
export const RESEARCH_SOURCES = [['kalshi', 'Kalshi']];
const REFRESH_MS = 5 * 60_000;

// Figures carry no + or − sign: green is a gain or deposit, red a loss or withdrawal (user-specified 2026-12-05).
const money = (value) => (value === null || value === undefined || !Number.isFinite(value) ? '—'
  : Math.abs(value).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2 }));
const pct = (value, digits = 2) => (value === null || value === undefined || !Number.isFinite(value) ? '—' : `${Math.abs(value).toFixed(digits)}%`);
const plainPct = (value) => (value === null || value === undefined || !Number.isFinite(value) ? '—' : `${Math.round(value)}%`);
const moves = (value) => (value === null || value === undefined || !Number.isFinite(value) ? '—' : `${Math.abs(value).toFixed(2)}σ`);
const tone = (value) => (!Number.isFinite(value) || Math.abs(value) < 1e-9 ? '' : value > 0 ? ' is-positive' : ' is-negative');
const shortDate = (value) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
  const time = Date.parse(day ? `${value}T12:00:00Z` : value || '');
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(day ? { timeZone: 'UTC' } : {}) }) : '—';
};
const shortTime = (value) => {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
};
const direction = (value) => ({ BULLISH: '↑', LONG: '↑', BEARISH: '↓', SHORT: '↓', NEUTRAL: '→' })[value] || '—';
const directionTone = (value) => ({ BULLISH: ' is-positive', LONG: ' is-positive', BEARISH: ' is-negative', SHORT: ' is-negative' })[value] || '';

function useRecord(path, active) {
  // Data is kept with the path it came from, so a switch never shows one view's data in another's layout.
  const [state, setState] = useState({ path: null, data: null, error: null, loading: true });
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    setState((current) => (current.path === path ? { ...current, loading: true, error: null } : { path, data: null, error: null, loading: true }));
    try {
      const response = await fetch(path, { headers: { Accept: 'application/json' } });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      if (id === request.current) setState({ path, data: body, error: null, loading: false });
    } catch (error) {
      if (id === request.current) setState((current) => ({ path, data: current.path === path ? current.data : null, error: error.message || 'Unavailable', loading: false }));
    }
  }, [path]);
  useEffect(() => {
    if (!active) return undefined;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, load]);
  return state.path === path ? state : { data: null, error: null, loading: true };
}

/** A single-series cumulative line with a hover crosshair. */
function CumulativeChart({ points: given, format, label }) {
  const [hover, setHover] = useState(null);
  const points = given.filter((point) => Number.isFinite(point.y));
  const width = 640;
  const height = 120;
  const pad = { top: 8, right: 8, bottom: 16, left: 8 };
  const values = points.map((point) => point.y);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = (index) => pad.left + (points.length > 1 ? (index / (points.length - 1)) * (width - pad.left - pad.right) : 0);
  const y = (value) => pad.top + (1 - (value - min) / span) * (height - pad.top - pad.bottom);
  if (points.length < 2) return null;
  const path = points.map((point, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(point.y).toFixed(1)}`).join('');
  const last = points.at(-1);
  const shown = hover === null ? null : points[hover];
  const move = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left) / box.width;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1)))));
  };
  return (
    <figure className="performance-records__chart" aria-label={label}>
      <figcaption>
        <span>{label}</span>
        <span className={`performance-records__chart-value${tone(shown ? shown.y : last.y)}`}>
          {shown ? `${shortDate(shown.date)} · ${format(shown.y)}` : format(last.y)}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" onMouseMove={move} onMouseLeave={() => setHover(null)} role="img"
        aria-label={`${label}: ${format(last.y)} on ${shortDate(last.date)}`}>
        <line className="performance-records__chart-zero" x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} />
        <path className={`performance-records__chart-line${tone(last.y)}`} d={path} vectorEffect="non-scaling-stroke" />
        {shown && <line className="performance-records__chart-cursor" x1={x(hover)} x2={x(hover)} y1={pad.top} y2={height - pad.bottom} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="performance-records__chart-axis"><span>{shortDate(points[0].date)}</span><span>{shortDate(last.date)}</span></div>
    </figure>
  );
}

// Periods that start on the first stored day (YTD and 1Y while history is short) read as one "Since <date>" tile.
const mergedPeriods = (periods) => periods.reduce((list, period) => {
  const twin = list.find((other) => other.partial && period.partial && other.from === period.from);
  if (twin) twin.label = `${twin.label} · ${period.label}`;
  else list.push({ ...period });
  return list;
}, []);

// The deepest fall in the cumulative return, from its peak day to its low day.
const deepestDrawdown = (curve) => {
  let peak = null;
  let worst = null;
  for (const point of curve) {
    const level = 1 + point.cumulativePct / 100;
    if (!peak || level > peak.level) peak = { date: point.date, level };
    const fall = level / peak.level - 1;
    if (!worst || fall < worst.fall) worst = { fall, peak: peak.date, trough: point.date };
  }
  return worst && worst.fall < 0 ? worst : null;
};

function AccountPerformance({ data }) {
  const periods = useMemo(() => mergedPeriods(data.periods || []), [data.periods]);
  const drawdown = useMemo(() => deepestDrawdown(data.curve || []), [data.curve]);
  const since = data.curve?.[0]?.date;
  if (!data.available) {
    return data.reason === 'nav-history-building'
      ? <p className="performance-records__note">Daily account values are still being rebuilt from IBKR statements.</p>
      : <p className="performance-records__note">{data.reason || 'No statement for this account.'}</p>;
  }
  return <>
    <div className="performance-records__tiles performance-records__tiles--account">
      <div className="performance-records__tile performance-records__tile--value"><span>Value</span><strong>{money(data.value)}</strong><small>{shortDate(data.curve?.at(-1)?.date || data.asOf)}</small></div>
      {periods.map((period) => <div key={period.label} className="performance-records__tile">
        <span title={period.partial ? `${period.label}: only stored values since ${shortDate(since)}` : undefined}>{period.partial ? `Since ${shortDate(since)}` : period.label}</span><strong className={tone(period.returnPct)}>{pct(period.returnPct)}</strong>
        <small className={tone(period.pnl)}>{money(period.pnl)}</small>
      </div>)}
      <div className="performance-records__tile"><span>Max drawdown</span><strong className={tone(data.maxDrawdownPct)}>{pct(data.maxDrawdownPct)}</strong>
        <small>{drawdown ? `${shortDate(drawdown.peak)} to ${shortDate(drawdown.trough)}` : ''}</small></div>
      <div className="performance-records__tile"><span>{data.depositsNet < 0 ? 'Net withdrawals' : 'Net deposits'}</span>
        <strong className={tone(data.depositsNet)}>{money(data.depositsNet)}</strong><small>since {shortDate(since)}</small></div>
    </div>
    <CumulativeChart label="Cumulative return" format={(value) => pct(value)} points={data.curve.map((point) => ({ date: point.date, y: point.cumulativePct }))} />
    <table className="performance-records__table performance-records__ledger">
      <thead><tr><th>Day</th><th>Value</th><th>Deposits / withdrawals</th><th>P&amp;L</th><th>Return</th></tr></thead>
      <tbody>{data.days.map((day) => <tr key={day.date}>
        <td>{shortDate(day.date)}</td><td>{money(day.value)}</td><td className={tone(day.flow)}>{day.flow ? money(day.flow) : ''}</td>
        <td className={tone(day.pnl)}>{money(day.pnl)}</td><td className={tone(day.returnPct)}>{pct(day.returnPct)}</td>
      </tr>)}</tbody>
    </table>
  </>;
}

function KalshiPerformance({ data }) {
  if (!data.available) return <p className="performance-records__note">No settled Kalshi fills yet.</p>;
  const { totals } = data;
  return <>
    <div className="performance-records__tiles">
      {data.periods.map((period) => <div key={period.label} className="performance-records__tile">
        <span>{period.label}</span><strong className={tone(period.pnl)}>{money(period.pnl)}</strong><small>{period.label === 'All' ? `since ${shortDate(period.from)}` : shortDate(period.from)}</small>
      </div>)}
      <div className="performance-records__tile"><span>Lines won</span><strong>{totals.won} of {totals.won + totals.lost}</strong><small>{plainPct(totals.winRatePct)}</small></div>
      <div className="performance-records__tile"><span>Avg win</span><strong className={tone(totals.avgWin)}>{money(totals.avgWin)}</strong><small>per line</small></div>
      <div className="performance-records__tile"><span>Avg loss</span><strong className={tone(totals.avgLoss)}>{money(totals.avgLoss)}</strong><small>per line</small></div>
      <div className="performance-records__tile"><span>Fees</span><strong>{money(totals.fees)}</strong><small>{totals.fills} fills</small></div>
      <div className="performance-records__tile"><span>Open</span><strong>{totals.openLines} lines</strong><small>{totals.openFills} fills</small></div>
    </div>
    <CumulativeChart label="Cumulative P&L" format={(value) => money(value)} points={data.curve.map((point) => ({ date: point.date, y: point.cumulative }))} />
    <div className="performance-records__split">
      <table className="performance-records__table">
        <thead><tr><th>Day</th><th>Lines</th><th>Won</th><th>Lost</th><th>P&amp;L</th></tr></thead>
        <tbody>{data.days.map((day) => <tr key={day.date}>
          <td>{shortDate(day.date)}</td><td>{day.lines}</td><td>{day.won}</td><td>{day.lost}</td><td className={tone(day.pnl)}>{money(day.pnl)}</td>
        </tr>)}</tbody>
      </table>
      <table className="performance-records__table">
        <thead><tr><th>Market</th><th>Lines</th><th>Won</th><th>Fees</th><th>P&amp;L</th></tr></thead>
        <tbody>{data.byMarket.map((market) => <tr key={market.key}>
          <td>{market.label}</td><td>{market.lines}</td><td>{market.won}</td><td>{money(market.fees)}</td><td className={tone(market.pnl)}>{money(market.pnl)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </>;
}

function KalshiResearch({ data }) {
  const { sample, baseline, tickets } = data;
  const csv = useMemo(() => {
    const to = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const from = new Date(Date.parse(`${to}T12:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
    return `/api/prediction-markets/snapshots?from=${from}&to=${to}&format=csv`;
  }, []);
  return <>
    <div className="performance-records__tiles">
      <div className="performance-records__tile"><span>Events</span><strong>{sample.events}</strong><small>since {shortDate(sample.first)}</small></div>
      <div className="performance-records__tile"><span>Settled</span><strong>{sample.settled}</strong><small>{sample.open} open</small></div>
      <div className="performance-records__tile"><span>Snapshots</span><strong>{sample.snapshots}</strong><small>{sample.kinds.open || 0} open · {sample.kinds.close || 0} close · {sample.kinds.fill || 0} fill</small></div>
      <div className="performance-records__tile"><span>Settled above centre</span><strong>{baseline.above} of {baseline.above + baseline.below}</strong><small>{plainPct(baseline.abovePct)}</small></div>
      <div className="performance-records__tile"><span>Sized tickets</span><strong className={tone(tickets.pnlPct)}>{tickets.sized ? pct(tickets.pnlPct) : '—'}</strong><small>{tickets.sized ? `${tickets.won} won · ${tickets.lost} lost` : 'none settled'}</small></div>
    </div>
    <table className="performance-records__table performance-records__indicators">
      <caption>Each event's first reading, against where it settled relative to Kalshi's centre at that time</caption>
      <thead><tr><th>Indicator</th><th>Calls</th><th>↑ / ↓</th><th>Hits</th><th>Hit rate</th><th>Avg landing</th></tr></thead>
      <tbody>{data.indicators.map((row) => <tr key={row.key}>
        <td>{row.label}</td><td>{row.calls}</td><td>{row.up} / {row.down}</td><td>{row.hits}</td><td>{plainPct(row.hitRatePct)}</td>
        <td className={tone(row.avgMoves)}>{moves(row.avgMoves)}</td>
      </tr>)}</tbody>
    </table>
    <table className="performance-records__table performance-records__readings">
      <caption>Latest readings <a href={csv} download>CSV, last 30 days</a></caption>
      <thead><tr><th>Event</th><th>Read</th><th>Ti</th><th>Ta</th><th>Te</th><th>Setup</th><th>Decision</th><th>Centre</th><th>Settled</th><th>Landing</th></tr></thead>
      <tbody>{data.recent.map((row) => <tr key={`${row.event}-${row.takenAt}`}>
        <td title={row.event}>{row.label || row.event} <small>{row.duration}</small></td>
        <td>{shortTime(row.takenAt)}</td>
        <td className={directionTone(row.tick)}>{direction(row.tick)}</td>
        <td className={directionTone(row.trade)}>{direction(row.trade)}</td>
        <td className={directionTone(row.trend)}>{direction(row.trend)}</td>
        <td className={directionTone(row.setup)}>{row.setup ? row.setup[0] + row.setup.slice(1).toLowerCase() : '—'}</td>
        <td>{row.sized ? 'Sized' : row.reason || '—'}</td>
        <td>{row.centre === null ? '—' : row.centre.toLocaleString('en-US', { maximumSignificantDigits: 5 })}</td>
        <td>{row.status === 'settled' ? (row.settleValue === null ? 'Yes' : row.settleValue.toLocaleString('en-US', { maximumSignificantDigits: 5 })) : ''}</td>
        <td className={tone(row.realizedMoves)}>{moves(row.realizedMoves)}</td>
      </tr>)}</tbody>
    </table>
  </>;
}

export default function PerformanceRecords({ view, onChangeView }) {
  const active = useSurfaceActivity();
  const research = view?.section === 'research';
  const account = view?.account || 'individual';
  const path = research ? '/api/prediction-markets/research' : `/api/account-performance/${account}`;
  const { data, error, loading } = useRecord(path, active !== false);
  const options = research ? RESEARCH_SOURCES : PERFORMANCE_ACCOUNTS;
  // An account's latest day is its newest stored value, which can be a day past the last activity statement.
  const asOf = (!research && account !== 'kalshi' && data?.curve?.at(-1)?.date) || data?.statementDate || data?.lastSettled || data?.asOf;
  return (
    <div className="performance-records">
      <header className="performance-records__header">
        <h2>{research ? 'Research' : 'Performance'}</h2>
        {options.length > 1 && <div className="performance-records__tabs" role="tablist" aria-label={research ? 'Research source' : 'Account'}>
          {options.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={key === account}
            className={key === account ? 'is-active' : ''} onClick={() => onChangeView?.({ section: view.section, account: key })}>{label}</button>)}
        </div>}
        {options.length === 1 && <span className="performance-records__source">{options[0][1]}</span>}
        <span className="performance-records__as-of">{data && asOf ? `As of ${research ? shortTime(asOf) : shortDate(asOf)}` : ''}</span>
      </header>
      <div className="performance-records__body">
        {!data && loading && <LoadingIndicator label="Loading" centered />}
        {!data && !loading && error && <p className="performance-records__note">Unavailable · {error}</p>}
        {data && (research ? <KalshiResearch data={data} /> : account === 'kalshi' ? <KalshiPerformance data={data} /> : <AccountPerformance data={data} />)}
      </div>
    </div>
  );
}
