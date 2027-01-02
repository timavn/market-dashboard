import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import LoadingIndicator from '../common/LoadingIndicator';
import { useSurfaceActivity } from '../common/PersistentSurface';
import { MIN_RATIO_DAYS, chartPoints, windowPerformance } from './performanceMetrics';
import PerformanceJournal from './PerformanceJournal';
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

// Periods that start on the first stored day (YTD and 1Y while history is short) read as one "All" tile.
const mergedPeriods = (periods) => periods.reduce((list, period) => {
  const twin = list.find((other) => other.partial && period.partial && other.from === period.from);
  if (twin) twin.label = `${twin.label} · ${period.label}`;
  else list.push({ ...period });
  return list;
}, []);

const niceStep = (span, count = 4) => {
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((step) => step * power).find((step) => step >= raw) || raw;
};

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    // The content box: the plot's own padding is not drawing room.
    const measure = () => {
      const style = window.getComputedStyle(node);
      setWidth(Math.round(node.getBoundingClientRect().width - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0)));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

// Dated x-axis ticks at the finest natural interval that gives at most ten: each day, each week (Monday), the 1st
// and 15th, each month, each quarter, then each year. A tick sits on the first trading day of its interval and is
// labelled with that day's date (user-specified 2026-12-06: "dates on the x axis … for like 10 points").
const TICK_INTERVALS = [
  (date) => date,
  (date) => { const day = new Date(`${date}T12:00:00Z`); day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7)); return day.toISOString().slice(0, 10); },
  (date) => `${date.slice(0, 7)}-${Number(date.slice(8)) >= 15 ? 'b' : 'a'}`,
  (date) => date.slice(0, 7),
  (date) => `${date.slice(0, 4)}-q${Math.floor((Number(date.slice(5, 7)) - 1) / 3)}`,
  (date) => date.slice(0, 4),
];
const yearLabel = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
/** 10:00 → "10am", 13:30 → "1:30pm". */
const clock = (time) => {
  const hour = Number(time.slice(0, 2));
  const minute = time.slice(3, 5);
  return `${hour % 12 || 12}${minute === '00' ? '' : `:${minute}`}${hour < 12 ? 'am' : 'pm'}`;
};
function dateTicks(points, plotWidth) {
  const last = points.length - 1;
  if (last < 1) return [];
  // One session opened up into five-minute readings: the prior close, each hour, then the close.
  if (points[last].time && points.slice(1).every((point) => point.date === points[last].date) && last > 2) {
    const hours = points.map((point, index) => ({ point, index }))
      .filter(({ point, index }) => index > 1 && index < last && point.time.slice(0, 2) !== points[index - 1].time.slice(0, 2))
      .filter(({ index }) => index >= last * (70 / Math.max(plotWidth, 1)) && last - index >= last * (40 / Math.max(plotWidth, 1)))
      .map(({ point, index }) => ({ index, label: clock(`${point.time.slice(0, 2)}:00`) }));
    return [{ index: 0, label: `${shortDate(points[0].date)} close`, anchor: 'start' }, ...hours, { index: last, label: 'Close', anchor: 'end' }];
  }
  // Several sessions opened up: each label starts where its session (or week, …) begins.
  if (points[last].time) {
    const most = Math.max(2, Math.floor(plotWidth / 55));
    const starts = TICK_INTERVALS.slice(0, 4).map((bucket) => points.map((point, index) => ({ index, point }))
      .filter(({ point, index }) => index > 0 && bucket(point.date) !== bucket(points[index - 1].date))
      .map(({ index, point }) => ({ index, label: shortDate(point.date) })));
    const ticks = starts.find((list) => list.length <= most) || starts.at(-1);
    return ticks.map((tick) => ({ ...tick, anchor: 'start' }));
  }
  // The first and last days are always labelled; interior ticks keep ~60px apart and clear of them.
  const gap = last * (60 / Math.max(plotWidth, 1));
  const most = Math.max(2, Math.floor(plotWidth / 60));
  const candidates = TICK_INTERVALS.map((bucket, level) => points.map((point, index) => ({ index, point }))
    .filter(({ point, index }) => index > 0 && index < last && bucket(point.date) !== bucket(points[index - 1].date))
    .filter(({ index }) => index >= gap && last - index >= gap)
    .map(({ index, point }) => ({ index, label: level >= 4 ? yearLabel(point.date) : shortDate(point.date) })));
  const fitting = candidates.filter((ticks) => ticks.length + 2 <= most);
  const interior = (fitting.length ? fitting : candidates.slice(-1))
    .reduce((best, ticks) => (Math.abs(ticks.length + 2 - 10) < Math.abs(best.length + 2 - 10) ? ticks : best));
  return [{ index: 0, label: shortDate(points[0].date), anchor: 'start' }, ...interior, { index: last, label: shortDate(points[last].date), anchor: 'end' }];
}

