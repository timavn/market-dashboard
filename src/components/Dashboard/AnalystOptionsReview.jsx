import React from 'react';
import AnalystPredictionRangeBar from './AnalystPredictionRangeBar';
import './AnalystPredictionReport.css';
import './AnalystOptionsReview.css';

// The Options Review: each watchlist ETF's Hedgeye readings beside IBKR's call and put quotes at three expiries
// (about three weeks for Trade, about three months for Trend, and one between), emitted
// by the review as one ```analyst-options-review JSON block (src/services/optionsReviewBoard.cjs builds it). This
// file only lays the board out. A reading the review could not establish arrives as null and shows as N/A.

const BLOCK = /```analyst-options-review\n([\s\S]*?)\n```/;

export function parseOptionsReview(text) {
  const match = BLOCK.exec(String(text || ''));
  if (!match) return null;
  try {
    const board = JSON.parse(match[1]);
    if (!board || ![1, 2].includes(board.version) || !Array.isArray(board.rows) || !Array.isArray(board.sections)) return null;
    // A review saved before the three expiries carries one; it draws as a single line.
    return { ...board, rows: board.rows.map(row => (Array.isArray(row.option?.terms) ? row
      : { ...row, option: { status: row.option?.status, reason: row.option?.reason, terms: [{ id: 'short', label: 'About a month', ...row.option }] } })) };
  } catch {
    return null;
  }
}

