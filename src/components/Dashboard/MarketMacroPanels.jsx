import React from 'react';
import DelayedDataMarker from './DelayedDataMarker';
import { formatMarketDailyTime } from '../../utils/marketDailyNarrative';

const EMPTY = '—';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const tone = value => !finite(value) || value === 0 ? 'is-neutral' : value > 0 ? 'is-positive' : 'is-negative';
const percent = value => finite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}%` : EMPTY;
const basisPoints = value => {
  if (!finite(value)) return EMPTY;
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? '+' : rounded < 0 ? '-' : ''}${Math.abs(rounded).toFixed(1)} bp`;
};
const Change = ({ value, text }) => <span className={`market-daily-strip__number ${tone(value)}`}>{text}</span>;

// Compact card in the daily strip: four fixed rows, the header opens the window.
const MacroPanel = ({ section, title, label, readings, loading, onExpand, expanded = false, detailId, rows }) => {
  const observed = readings.filter(Boolean);
  const observation = [...observed].sort((left, right) => Date.parse(left.asOf) - Date.parse(right.asOf))[0];
  return (
    <section className={`market-daily-strip__panel market-macro-panel market-macro-panel--${section}`} data-daily-section={section} aria-label={label} aria-busy={loading && observed.length === 0}>
      <h2 className="market-daily-strip__heading">
        <button type="button" className="market-daily-strip__expand" onClick={onExpand} aria-label={`Expand ${label.toLowerCase()}`} aria-haspopup="dialog" aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}>
          <span>{title}</span>
        </button>
        {observation ? <DelayedDataMarker
          status={observed.some(row => row.retained) ? 'refresh-delayed' : 'delayed'}
          updatedAt={observation.asOf}
          marketSessionDate={observation.marketDate}
          popoverLabel={`Updated ${formatMarketDailyTime(observation.asOf)}`}
          className="market-daily-strip__status"
        /> : null}
      </h2>
      <table className={`market-daily-strip__table market-daily-strip__${section}`} aria-label={`${label} readings`}>
        <colgroup><col className="market-daily-strip__label-col" /><col /></colgroup>
        <tbody>{rows.map(([name, value]) => <tr key={name}><td>{name}</td><td className="market-daily-strip__value">{value}</td></tr>)}</tbody>
      </table>
    </section>
  );
};

export const MarketRatesPanel = ({ macro, ...panel }) => {
  const rows = macro?.rows || {};
  const curve = macro?.curves?.['2s10s'];
  const yieldRow = row => row ? <>{row.value.toFixed(2)}% <Change value={row.changeBp} text={basisPoints(row.changeBp)} /></> : EMPTY;
  return <MacroPanel {...panel} section="rates" title="RATES · TREASURIES" label="Rates" readings={[rows.ust2y, rows.ust10y, curve, rows.move]} rows={[
    ['2Y yield', yieldRow(rows.ust2y)],
    ['10Y yield', yieldRow(rows.ust10y)],
    ['2s10s curve', curve ? <>{basisPoints(curve.levelBp)} <Change value={curve.changeBp} text={basisPoints(curve.changeBp)} /></> : EMPTY],
    ['Rate volatility', rows.move ? <>{rows.move.value.toFixed(2)} <Change value={rows.move.changePercent} text={percent(rows.move.changePercent)} /></> : EMPTY],
  ]} />;
};

export const MarketCurrencyPanel = ({ macro, ...panel }) => {
  const rows = macro?.rows || {};
  const majors = macro?.majors;
  const named = row => row ? <span className="market-daily-strip__named-value">
    <span className="market-daily-strip__security">{row.name}</span><Change value={row.changePercent} text={percent(row.changePercent)} />
  </span> : EMPTY;
  return <MacroPanel {...panel} section="currency" title="CURRENCY · US DOLLAR" label="Currency" readings={[rows.dxy, majors]} rows={[
    ['Dollar index', rows.dxy ? <>{rows.dxy.value.toFixed(2)} <Change value={rows.dxy.changePercent} text={percent(rows.dxy.changePercent)} /></> : EMPTY],
    ['Majors vs USD', majors ? <><span className="is-positive">{majors.up}</span> up / <span className="is-negative">{majors.down}</span> down</> : EMPTY],
    ['Strongest', named(majors?.ranked[0])],
    ['Weakest', named(majors?.ranked.at(-1))],
  ]} />;
};