/** The window's cumulative return against the chosen benchmark, its drawdown beneath, one crosshair across both. */
function AccountChart({ window: win, points: given, benchmark, benchmarks = [], benchmarkKey, onBenchmark }) {
  const name = benchmark?.label || 'Benchmark';
  const [ref, measured] = useWidth();
  const [hover, setHover] = useState(null);
  const clip = useId().replace(/:/g, '');
  const points = given?.length ? given : win.series;
  const width = Math.max(measured, 320);
  const pad = { left: 44, right: 66, top: 10 };
  const mainHeight = 210;
  const ddTop = mainHeight + 40;
  const ddHeight = 64;
  const height = ddTop + ddHeight + 20;
  const plotWidth = width - pad.left - pad.right;
  const hasSpy = points.some((point) => point.spyPct !== null);
  const values = points.flatMap((point) => [point.cumPct, point.spyPct]).filter(Number.isFinite);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const step = niceStep(high - low || 1, 5);
  const headroom = (high - low || 1) * 0.06;
  const min = low < 0 ? low - headroom : 0;
  const max = high + headroom;
  const deepest = Math.min(...points.map((point) => point.drawdownPct), -1);
  const ddStep = niceStep(Math.abs(deepest), 2);
  const ddMin = deepest * 1.08;
  const x = (index) => pad.left + (points.length > 1 ? (index / (points.length - 1)) * plotWidth : 0);
  const y = (value) => pad.top + (1 - (value - min) / (max - min || 1)) * (mainHeight - pad.top);
  const yd = (value) => ddTop + (value / (ddMin || -1)) * ddHeight;
  const line = (field) => points.map((point, index) => (Number.isFinite(point[field]) ? `${index && Number.isFinite(points[index - 1][field]) ? 'L' : 'M'}${x(index).toFixed(1)},${y(point[field]).toFixed(1)}` : '')).join('');
  const area = `${line('cumPct')}L${x(points.length - 1).toFixed(1)},${y(0).toFixed(1)}L${x(0).toFixed(1)},${y(0).toFixed(1)}Z`;
  const underwater = `M${x(0)},${yd(0)}${points.map((point, index) => `L${x(index).toFixed(1)},${yd(point.drawdownPct).toFixed(1)}`).join('')}L${x(points.length - 1)},${yd(0)}Z`;
  const ticks = [];
  for (let value = Math.ceil(min / step) * step; value <= max + 1e-9; value += step) ticks.push(Number(value.toFixed(6)));
  const ddTicks = [];
  for (let value = 0; value >= ddMin - 1e-9; value -= ddStep) ddTicks.push(Number(value.toFixed(6)));
  const xTicks = dateTicks(points, plotWidth);
  const last = points.at(-1);
  const ends = [{ key: 'portfolio', label: 'Portfolio', value: last.cumPct, at: y(last.cumPct) }];
  if (hasSpy && Number.isFinite(last.spyPct)) ends.push({ key: 'spy', label: name, value: last.spyPct, at: y(last.spyPct) });
  if (ends.length === 2 && Math.abs(ends[0].at - ends[1].at) < 22) {
    const [upper, lower] = ends[0].at <= ends[1].at ? ends : [ends[1], ends[0]];
    const middle = (upper.at + lower.at) / 2;
    upper.at = middle - 11;
    lower.at = middle + 11;
  }
  if (last.drawdownPct < 0) ends.push({ key: 'drawdown', value: last.drawdownPct, at: yd(last.drawdownPct) });
  const move = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left - pad.left) / plotWidth;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1)))));
  };
  const shown = hover === null ? null : points[hover];
  return (
    <figure className="performance-records__chart performance-records__chart--account">
      <figcaption>
        <span className="performance-records__legend"><i className="is-portfolio" />Portfolio<i className="is-spy" />
          {benchmarks.length ? <select aria-label="Benchmark" value={benchmarkKey} onChange={(event) => onBenchmark?.(event.target.value)}>
            {benchmarks.map((item) => <option key={item.key} value={item.key}>{item.label} ({item.symbol.replace('-USD', '')})</option>)}
          </select> : name}
          {!hasSpy && benchmarks.length > 0 && <small>loading</small>}</span>
        <span>{shortDate(win.from)} to {shortDate(win.to)} · {win.days} trading {win.days === 1 ? 'day' : 'days'}</span>
      </figcaption>
      <div className="performance-records__chart-plot" ref={ref}>
      {measured > 0 && <svg width={width} height={height} onMouseMove={move} onMouseLeave={() => setHover(null)} role="img"
        aria-label={`Cumulative return ${pct(last.cumPct)} from ${shortDate(win.from)} to ${shortDate(win.to)}`}>
        <defs>
          <linearGradient id={`${clip}-gain`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#059669" stopOpacity="0.18" /><stop offset="1" stopColor="#059669" stopOpacity="0.02" /></linearGradient>
          <clipPath id={`${clip}-above`}><rect x={0} y={0} width={width} height={y(0)} /></clipPath>
          <clipPath id={`${clip}-below`}><rect x={0} y={y(0)} width={width} height={mainHeight - y(0)} /></clipPath>
        </defs>
        {ticks.map((value) => <g key={`t${value}`}>
          <line className={value === 0 ? 'performance-records__chart-zero' : 'performance-records__chart-grid'} x1={pad.left} x2={width - pad.right} y1={y(value)} y2={y(value)} />
          <text className={`performance-records__chart-tick${tone(value)}`} x={pad.left - 6} y={y(value) + 3} textAnchor="end">{pct(value, step < 1 ? 1 : 0)}</text>
        </g>)}
        <path d={area} fill={`url(#${clip}-gain)`} clipPath={`url(#${clip}-above)`} />
        <path className="performance-records__chart-loss" d={area} clipPath={`url(#${clip}-below)`} />
        <path className="performance-records__chart-spy" d={hasSpy ? line('spyPct') : ''} />
        <path className="performance-records__chart-line" d={line('cumPct')} />
        <line className="performance-records__chart-divider" x1={0} x2={width} y1={mainHeight + 16} y2={mainHeight + 16} />
        <text className="performance-records__chart-panel" x={pad.left} y={ddTop - 8}>Drawdown</text>
        {ddTicks.map((value) => <g key={`d${value}`}>
          <line className={value === 0 ? 'performance-records__chart-zero' : 'performance-records__chart-grid'} x1={pad.left} x2={width - pad.right} y1={yd(value)} y2={yd(value)} />
          <text className={`performance-records__chart-tick${tone(value)}`} x={pad.left - 6} y={yd(value) + 3} textAnchor="end">{pct(value, ddStep < 1 ? 1 : 0)}</text>
        </g>)}
        <path className="performance-records__chart-underwater" d={underwater} />
        {ends.map((end) => {
          const label = pct(end.value);
          const boxWidth = label.length * 6.4 + 10;
          return <g key={end.key} className={`performance-records__chart-end is-${end.key}${tone(end.value)}`}>
            <rect x={width - pad.right + 6} y={end.at - 9} width={boxWidth} height={18} rx={3} />
            <text x={width - pad.right + 6 + boxWidth / 2} y={end.at + 4} textAnchor="middle">{label}</text>
          </g>;
        })}
        {xTicks.map(({ index, label, anchor }) => <text key={`x${index}`} className="performance-records__chart-tick" x={x(index)} y={height - 4}
          textAnchor={anchor || 'middle'}>{label}</text>)}
        {shown && <g className="performance-records__chart-hover">
          <line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={ddTop + ddHeight} />
          <circle cx={x(hover)} cy={y(shown.cumPct)} r={4} className="is-portfolio" />
          {Number.isFinite(shown.spyPct) && <circle cx={x(hover)} cy={y(shown.spyPct)} r={4} className="is-spy" />}
          <circle cx={x(hover)} cy={yd(shown.drawdownPct)} r={3.5} className="is-drawdown" />
        </g>}
      </svg>}
      {shown && <div className="performance-records__tooltip"
        style={x(hover) > width / 2 ? { left: x(hover), transform: 'translateX(-100%)' } : { left: x(hover) + 24 }}>
        <strong>{shortDate(shown.date)}{shown.time && shown.time !== '16:00' ? `, ${clock(shown.time)}` : shown.time ? ', close' : ''}</strong>
        {Number.isFinite(shown.value) && <><span>Value</span><b>{money(shown.value)}</b></>}
        <span>Portfolio</span><b className={tone(shown.cumPct)}>{pct(shown.cumPct)}</b>
        {Number.isFinite(shown.spyPct) && <><span>{name}</span><b className={tone(shown.spyPct)}>{pct(shown.spyPct)}</b></>}
        <span>Drawdown</span><b className={tone(shown.drawdownPct)}>{pct(shown.drawdownPct)}</b>
      </div>}
      </div>
    </figure>
  );
}