const NA = <span className="analyst-options__na">N/A</span>;
const isNum = value => typeof value === 'number' && Number.isFinite(value);
const fixed = (value, digits = 2) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (value, digits = 1) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}%`;
const dollars = value => `${value < 0 ? '−' : ''}$${Math.abs(Math.round(value)).toLocaleString('en-US')}`;

const PACIFIC = 'America/Los_Angeles';
const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: '2-digit' });
const instantFormat = new Intl.DateTimeFormat('en-US', { timeZone: PACIFIC, month: 'short', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// A publication date stays a date; an instant is shown in Pacific time, 24-hour.
const when = (value) => {
  const text = String(value || '');
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (date) return dayFormat.format(new Date(Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]), 12)));
  const instant = Date.parse(text);
  return Number.isFinite(instant) ? instantFormat.format(new Date(instant)).replace(',', '') : null;
};
const day = value => when(String(value || '').slice(0, 10));

const WORD = { BULLISH: 'Bullish', BEARISH: 'Bearish', NEUTRAL: 'Neutral' };
const TONE = { BULLISH: 'is-positive', BEARISH: 'is-negative', NEUTRAL: 'is-neutral' };
const PRODUCT = { 'risk-ranges': 'Risk Ranges', 'crypto-quant': 'Crypto Quant' };
const RESEARCH = ['Tradable', 'Research benchmark', 'Tick', 'Trade', 'Trend', 'Benchmark price and Risk Range'];
const OPTION = ['Expiry', 'Strike', 'IV', 'vs RVOL'];
const SIDE = ['Bid / Ask', 'Break-even', 'Premium at risk'];
const WIDTHS = [4.1, 5.4, 4.5, 4.9, 4.9, 11.6, 5.9, 5.6, 3.2, 3.2, 3.6, 6, 6.1, 3.9, 6, 6.1, 3.9, 11.1];

const Bias = ({ direction }) => (WORD[direction] ? <span className={TONE[direction]}>{WORD[direction]}</span> : NA);

/** The published reading as printed; an inverse ETF's own read sits beneath it, labelled with the ETF. */
function Reading({ direction, proxy, row }) {
  return <>
    <Bias direction={direction} />
    {row.inverse && WORD[direction] && <span className="analyst-options__proxy"
      title={`${row.symbol} moves opposite to ${row.benchmark.label}, so its read is the opposite of the published one`}>
      {row.symbol} <Bias direction={proxy} /></span>}
  </>;
}

/** HedgAI's Tick. On another instrument than the ETF it is named, and an inverse one shows both words. */
function Tick({ row }) {
  const { tick } = row;
  if (!tick || !WORD[tick.direction]) return NA;
  if (tick.ticker === row.symbol) return <Bias direction={tick.direction} />;
  return <>
    <Bias direction={tick.published || tick.direction} />
    {tick.inverse ? <span className="analyst-options__proxy" title={`HedgAI publishes ${tick.ticker}, which moves opposite to ${row.symbol}`}>
      {row.symbol} <Bias direction={tick.direction} /></span>
      : <span className="analyst-options__muted analyst-options__block" title={`HedgAI publishes ${tick.ticker}, which moves with ${row.symbol}`}>{tick.ticker}</span>}
  </>;
}

function RangeCell({ row }) {
  const { range, benchmark } = row;
  if (!range) return NA;
  const bar = { low: range.low, high: range.high, price: isNum(benchmark.price) ? benchmark.price : null,
    decimals: benchmark.decimals ?? 2, unit: benchmark.unit || '' };
  return <>
    <AnalystPredictionRangeBar range={bar} alphaCodeRow={false} />
    <span className="analyst-options__muted">{isNum(row.position) ? `${Math.round(row.position * 100)}% of range`
      : benchmark.priceRejected ? 'Price withheld: not this range’s instrument' : 'Price N/A'}</span>
  </>;
}

function SideCells({ term, leg }) {
  const side = term[leg];
  if (!side || !isNum(term.strike)) {
    return SIDE.map(name => <td key={name} className="analyst-options__quote" title={term.reason || undefined}>{NA}</td>);
  }
  const quote = value => (isNum(value) ? fixed(value) : 'N/A');
  return <>
    <td className="analyst-options__quote" title={side.dataType && side.dataType !== 'live' ? `IBKR ${side.dataType.replace('_', ' ')} quote` : undefined}>{quote(side.bid)} / {quote(side.ask)}</td>
    <td className="analyst-options__quote">{isNum(side.breakEven) ? <>{fixed(side.breakEven)} <span className="analyst-options__muted">{isNum(side.breakEvenPct) ? signed(side.breakEvenPct) : ''}</span></> : NA}</td>
    <td className="analyst-options__quote" title="The ask for one contract of 100 shares: the most its buyer can lose">{isNum(side.premium) ? dollars(side.premium) : NA}</td>
  </>;
}

/** One expiry: when it is, the strike nearest the price, and the call and the put side by side. */
// Cheap premium is the one worth buying, so it reads green; expensive reads red.
const READ = { cheap: ['Cheap', 'is-positive'], neutral: ['Neutral', 'is-neutral'], expensive: ['Expensive', 'is-negative'] };
const premium = (value, read) => (isNum(value) ? <span className={READ[read]?.[1]}>{signed(value, 0)}</span> : NA);
const readOf = (value, bands) => (!isNum(value) || !bands ? null
  : value <= bands.cheapAtOrBelow ? 'cheap' : value >= bands.expensiveAtOrAbove ? 'expensive' : 'neutral');

/** The underlying's 30-day implied against realized volatility: the read, then now, a week ago, a month ago, and the z-score. */
function Volatility({ row, bands }) {
  const vol = row.volatility;
  if (!vol || !isNum(vol.premiumPct)) return <td rowSpan={row.option.terms.length} className="analyst-options__status">{NA}</td>;
  const pct = value => `${(value * 100).toFixed(1)}%`;
  const lines = [['Now', premium(vol.premiumPct, vol.read)], ['1W ago', premium(vol.weekAgoPct, readOf(vol.weekAgoPct, bands))],
    ['1M ago', premium(vol.monthAgoPct, readOf(vol.monthAgoPct, bands))],
    ['Z 1Y', isNum(vol.zScore) ? `${vol.zScore > 0 ? '+' : vol.zScore < 0 ? '−' : ''}${Math.abs(vol.zScore).toFixed(1)}` : 'N/A']];
  return <td rowSpan={row.option.terms.length} className="analyst-options__status"
    title={`30-day implied ${isNum(vol.impliedVol) ? pct(vol.impliedVol) : 'N/A'} against realized ${isNum(vol.realizedVol) ? pct(vol.realizedVol) : 'N/A'} over ${vol.windowDays} trading days · IBKR daily history${vol.asOf ? ` to ${day(vol.asOf)}` : ''}`}>
    <span className={`analyst-options__status-top ${READ[vol.read]?.[1] || ''}`}>{READ[vol.read]?.[0] || 'N/A'}</span>
    {lines.map(([label, value]) => <span key={label} className="analyst-options__status-line"><i className="is-wide">{label}</i><b className="is-plain">{value}</b></span>)}
  </td>;
}

function TermCells({ term }) {
  const horizon = `${term.label}${term.horizon ? ` (${term.horizon})` : ''}`;
  const iv = [term.call?.impliedVol, term.put?.impliedVol].find(isNum);
  return <>
    <td className="analyst-options__quote" title={term.expiry ? `${horizon}${term.monthly ? ' · monthly expiry' : ''}` : `${horizon}: ${term.reason || 'no listed expiry'}`}>
      {term.expiry ? <>{day(term.expiry)} <span className="analyst-options__muted">{term.daysToExpiry}d</span></>
        : <span className="analyst-options__na">{term.label}</span>}</td>
    <td className="analyst-options__quote">{isNum(term.strike) ? Number(term.strike) : NA}</td>
    <td className="analyst-options__quote" title="Implied volatility of the call (the put's when the call has none)">{isNum(iv) ? `${(iv * 100).toFixed(1)}%` : NA}</td>
    <td className="analyst-options__quote" title={isNum(term.realizedVol) ? `This expiry's implied volatility against ${(term.realizedVol * 100).toFixed(1)}% realized over the last ${term.realizedDays} trading days` : undefined}>{premium(term.premiumPct, term.read)}</td>
    <SideCells term={term} leg="call" />
    <SideCells term={term} leg="put" />
  </>;
}

