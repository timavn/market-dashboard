import React, { useEffect, useState } from 'react';
import { Na, shortDate } from './AnalystMarketBriefTables';

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const level = value => value.toLocaleString('en-US', { maximumFractionDigits: 0 });
// Every reading each signal can take, in the report's own order.
const SCALES = { spxGammaExposure: ['Positive', 'Neutral', 'Negative'], systematicFlowRisk: ['Bullish', 'Neutral', 'Bearish'],
  pvBandRiskReward: ['Long', 'Neutral', 'Short'], strategicAllocation: ['Risk On', 'Neutral', 'Risk Off'] };
const same = (left, right) => String(left).toLowerCase() === String(right).toLowerCase();

function Signals({ signals }) {
  return <table className="market-brief__table is-signals" aria-label="Report signals"><colgroup><col style={{ width: '34%' }} /></colgroup>
    <tbody>{signals.map(signal => {
      const scale = SCALES[signal.id];
      return <tr key={signal.id}><th scope="row">{signal.label}</th>{scale?.some(option => same(option, signal.value))
        ? scale.map(option => (same(option, signal.value) ? <td key={option} className={`is-${signal.tone}`} aria-current="true">{option}</td> : <td key={option} className="is-off">{option}</td>))
        : <td colSpan={3} className={signal.value ? `is-${signal.tone}` : undefined}>{signal.value || <Na />}</td>}</tr>;
    })}</tbody></table>;
}

const ordinal = value => {
  const number = Math.round(value);
  const last = number % 100 >= 11 && number % 100 <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[number % 10] || 'th';
  return `${number}${last}`;
};
// A rank carries its own window; the shape is the one the Predictive Markets research shows.
const rankText = rank => {
  const value = isNum(rank) ? rank : rank?.percentile ?? rank?.rank;
  if (!isNum(value)) return null;
  return `${ordinal(value)}${rank.since ? ` since ${shortDate(rank.since)}` : rank.window ? ` over ${rank.window}` : ''}`;
};

function Readings({ report }) {
  const strikes = report.strikes;
  const ranks = (...entries) => entries.filter(Boolean).join(', ') || <Na />;
  const gex = rankText(report.gexRank);
  return <table className="market-brief__table" aria-label="Report readings"><colgroup><col style={{ width: '34%' }} /><col style={{ width: '20%' }} /></colgroup>
    <thead><tr><th scope="col">Reading</th><th scope="col">Level</th><th scope="col">Percentile</th></tr></thead>
    <tbody>
      <tr><th scope="row">Gamma throttle</th><td>{isNum(report.gammaThrottle) ? report.gammaThrottle : <Na />}</td><td>{ranks(rankText(report.gammaThrottleRank), gex && `GEX ${gex}`)}</td></tr>
      <tr><th scope="row">10D realized vol</th><td>{isNum(report.realizedVolatility) ? `${report.realizedVolatility}%` : <Na />}</td><td>{ranks(rankText(report.realizedVolatilityRank))}</td></tr>
      <tr><th scope="row">Strikes in play</th><td colSpan={2}>{strikes.length ? strikes.map(level).join(', ') : <Na />}</td></tr>
    </tbody></table>;
}

// Labels nearer than `gap` percent of the line take the next row, so none covers another.
export function stagger(items, gap = 9) {
  const ends = [];
  return [...items].sort((a, b) => a.at - b.at).map(item => {
    let row = ends.findIndex(end => item.at - end >= gap);
    if (row < 0) row = ends.length;
    ends[row] = item.at;
    return { ...item, row };
  });
}

/** The S&P 500 on the report's own levels: the PV band, zero gamma and the strikes in play. */
function Levels({ report }) {
  const marks = [['PV band low', report.lowerPvBand], ['Zero gamma', report.zeroGamma, 'is-zero'], ['PV band high', report.upperPvBand], ['S&P 500', report.price, 'is-price']].filter(([, value]) => isNum(value));
  const values = [...marks.map(([, value]) => value), ...report.strikes];
  if (marks.length < 2) return null;
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const pad = Math.max((high - low) * 0.06, 1);
  const at = value => ((value - low + pad) / (high - low + 2 * pad)) * 100;
  const above = stagger(marks.map(([label, value, className]) => ({ label, value, className, at: at(value) })), 11);
  const below = stagger(report.strikes.map(value => ({ value, at: at(value) })), 5);
  const rows = Math.max(...above.map(item => item.row)) + 1;
  const line = rows * 27 + 4;
  const depth = below.length ? Math.max(...below.map(item => item.row)) + 1 : 0;
  return <figure className="market-brief__levels" aria-label={`S&P 500 levels: ${marks.map(([label, value]) => `${label} ${level(value)}`).join(', ')}`} style={{ height: line + 16 + depth * 13 }}>
    {isNum(report.lowerPvBand) && isNum(report.upperPvBand) && <span className="is-band" style={{ top: line, left: `${at(report.lowerPvBand)}%`, width: `${at(report.upperPvBand) - at(report.lowerPvBand)}%` }} />}
    <span className="is-axis" style={{ top: line + 4 }} />
    {report.strikes.map(value => <span key={value} className="is-strike" style={{ top: line - 2, left: `${at(value)}%` }} />)}
    {isNum(report.zeroGamma) && <span className="is-strike is-zero" style={{ top: line - 2, left: `${at(report.zeroGamma)}%` }} />}
    {isNum(report.price) && <span className="is-spot" style={{ top: line, left: `${at(report.price)}%` }} />}
    {above.map(item => <span key={item.label} className={`is-label ${item.className || ''}`} style={{ left: `${item.at}%`, top: (rows - 1 - item.row) * 27 }}>{item.label}<br />{level(item.value)}</span>)}
    {below.map(item => <span key={item.value} className="is-label is-quiet" style={{ left: `${item.at}%`, top: line + 15 + item.row * 13 }}>{level(item.value)}</span>)}
  </figure>;
}

function Charts({ charts }) {
  const [open, setOpen] = useState(null);
  useEffect(() => {
    if (open === null) return undefined;
    // The Analyst window also closes on Escape; while a chart is enlarged, Escape closes only the chart.
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(null);
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [open]);
  if (!charts.length) return null;
  return <>
    <div className="market-brief__charts" style={{ gridTemplateColumns: `repeat(${charts.length}, minmax(0, 1fr))` }}>{charts.map((chart, index) =>
      <button key={chart.id} type="button" title="Enlarge" onClick={() => setOpen(index)}><img src={chart.url} alt={`Market Situation Report chart ${index + 1}`} /></button>)}</div>
    {open !== null && <button type="button" className="market-brief__enlarged" aria-label="Close chart" onClick={() => setOpen(null)}>
      <img src={charts[open].url} alt={`Market Situation Report chart ${open + 1}, enlarged`} /></button>}
  </>;
}

export default function AnalystMarketBriefReport({ report }) {
  if (!report) return <Na />;
  return <>
    <div className="market-brief__pair"><Signals signals={report.signals} /><Readings report={report} /></div>
    <Levels report={report} />
    <div className="market-brief__words">{report.paragraphs.map((text, index) => <p key={index}>{text}</p>)}</div>
    <Charts charts={report.charts} />
  </>;
}
