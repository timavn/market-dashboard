import React from 'react';
import './AnalystDailyReview.css';
import './AnalystPortfolioAudit.css';

// The Portfolio Audit: every held security against the products that back it, emitted by the review as one
// ```analyst-portfolio-audit JSON block. The review service decides each row's status from its own captures;
// this file only lays the rows out. A value the review could not establish arrives as null and shows as a dash.

const BLOCK = /```analyst-portfolio-audit\n([\s\S]*?)\n```/;

export function parsePortfolioAudit(text) {
  const match = BLOCK.exec(String(text || ''));
  if (!match) return null;
  try {
    const sheet = JSON.parse(match[1]);
    return sheet && sheet.version === 1 && sheet.headline && Array.isArray(sheet.rows) ? sheet : null;
  } catch {
    return null;
  }
}

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const pct = (value, digits = 1) => (isNum(value) ? `${value.toFixed(digits)}%` : '—');
const fixed = (value, digits) => (isNum(value) ? `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}` : '—');
const trim = value => String(Number(value.toFixed(2)));
const money = value => (isNum(value) ? `$${Math.round(value).toLocaleString('en-US')}` : 'N/A');

// "Nov 27", with the year only when it is not the audit's own.
const day = (value, year) => {
  const text = String(value || '');
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(text);
  const parts = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3].length === 2 ? `20${us[3]}` : us[3], us[1], us[2]] : null;
  if (!parts) return null;
  const label = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12))
    .toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  return parts[0] === year ? label : `${label} ’${parts[0].slice(2)}`;
};

const SHORT_PRODUCT = { 'Real-Time Alert': 'RTA', 'Real-Time Alerts': 'RTA', 'ETF Pro': 'ETFP', 'Portfolio Solutions': 'PS' };
const product = call => <span title={SHORT_PRODUCT[call.product] ? call.product : undefined}>{SHORT_PRODUCT[call.product] || call.product}</span>;
// Long/Bullish read green and Short/Bearish red wherever the words appear.
const DIRECTION = /\b(Long|Bullish|Short|Bearish)\b/;
const colored = text => String(text).split(DIRECTION).map((part, index) => (/^(Long|Bullish)$/.test(part)
  ? <span key={index} className="is-positive">{part}</span> : /^(Short|Bearish)$/.test(part)
    ? <span key={index} className="is-negative">{part}</span> : part));