function Status({ row }) {
  const quoted = row.option.terms.map(term => term.call?.asOf || term.put?.asOf).find(Boolean) || row.tradable.asOf;
  const lines = [
    ['Ti', row.tick && `HedgAI ${row.tick.ticker}`, row.tick?.date],
    ['Ta', row.trade?.source, row.trade?.date],
    ['Te', row.trend && (PRODUCT[row.trend.product] || row.trend.product), row.trend?.date],
    ['RR', row.range && (PRODUCT[row.range.product] || row.range.product), row.range?.date],
  ];
  return <td rowSpan={row.option.terms.length} className="analyst-options__status">
    <span className="analyst-options__status-top" title="IBKR option quote, Pacific time">{when(quoted) || 'N/A'}</span>
    {lines.map(([code, source, date]) => <span key={code} className="analyst-options__status-line">
      <i>{code}</i><span title={source || undefined}>{source || 'N/A'}</span><b>{day(date) || 'N/A'}</b></span>)}
  </td>;
}

function Row({ row, bands }) {
  const [first, ...rest] = row.option.terms;
  const span = row.option.terms.length;
  return <>
    <tr>
      <td rowSpan={span}><span className="analyst-options__ticker">{row.symbol}</span>
        <span className="analyst-options__muted analyst-options__block"
          title={row.tradable.basis === 'close' ? 'Prior close: IBKR sent no trade or quote' : undefined}>
          {isNum(row.tradable.price) ? fixed(row.tradable.price) : 'N/A'}</span></td>
      <td rowSpan={span}>{row.benchmark.label}<span className="analyst-options__muted analyst-options__block">{row.benchmark.code}</span>
        {row.inverse && <span className="analyst-options__inverse" title={`${row.symbol} moves opposite to ${row.benchmark.label}`}>inverse</span>}</td>
      <td rowSpan={span}><Tick row={row} /></td>
      <td rowSpan={span}><Reading direction={row.trade?.direction} proxy={row.proxy.trade} row={row} /></td>
      <td rowSpan={span}><Reading direction={row.trend?.direction} proxy={row.proxy.trend} row={row} /></td>
      <td rowSpan={span} className="analyst-options__range"><RangeCell row={row} /></td>
      <Volatility row={row} bands={bands} />
      <TermCells term={first} />
      <Status row={row} />
    </tr>
    {rest.map(term => <tr key={term.id}><TermCells term={term} /></tr>)}
  </>;
}

const tone = value => (value > 0 ? 'is-positive' : value < 0 ? 'is-negative' : undefined);