const ratio = (value) => (value === null || value === undefined || !Number.isFinite(value) ? '—' : Math.abs(value).toFixed(2));
const NEEDS = `Needs ${MIN_RATIO_DAYS} trading days`;

/** The window's statistics, in the four blocks a fund tear sheet uses. */
function WindowStats({ window: win, benchmark, riskFree }) {
  const { stats } = win;
  const spy = benchmark?.label || 'benchmark';
  const dd = stats.maxDrawdown;
  const blocks = [
    ['Return', [
      ['Total', pct(stats.returnPct), tone(stats.returnPct), money(stats.pnl)],
      ['Annualised', pct(stats.annualizedPct), tone(stats.annualizedPct), stats.annualizedPct === null ? NEEDS : null],
      [spy, pct(stats.spyReturnPct), tone(stats.spyReturnPct)],
      [`Excess over ${spy}`, stats.spyReturnPct === null ? '—' : pct(stats.returnPct - stats.spyReturnPct), tone(stats.returnPct - stats.spyReturnPct)],
      ['Best day', pct(stats.best?.pct), tone(stats.best?.pct), stats.best && shortDate(stats.best.date)],
      ['Worst day', pct(stats.worst?.pct), tone(stats.worst?.pct), stats.worst && shortDate(stats.worst.date)],
    ]],
    ['Risk', [
      ['Volatility', pct(stats.volatilityPct), '', 'annualised'],
      ['Max drawdown', pct(dd.pct), tone(dd.pct), dd.peak && dd.pct < 0 ? `${shortDate(dd.peak)} to ${shortDate(dd.trough)}` : null],
      ['Recovered', dd.pct < 0 ? (dd.recovered ? shortDate(dd.recovered) : 'Not yet') : '—', ''],
      ['Current drawdown', pct(stats.currentDrawdownPct), tone(stats.currentDrawdownPct)],
      ['Tracking error', pct(stats.trackingErrorPct), '', `vs ${spy}`],
    ]],
    ['Risk-adjusted', [
      ['Sharpe', ratio(stats.sharpe), tone(stats.sharpe), riskFree ? 'over T-bills' : 'over cash'],
      ['Sortino', ratio(stats.sortino), tone(stats.sortino), 'downside only'],
      ['Calmar', ratio(stats.calmar), tone(stats.calmar), 'return / max DD'],
      ['Information ratio', ratio(stats.informationRatio), tone(stats.informationRatio), `vs ${spy}`],
    ]],
    [`Against ${spy}`, [
      ['Beta', ratio(stats.beta), stats.beta < 0 ? ' is-negative' : ''],
      ['Alpha', pct(stats.alphaPct), tone(stats.alphaPct), 'annualised'],
      ['Correlation', ratio(stats.correlation), stats.correlation < 0 ? ' is-negative' : ''],
      ['Up days', pct(stats.positiveDaysPct, 0), '', `${win.days} days`],
      ['Gain / loss', ratio(stats.gainLossRatio), '', 'avg up / down day'],
    ]],
  ];
  return (
    <div className="performance-records__stats" aria-label="Window statistics">
      {blocks.map(([title, rows]) => <section key={title}>
        <h3>{title}</h3>
        <dl>{rows.map(([label, value, toneClass, note]) => <div key={label}>
          <dt>{label}{note && <small>{note}</small>}</dt><dd className={toneClass || ''}>{value}</dd>
        </div>)}</dl>
      </section>)}
    </div>
  );
}

