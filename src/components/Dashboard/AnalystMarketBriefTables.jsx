import React from 'react';
import { formatOverviewPrice } from '../../utils/formatOverviewPrice';
import { VOL_RANGES, getBucketForSeries } from '../../utils/volatilityRegimes';

const isNum = value => typeof value === 'number' && Number.isFinite(value);
export const Na = () => <span className="market-brief__na">N/A</span>;
const fixed = (value, digits) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const decimals = value => (String(value).split('.')[1] || '').length;
const tone = value => (value > 0 ? 'is-up' : value < 0 ? 'is-down' : undefined);
export const shortDate = value => (/^\d{4}-\d{2}-\d{2}/.test(value || '')
  ? new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }) : '');
export const pacificTime = value => {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? date.toLocaleTimeString('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit' }) : null;
};
const pacificStamp = value => (pacificTime(value) ? `${new Date(value).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' })} ${pacificTime(value)} PT` : '');

export const priceText = row => (isNum(row?.price?.value)
  ? `${isNum(row.digits) ? fixed(row.price.value, row.digits) : formatOverviewPrice(row.price.value)}${row.unit === 'yield' ? '%' : ''}` : null);

// A change that rounds to zero has no direction.
export function Change({ value, digits = 2, suffix = '' }) {
  if (!isNum(value)) return <Na />;
  const shown = Number(value.toFixed(digits));
  return <span className={tone(shown)}>{shown > 0 ? '+' : ''}{fixed(shown === 0 ? 0 : shown, digits)}{suffix}</span>;
}
export const RowChange = ({ row, value, suffix = false }) => (row.unit === 'pct'
  ? <Change value={value} suffix={suffix ? '%' : ''} /> : <Change value={value} digits={1} suffix={suffix ? ' bp' : ''} />);

const VIEW = { BULLISH: ['Bullish', 'is-up'], BEARISH: ['Bearish', 'is-down'], NEUTRAL: ['Neutral', undefined] };
function Signal({ reading, broken }) {
  const [label, className] = VIEW[reading?.direction] || [];
  if (!label) return <Na />;
  const published = broken ? `Alpha Code ${broken.level} broken ${pacificStamp(broken.since)}; published ${VIEW[broken.published?.value]?.[0] || ''}, ${shortDate(broken.published?.date)}`
    : [reading.source, shortDate(reading.date)].filter(Boolean).join(', ');
  return <span className={className} title={published}>{label}</span>;
}

// The range with its bottom and top thirds marked; the dot turns red below the range and green above it.
function RangeBar({ range }) {
  const { position } = range;
  const beyond = !isNum(position) ? '' : position < 0 ? ' is-below' : position > 1 ? ' is-above' : '';
  return <span className="market-brief__range" title={[isNum(position) ? `${Math.round(position * 100)}% of the range` : 'Price withheld',
    shortDate(range.date), range.contract && `on the ${range.contract} contract at ${range.contractPrice}`].filter(Boolean).join(', ')}>
    <i /><u className="is-low" /><u className="is-high" />
    {isNum(position) && <b className={beyond.trim() || undefined} style={{ left: `${Math.min(1, Math.max(0, position)) * 100}%` }} />}
  </span>;
}

const PERIODS = [['1D', 'd1'], ['15D', 'd15'], ['1M', 'm1'], ['3M', 'm3'], ['YTD', 'ytd']];
function SheetRow({ row }) {
  const range = row.range;
  const digits = range ? Math.max(decimals(range.low), decimals(range.high)) : 0;
  const price = priceText(row);
  return <tr>
    <th scope="row" title={row.sub || row.id}>{row.name}</th>
    <td title={row.price?.asOf ? `${row.price.retained ? 'Last read ' : ''}${pacificStamp(row.price.asOf)}` : undefined}>{price ?? <Na />}</td>
    {PERIODS.map(([, key]) => <td key={key}><RowChange row={row} value={row.changes?.[key]} /></td>)}
    <td className="is-center"><Signal reading={row.tick} /></td>
    <td className="is-center"><Signal reading={row.trade} broken={row.alphaBreaks?.trade} /></td>
    <td className="is-center"><Signal reading={row.trend} broken={row.alphaBreaks?.trend} /></td>
    <td>{range ? fixed(range.low, digits) : <Na />}</td>
    <td className="is-center">{range ? <RangeBar range={range} /> : <Na />}</td>
    <td>{range ? fixed(range.high, digits) : <Na />}</td>
    <td className="is-center">{row.fund?.side
      ? <span className={/short/i.test(row.fund.side) ? 'is-down' : 'is-up'} title={[row.fund.added && `Added ${shortDate(row.fund.added)}`, isNum(row.fund.low) && isNum(row.fund.high) && `range ${row.fund.low}–${row.fund.high}`].filter(Boolean).join(', ')}>
        {row.fund.ticker} {/short/i.test(row.fund.side) ? 'Short' : 'Long'}</span> : <Na />}</td>
    <td>{isNum(row.cftc?.z) ? <span title={`${row.cftc.contract} futures, ${row.cftc.cohort.toLowerCase()} net ${fixed(row.cftc.net ?? 0, 0)}, ${shortDate(row.cftc.reportDate)}`}>
      {row.cftc.z > 0 ? '+' : ''}{row.cftc.z.toFixed(1)}</span> : <Na />}</td>
  </tr>;
}