function Example({ example, asOf }) {
  const right = example.right === 'put' ? 'Put' : 'Call';
  const name = `${day(example.expiry)} ${Number(example.strike)} ${right}`;
  const against = example.shares.short ? 'shares sold short' : 'shares';
  return <section className="analyst-options__example" aria-label={`${example.symbol} ${right.toLowerCase()} against shares`}>
    <h3>{example.symbol} · {name} against {against}, same dollars<span>{when(asOf)} PT</span></h3>
    <div className="analyst-options__example-grid">
      <table className="analyst-options__table is-side">
        <thead><tr><th /><th>{example.shares.short ? 'Short shares' : 'Shares'}</th><th>{name}</th></tr></thead>
        <tbody>
          <tr><th scope="row">Dollars in</th><td>{dollars(example.shares.dollars)}</td><td>{dollars(example.options.dollars)}</td></tr>
          <tr><th scope="row">Position</th><td>{example.shares.count} shares</td><td>{example.options.contracts} contracts</td></tr>
          <tr><th scope="row">Shares controlled</th><td>{example.shares.count.toLocaleString('en-US')}</td><td>{example.options.sharesControlled.toLocaleString('en-US')}</td></tr>
          <tr><th scope="row">Most that can be lost</th><td>{example.shares.short ? 'Unlimited' : dollars(example.shares.maxLoss)}</td><td>{dollars(example.options.maxLoss)}</td></tr>
          <tr><th scope="row">Break-even at expiry</th><td>{fixed(example.shares.breakEven)}</td>
            <td>{fixed(example.options.breakEven)} <span className="analyst-options__muted">{isNum(example.options.breakEvenPct) ? signed(example.options.breakEvenPct) : ''}</span></td></tr>
          <tr><th scope="row" title="Price × implied volatility × √(days ÷ 365): one standard deviation by expiry, as the option is priced">Implied move by expiry</th>
            <td colSpan={2}>{isNum(example.impliedMove) ? `±${fixed(example.impliedMove)} (${example.impliedMovePct.toFixed(1)}%)` : 'N/A'}</td></tr>
        </tbody>
      </table>
      <table className="analyst-options__table is-side">
        <thead><tr><th>{example.symbol} on {day(example.expiry)}</th>
          {example.scenarios.map(point => <th key={point.label}>{point.label}
            <span className="analyst-options__muted analyst-options__block">{fixed(point.price)} · {signed(point.movePct)}</span></th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">{example.shares.count} {against}</th>{example.scenarios.map(point => <td key={point.label}>
            <span className={tone(point.shares)}>{dollars(point.shares)}</span> <span className="analyst-options__muted">{signed(point.sharesPct, 0)}</span></td>)}</tr>
          <tr className="is-subject"><th scope="row">{example.options.contracts} {right.toLowerCase()}s</th>{example.scenarios.map(point => <td key={point.label}>
            <span className={tone(point.options)}>{dollars(point.options)}</span> <span className="analyst-options__muted">{signed(point.optionsPct, 0)}</span></td>)}</tr>
          <tr><th scope="row">1 {right.toLowerCase()} <span className="analyst-options__muted">same share count</span></th>{example.scenarios.map(point => <td key={point.label}>
            <span className={tone(point.oneContract)}>{dollars(point.oneContract)}</span></td>)}</tr>
        </tbody>
      </table>
    </div>
  </section>;
}

export default function AnalystOptionsReview({ board, messageId }) {
  return <article data-message-id={messageId} className="analyst-options" aria-label="Options Review">
    {board.sections.map((section) => {
      const rows = board.rows.filter(row => row.section === section.id);
      if (!rows.length) return null;
      return <section key={section.id} aria-label={section.label}>
        <h2>{section.label}<span>3 weeks · in between · 3 months · nearest strike{board.premium ? ` · IVOL premium: cheap ≤ ${board.premium.cheapAtOrBelow}%, expensive ≥ +${board.premium.expensiveAtOrAbove}%` : ''}</span></h2>
        <table className="analyst-options__table" aria-label={`${section.label} options`}>
          <colgroup>{WIDTHS.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
          <thead>
            <tr>{RESEARCH.map(name => <th key={name} scope="col" rowSpan={2}>{name}</th>)}
              <th scope="col" rowSpan={2} title="30-day implied volatility over realized volatility, less one. Negative: options are priced below the recent move.">IVOL premium</th>
              <th scope="colgroup" colSpan={4}>IBKR option</th><th scope="colgroup" colSpan={3}>Call</th><th scope="colgroup" colSpan={3}>Put</th>
              <th scope="col" rowSpan={2}>Status</th></tr>
            <tr>{OPTION.map(name => <th key={name} scope="col">{name}</th>)}
              {['Call', 'Put'].flatMap(side => SIDE.map(name => <th key={side + name} scope="col" aria-label={`${side} ${name.toLowerCase()}`}>{name}</th>))}</tr>
          </thead>
          <tbody>{rows.map(row => <Row key={row.symbol} row={row} bands={board.premium} />)}</tbody>
        </table>
        {board.example && rows.some(row => row.symbol === board.example.symbol) && <Example example={board.example} asOf={board.optionsAsOf || board.asOf} />}
      </section>;
    })}
  </article>;
}