// The chosen benchmark is remembered across visits; S&P 500 until one is picked (user-specified 2026-12-06).
const BENCHMARK_STORAGE = 'performance-records.benchmark';
function useBenchmarkChoice() {
  const [key, setKey] = useState(() => { try { return window.localStorage.getItem(BENCHMARK_STORAGE) || 'sp500'; } catch { return 'sp500'; } });
  const choose = useCallback((next) => { setKey(next); try { window.localStorage.setItem(BENCHMARK_STORAGE, next); } catch { /* private mode */ } }, []);
  return [key, choose];
}

// The account reply carries the default benchmark; any other is fetched once for each stored day and kept, so a new
// statement day brings its close. A failed read is never kept: the next day or the next opening asks again.
const benchmarkCache = new Map();
function useBenchmark(data, key) {
  const from = data?.curve?.[0]?.date;
  const given = data?.benchmark?.key === key ? data.benchmark : null;
  const cacheKey = `${key}|${from}|${data?.curve?.at(-1)?.date || ''}`;
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (given || !from || benchmarkCache.has(cacheKey)) return undefined;
    let live = true;
    fetch(`/api/performance-benchmark/${encodeURIComponent(key)}?from=${from}`, { headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null)).catch(() => null)
      .then((series) => { if (series) benchmarkCache.set(cacheKey, series); if (live) setLoaded((count) => count + 1); });
    return () => { live = false; };
  }, [given, from, key, cacheKey]);
  return given || benchmarkCache.get(cacheKey) || null;
}