const COLUMNS = [14, 7, 5.8, 5.8, 5.8, 5.8, 5.8, 5.4, 5.4, 5.6, 5.6, 8, 5.6, 8, 6.2];
export function Sheet({ groups, label }) {
  return <table className="market-brief__sheet" aria-label={label}>
    <colgroup>{COLUMNS.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
    <thead><tr><th scope="col">Market</th><th scope="col">Last</th>{PERIODS.map(([name]) => <th key={name} scope="col">{name}</th>)}
      <th scope="col" className="is-center">Tick</th><th scope="col" className="is-center">Trade</th><th scope="col" className="is-center">Trend</th>
      <th scope="col">Low</th><th scope="col" className="is-center">Risk Range</th><th scope="col">High</th>
      <th scope="col" className="is-center">ETF Pro</th><th scope="col" title="Futures positioning, 1-year Z-score">CFTC Z</th></tr></thead>
    <tbody>{groups.map(group => <React.Fragment key={group.label || 'rows'}>
      {groups.length > 1 && <tr className="market-brief__group"><th scope="colgroup" colSpan={COLUMNS.length}>{group.label}</th></tr>}
      {group.rows.map(row => <SheetRow key={row.id} row={row} />)}
    </React.Fragment>)}</tbody>
  </table>;
}

const WINDOWS = [['15D', 'd15'], ['30D', 'd30'], ['90D', 'd90'], ['180D', 'd180']];
const Correlation = ({ value }) => (isNum(value)
  ? <span className={[Math.abs(value) >= 0.5 && tone(value), Math.abs(value) >= 0.75 && 'is-strong'].filter(Boolean).join(' ') || undefined}>{value > 0 ? '+' : ''}{value.toFixed(2)}</span> : <Na />);
export function Correlations({ correlations }) {
  if (!correlations?.rows?.length) return null;
  return <table className="market-brief__table is-correlations" aria-label="Correlation with the dollar" title={shortDate(correlations.asOf)}>
    <colgroup><col style={{ width: '9%' }} /></colgroup>
    <thead><tr><th scope="col">vs dollar</th>{correlations.rows.map(row => <th key={row.key} scope="col">{row.label}</th>)}</tr></thead>
    <tbody>{WINDOWS.map(([name, key]) => <tr key={key}><th scope="row">{name}</th>
      {correlations.rows.map(row => <td key={row.key}><Correlation value={row[key]} /></td>)}</tr>)}</tbody>
  </table>;
}

const GAUGE_CHANGES = ['d1', 'w1', 'd15', 'm1', 'm3', 'ytd'];
const REGIME = { green: 'is-up', yellow: 'is-middle', red: 'is-down' };
export function Gauges({ gauges }) {
  const vix = gauges.find(gauge => gauge.range);
  return <>
    <table className="market-brief__table is-gauges" aria-label="Volatility indexes">
      <colgroup><col style={{ width: '7%' }} /><col style={{ width: '13%' }} /></colgroup>
      <thead><tr><th scope="col">Index</th><th scope="col" className="is-text">Market</th><th scope="col">Level</th>{['1D', '1W', '15D', '1M', '3M', 'YTD'].map(name => <th key={name} scope="col">{name}</th>)}
        <th scope="col" title="Percentile of the past year">1Y rank</th><th scope="col">Regime</th><th scope="col" title="The one-day move the level implies">1D move</th>
        <th scope="col" title="21 sessions, annualized">Realized</th><th scope="col" title="Level over realized volatility">Premium</th></tr></thead>
      <tbody>{gauges.map(gauge => {
        const bp = gauge.unit === 'bp';
        const color = getBucketForSeries(gauge.key, gauge.level);
        const regime = color && VOL_RANGES[gauge.key].ranges.find(range => range.color === color);
        return <tr key={gauge.key}><th scope="row">{gauge.name}</th><td className="is-text">{gauge.market}</td>
          <td title={gauge.asOf ? `${gauge.retained ? 'Last read ' : ''}${pacificStamp(gauge.asOf)}` : undefined}>{isNum(gauge.level) ? fixed(gauge.level, bp ? 1 : 2) : <Na />}</td>
          {GAUGE_CHANGES.map(key => <td key={key}><Change value={gauge.changes[key]} suffix="%" /></td>)}
          <td>{isNum(gauge.percentile) ? Math.round(gauge.percentile) : <Na />}</td>
          <td>{regime ? <span className={REGIME[regime.color]} title={regime.desc}>{regime.label}</span> : <Na />}</td>
          <td>{isNum(gauge.dayMove) ? `±${gauge.dayMove.toFixed(1)}${bp ? ' bp' : '%'}` : <Na />}</td>
          <td title={gauge.realizedThrough ? `Through ${shortDate(gauge.realizedThrough)}` : undefined}>{isNum(gauge.realized) ? `${gauge.realized.toFixed(1)}${bp ? ' bp' : '%'}` : <Na />}</td>
          <td><Change value={gauge.premium} digits={0} suffix="%" /></td></tr>;
      })}</tbody>
    </table>
    {vix && <Sheet label="VIX Risk Range" groups={[{ rows: [{ id: vix.key, name: vix.name, unit: 'pct', digits: 2, price: isNum(vix.level) ? { value: vix.level, asOf: vix.asOf } : null,
      changes: vix.changes, trend: vix.range.trend ? { direction: vix.range.trend, date: vix.range.date, source: 'Risk Ranges' } : null, range: vix.range }] }]} />}
  </>;
}

export function Nowcast({ nowcast }) {
  if (!nowcast) return null;
  const rate = value => (isNum(value) ? `${value.toFixed(2)}%` : <Na />);
  return <table className="market-brief__table" aria-label="Hedgeye CPI nowcast">
    <thead><tr><th scope="col">Headline CPI nowcast, YoY</th><th scope="col">Low</th><th scope="col">Base</th><th scope="col">High</th><th scope="col">Consensus</th><th scope="col">Release</th></tr></thead>
    <tbody>{nowcast.rows.map(row => <tr key={row.month}><th scope="row" title={shortDate(row.publishedAt)}>{row.month}</th>
      <td>{rate(row.low)}</td><td>{rate(row.base)}</td><td>{rate(row.high)}</td><td>{rate(row.consensus)}</td><td>{pacificStamp(row.releaseAt) || <Na />}</td></tr>)}</tbody>
  </table>;
}

export function Breadth({ breadth }) {
  if (!breadth) return null;
  const pair = (left, right, suffix = '') => (isNum(left) && isNum(right) ? [`${Math.round(left)}${suffix}`, `${Math.round(right)}${suffix}`] : null);
  const Pair = ({ values, toned }) => (values ? <><span className={toned && 'is-up'}>{values[0]}</span> / <span className={toned && 'is-down'}>{values[1]}</span></> : <Na />);
  // Named as the sheet below names it.
  const sector = item => (item ? <>{item.name.replace('Communication Services', 'Communication')} <Change value={item.change} suffix="%" /></> : <Na />);
  return <table className="market-brief__table is-even" aria-label="S&P 500 breadth" title={pacificStamp(breadth.asOf)}>
    <thead><tr><th scope="col">Advancing / declining</th><th scope="col">Above 50D / 200D</th><th scope="col">52W highs / lows</th><th scope="col">Median return</th><th scope="col">Leading</th><th scope="col">Lagging</th></tr></thead>
    <tbody><tr><td><Pair values={pair(breadth.advancing, breadth.declining)} toned /></td><td><Pair values={pair(breadth.above50, breadth.above200, '%')} /></td>
      <td><Pair values={pair(breadth.highs, breadth.lows)} toned /></td><td><Change value={breadth.median} suffix="%" /></td><td>{sector(breadth.leading)}</td><td>{sector(breadth.lagging)}</td></tr></tbody>
  </table>;
}