function Calls({ calls, year }) {
  if (!calls?.length) return '—';
  // Each call stays whole; a long list breaks between calls.
  return calls.map((call, index) => <React.Fragment key={`${call.product}-${call.detail}-${call.date}`}>
    {index > 0 && <span className="analyst-audit__sep"> / </span>}
    <span className="analyst-audit__call" title={[call.product, day(call.date, year) && !/^#/.test(call.detail) && `since ${day(call.date, year)}`,
      call.confirmed && `last confirmed ${day(call.confirmed, year)}`].filter(Boolean).join(', ')}>
      {SHORT_PRODUCT[call.product] || call.product}{/^#/.test(call.detail) ? ` ${call.detail}` : ''}
    </span>
  </React.Fragment>);
}

const Side = ({ side }) => <td className={side === 'short' ? 'is-negative' : side === 'long' ? 'is-positive' : undefined}>
  {side === 'short' ? 'Short' : side === 'long' ? 'Long' : '—'}</td>;
const label = row => [row.assetClass, row.group, row.region].filter(Boolean).join(' / ') || 'Unlabelled';

function Lead({ row }) {
  return <>
    <td title={row.security || undefined}>{row.ticker}</td>
    <Side side={row.side} />
    <td>{pct(row.weightPct)}</td>
    <td className={`analyst-audit__label${row.assetClass ? '' : ' is-caution'}`} title={label(row)}>{label(row)}</td>
    <td title={row.sizing ? `Position Sizing v2.0: the sizes whose stop, two 14-day ATRs away, costs 0.125% and 0.25% of NLV${day(row.sizing.asOf) ? ` (${day(row.sizing.asOf)} close)` : ''}` : undefined}
      className={row.sizing && isNum(row.weightPct) && (row.weightPct > row.sizing.maxPct || row.weightPct < row.sizing.minPct) ? 'is-caution' : undefined}>
      {row.sizing && row.sizing.maxPct < 100 ? `${trim(row.sizing.minPct)} – ${trim(row.sizing.maxPct)}%` : '—'}</td>
  </>;
}
const LEAD = ['Ticker', 'Position', 'NLV', 'Class / Group / Region', 'Min – Max'];
// Column widths, in percent: the two position tables share every column edge but the one inside the last block.
const WIDE = [9, 9, 8, 30, 12];
const WIDTHS = { unbacked: [...WIDE, 22, 10], backed: [...WIDE, 22, 10] };

// narrow: a few short columns sized to their text and centred, not stretched across the sheet.
const Table = ({ ariaLabel, columns, widths, narrow, children }) => <table className={`analyst-daily__table analyst-audit__table${widths ? ' is-fixed' : ''}${narrow ? ' is-narrow' : ''}`} aria-label={ariaLabel}>
  {widths && <colgroup>{widths.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>}
  <thead><tr>{columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
  <tbody>{children}</tbody>
</table>;

const Card = ({ title, note, below, children }) => <section className="analyst-daily__card is-wide" aria-label={title}>
  <h3>{title}{note && <small>{note}</small>}</h3>
  {below && <p className="analyst-audit__below">{below}</p>}
  {children}
</section>;

// Count, then the share of the audited book's gross exposure (the headline's four shares add to 100%).
const total = entry => `${entry.count} (${pct(entry.sharePct ?? entry.pct)})`;
// The audit's own market day (New York), for a reading taken while the market is open.
const marketDay = value => { const at = new Date(value); return Number.isNaN(at.getTime()) ? null : at.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); };
const SHARE = 'count and share of gross exposure (longs plus shorts, cash included)';
// One status across the book's two sides: count and share of gross exposure, long then short.
const Split = ({ name, entry, flagged, title }) => <tr title={title}>
  <th scope="row">{name}</th>
  {['long', 'short'].map(side => <td key={side} className={flagged && entry[side]?.count ? 'is-negative' : undefined}>
    {entry[side] ? total(entry[side]) : '—'}</td>)}
</tr>;
// The newest word on the position: the product and what it said, then when.
const LastUpdate = ({ row, year }) => {
  const by = row.lastUpdateBy;
  return <>
    <td>{by ? <>{product(by)}{by.detail ? <> {colored(by.detail)}</> : null}</> : '—'}</td>
    <td>{day(by?.date || row.lastUpdate, year) || 'Never listed'}</td>
  </>;
};

// Gross, long, short and net as shares of NLV against the previous close, as Portfolio Review lays them out.
function Exposure({ exposure, current }) {
  const whole = value => (isNum(value) ? `${Math.abs(value).toFixed(0)}%` : '—');
  const tone = (row, value) => (!isNum(value) || row.key === 'grossExposure' || Math.round(value) === 0 ? undefined : value < 0 ? 'is-negative' : 'is-positive');
  const change = row => {
    // Long and Short read as sizes, so they change by size; Net keeps its sign.
    const bps = !isNum(row.pct) || !isNum(row.previousPct) ? null
      : Math.round((row.key === 'netExposure' ? row.pct - row.previousPct : Math.abs(row.pct) - Math.abs(row.previousPct)) * 100) || 0;
    return bps === null ? <td>—</td>
      : <td className={bps > 0 ? 'is-positive' : bps < 0 ? 'is-negative' : undefined}>{bps > 0 ? '+' : bps < 0 ? '-' : ''}{Math.abs(bps).toLocaleString('en-US')} bp</td>;
  };
  // Each side of the comparison is headed by its own date, "11/25" and "11/27".
  const short = value => { const iso = /^\d{4}-(\d{2})-(\d{2})/.exec(String(value || '')); return iso ? `${Number(iso[1])}/${Number(iso[2])}` : null; };
  const previous = (exposure.comparison?.status === 'available' && short(exposure.comparison.baselineSessionDate)) || 'Previous';
  const rebuilt = exposure.comparison?.rebuilt ? 'Rebuilt from the saved close' : undefined;
  return <Card title="Exposure">
    <Table narrow ariaLabel="Portfolio exposure" columns={['Exposure', previous, 'Δ', short(current) || 'Current']}>
      {exposure.rows.map(row => <tr key={row.key}>
        <td>{row.label}</td><td className={tone(row, row.previousPct)} title={rebuilt}>{whole(row.previousPct)}</td>
        {change(row)}<td className={tone(row, row.pct)} title={isNum(row.value) ? money(row.value) : undefined}>{whole(row.pct)}</td>
      </tr>)}
    </Table>
  </Card>;
}

function Roth({ roth, year }) {
  const status = row => (row.status === 'backed' ? `Listed${day(row.dateAdded, year) ? ` since ${day(row.dateAdded, year)}` : ''}`
    : row.status === 'cash' ? 'Cash' : row.status === 'none' ? 'Not on the list' : '—');
  return <Card title={roth.account} below={`Statement of ${day(roth.asOf, year)}`}>
    <Table narrow ariaLabel={`${roth.account} holdings`} columns={['Ticker', 'Position', 'Share of holdings', roth.product]}>
      {roth.rows.map(row => <tr key={row.ticker} className={row.status === 'none' ? 'is-flagged' : undefined}>
        <td>{row.ticker}</td><Side side={row.side} /><td>{pct(row.weightPct)}</td>
        <td className={row.status === 'none' ? 'is-negative' : undefined}>{status(row)}</td>
      </tr>)}
    </Table>
    {roth.notHeld.length > 0 && <p className="analyst-audit__line">On the list, not held: {roth.notHeld.map(row => row.ticker).join(', ')}</p>}
  </Card>;
}

export default function AnalystPortfolioAudit({ sheet, messageId }) {
  const { headline, rows } = sheet;
  const year = String(sheet.asOf || '').slice(0, 4);
  const of = status => rows.filter(row => row.status === status);
  const unbacked = of('none');
  const backed = of('backed');
  const uncovered = of('not-covered');
  return <article data-message-id={messageId} className="analyst-daily analyst-audit" aria-label="Portfolio Audit">
    <header className="analyst-daily__header">
      <h2>Portfolio Audit</h2>
    </header>
    <table className="analyst-audit__headline" aria-label="Headline">
      <thead><tr><td /><th scope="col">Long</th><th scope="col">Short</th></tr></thead>
      <tbody>
        <Split name="Unsupported" entry={headline.none} flagged title={`Positions no product lists on the held side: ${SHARE}`} />
        <Split name="Supported" entry={headline.backed} title={`A product lists the held side today: ${SHARE}`} />
        <tr><th scope="row">NLV</th><td colSpan={2} title={day(sheet.weightsAtClose, year) ? `Market closed: position sizes are at the ${day(sheet.weightsAtClose, year)} close` : undefined}>{money(sheet.nlv)}</td></tr>
      </tbody>
    </table>
    {sheet.notes.length > 0 && <ul className="analyst-daily__notes" aria-label="Data gaps">{sheet.notes.map(note => <li key={note}>{note}</li>)}</ul>}
    <div className="analyst-daily__grid">
      {sheet.exposure?.rows?.length > 0 && <Exposure exposure={sheet.exposure} current={sheet.weightsAtClose || marketDay(sheet.asOf)} />}
      <Card title="Unsupported">
        {unbacked.length ? <Table ariaLabel="Unsupported positions" widths={WIDTHS.unbacked} columns={[...LEAD, 'Product', 'Last update']}>
          {unbacked.map(row => <tr key={row.ticker} className="is-flagged">
            <Lead row={row} />
            <LastUpdate row={row} year={year} />
          </tr>)}
        </Table> : <p className="analyst-daily__empty">Every position is supported by a product.</p>}
      </Card>
      <Card title="Supported">
        {backed.length ? <Table ariaLabel="Supported positions" widths={WIDTHS.backed} columns={[...LEAD, 'Supported by', 'Last update']}>
          {backed.map(row => <tr key={row.ticker}>
            <Lead row={row} />
            <td className="analyst-audit__calls"><Calls calls={row.backing} year={year} /></td>
            <td>{day(row.lastUpdate, year) || '—'}</td>
          </tr>)}
        </Table> : <p className="analyst-daily__empty">No position is supported by a product.</p>}
      </Card>
      {uncovered.length > 0 && <p className="analyst-audit__line analyst-daily__card is-wide">
        No research coverage: {uncovered.map(row => `${row.ticker} ${row.option ? `${row.option.toLowerCase()} ` : ''}${pct(row.weightPct)}`).join(', ')}</p>}
      <Card title="By asset class">
        <Table narrow ariaLabel="Exposure by asset class" columns={['Asset class', 'Positions', 'Long', 'Short', 'Net']}>
          {sheet.rollup.map(row => <tr key={row.label}>
            <td className={row.label === 'Unlabelled' ? 'is-caution' : undefined}>{row.label}</td><td>{row.count}</td>
            <td className={row.longPct ? 'is-positive' : undefined}>{pct(row.longPct)}</td>
            <td className={row.shortPct ? 'is-negative' : undefined}>{pct(row.shortPct)}</td>
            <td className={row.longPct - row.shortPct > 0 ? 'is-positive' : row.longPct - row.shortPct < 0 ? 'is-negative' : undefined}>
              {fixed(row.longPct - row.shortPct, 1)}%</td>
          </tr>)}
        </Table>
      </Card>
      {sheet.roth && <Roth roth={sheet.roth} year={year} />}
    </div>
  </article>;
}