/** The benchmark's five-minute closes, fetched only when the window has intraday readings to set them against. */
function useBenchmarkIntraday(key, from, wanted, through = '') {
  const cacheKey = `intraday|${key}|${from}|${through}`;
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (!wanted || !from || benchmarkCache.has(cacheKey)) return undefined;
    let live = true;
    fetch(`/api/performance-benchmark/${encodeURIComponent(key)}/intraday?from=${from}`, { headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null)).catch(() => null)
      .then((series) => { if (series) benchmarkCache.set(cacheKey, series); if (live) setLoaded((count) => count + 1); });
    return () => { live = false; };
  }, [wanted, from, key, cacheKey]);
  return wanted ? benchmarkCache.get(cacheKey) || null : null;
}

function AccountPerformance({ data }) {
  const periods = useMemo(() => mergedPeriods(data.periods || []), [data.periods]);
  const days = useMemo(() => (data.days || []).slice().reverse(), [data.days]);
  const since = data.curve?.[0]?.date || days[0]?.date;
  // Net deposits or withdrawals for the latest day's calendar year (user-specified 2026-12-06: "by year").
  const year = days.at(-1)?.date?.slice(0, 4);
  const yearFlows = days.slice(1).filter((day) => day.date.startsWith(year)).reduce((total, day) => total + (day.flow || 0), 0);
  // The period tiles pick the window the chart, statistics and ledger cover; the longest is shown first.
  const [selected, setSelected] = useState(null);
  const choice = periods.find((period) => period.label === selected) || periods.filter((period) => period.from).at(-1);
  const baseIndex = !choice?.from || choice.partial ? 0 : Math.max(0, days.findIndex((day) => day.date === choice.from) - 1);
  const [benchmarkKey, setBenchmarkKey] = useBenchmarkChoice();
  const benchmark = useBenchmark(data, benchmarkKey);
  const intradayFrom = days[baseIndex]?.date;
  const hasIntraday = days.slice(baseIndex + 1).some((day) => (data.intraday?.[day.date] || []).length >= 2) && days.length - baseIndex - 1 <= 23;
  const benchmarkIntraday = useBenchmarkIntraday(benchmarkKey, intradayFrom, hasIntraday, days.at(-1)?.date);
  const win = useMemo(() => windowPerformance(days, baseIndex, { benchmark, riskFree: data.riskFree }),
    [days, baseIndex, benchmark, data.riskFree]);
  if (!data.available) {
    return data.reason === 'nav-history-building'
      ? <p className="performance-records__note">Daily account values are still being rebuilt from IBKR statements.</p>
      : <p className="performance-records__note">{data.reason || 'No statement for this account.'}</p>;
  }
  // The ledger lists the days the window counts (the first stored day too, when the window starts there).
  const ledger = win ? days.slice(baseIndex === 0 ? 0 : baseIndex + 1).reverse() : [];
  return <>
    <div className="performance-records__tiles performance-records__tiles--account" role="tablist" aria-label="Timeframe">
      <div className="performance-records__tile performance-records__tile--value"><span>Value</span><strong>{money(data.value)}</strong><small>{shortDate(data.curve?.at(-1)?.date || data.asOf)}</small></div>
      {periods.map((period) => <button key={period.label} type="button" role="tab" aria-selected={period === choice} disabled={!period.from}
        className={`performance-records__tile performance-records__tile--period${period === choice ? ' is-selected' : ''}`} onClick={() => setSelected(period.label)}>
        <span title={period.partial ? `Everything since the account was funded, ${shortDate(since)}` : undefined}>{period.partial ? 'All' : period.label}</span><strong className={tone(period.returnPct)}>{pct(period.returnPct)}</strong>
        <small className={tone(period.pnl)}>{money(period.pnl)}</small>
      </button>)}
      <div className="performance-records__tile"><span>{yearFlows < 0 ? 'Net withdrawals' : 'Net deposits'}</span>
        <strong className={tone(yearFlows)}>{money(yearFlows)}</strong><small>{year}</small></div>
    </div>
    {win && <AccountChart window={win} points={chartPoints(win, { intraday: data.intraday || {}, benchmarkIntraday })} benchmark={benchmark} benchmarks={data.benchmarks || []} benchmarkKey={benchmarkKey} onBenchmark={setBenchmarkKey} />}
    {win && <WindowStats window={win} benchmark={benchmark} riskFree={data.riskFree} />}
    <table className="performance-records__table performance-records__ledger">
      <thead><tr><th>Day</th><th>Value</th><th>Deposits / withdrawals</th><th>P&amp;L</th><th>Return</th></tr></thead>
      <tbody>{ledger.map((day) => <tr key={day.date}>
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
  // Individual and Roth IRA have a second view of the same account: the Journal, trade by trade.
  const journal = !research && account !== 'kalshi' && view?.tab === 'journal';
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
            className={key === account ? 'is-active' : ''} onClick={() => onChangeView?.({ section: view.section, account: key, ...(view.tab && key !== 'kalshi' ? { tab: view.tab } : {}) })}>{label}</button>)}
        </div>}
        {!research && account !== 'kalshi' && <div className="performance-records__tabs" role="tablist" aria-label="View">
          {[['statistics', 'Statistics'], ['journal', 'Journal']].map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={(key === 'journal') === journal}
            className={(key === 'journal') === journal ? 'is-active' : ''} onClick={() => onChangeView?.({ section: view.section, account, ...(key === 'journal' ? { tab: key } : {}) })}>{label}</button>)}
        </div>}
        {options.length === 1 && <span className="performance-records__source">{options[0][1]}</span>}
        <span className="performance-records__as-of">{data && asOf ? `As of ${research ? shortTime(asOf) : shortDate(asOf)}` : ''}</span>
      </header>
      <div className="performance-records__body">
        {journal && <PerformanceJournal account={account} active={active !== false} />}
        {!journal && !data && loading && <LoadingIndicator label="Loading" centered />}
        {!journal && !data && !loading && error && <p className="performance-records__note">Unavailable · {error}</p>}
        {!journal && data && (research ? <KalshiResearch data={data} /> : account === 'kalshi' ? <KalshiPerformance data={data} /> : <AccountPerformance data={data} />)}
      </div>
    </div>
  );
}
