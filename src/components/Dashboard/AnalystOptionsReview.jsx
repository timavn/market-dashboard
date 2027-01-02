import React from 'react';
import AnalystOptionsBook from './AnalystOptionsBook';
import AnalystPredictionRangeBar from './AnalystPredictionRangeBar';
import { earningsWhen, reportsBeforeExpiry } from '../../utils/earningsDate';
import './AnalystPredictionReport.css';
import './AnalystOptionsReview.css';

// The Options Review: one card per watchlist security, with the Tick, Trade, Trend and Risk Range Hedgeye publishes for
// it and IBKR's call and put quotes at three expiries
// (about three weeks for Trade, about three months for Trend, and one between), with each one's skew and put spread, emitted
// by the review as one ```analyst-options-review JSON block (src/services/optionsReviewBoard.cjs builds it). This
// file only lays the board out. A reading the review could not establish arrives as null and shows as N/A.

const BLOCK = /```analyst-options-review\n([\s\S]*?)\n```/;

export function parseOptionsReview(text) {
  const match = BLOCK.exec(String(text || ''));
  if (!match) return null;
  try {
    const board = JSON.parse(match[1]);
    if (!board || ![1, 2, 3].includes(board.version) || !Array.isArray(board.rows) || !Array.isArray(board.sections)) return null;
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
const PRODUCT = { 'risk-ranges': 'Risk Ranges', 'crypto-quant': 'Crypto Quant', 'etf-pro': 'ETF Pro', 'portfolio-solutions': 'Portfolio Solutions' };
const Bias = ({ direction }) => (WORD[direction] ? <span className={TONE[direction]}>{WORD[direction]}</span> : NA);
const READ = { cheap: 'Options cheap', neutral: 'Options fairly priced', expensive: 'Options expensive' };
const bySign = value => (value > 0 ? 'is-positive' : value < 0 ? 'is-negative' : 'is-neutral');
const premium = value => (isNum(value) ? <span className={bySign(value)}>{Math.abs(value).toFixed(0)}%</span> : NA);
const percent = value => (isNum(value) ? `${(value * 100).toFixed(1)}%` : 'N/A');
const signalTitle = (instrument, direction, source, date) => (WORD[direction]
  ? [`${source ? `${source}: ` : ''}${instrument} ${WORD[direction]}`, when(date)].filter(Boolean).join(' · ') : undefined);

const OPPOSITE = { BULLISH: 'BEARISH', BEARISH: 'BULLISH', NEUTRAL: 'NEUTRAL' };
const productName = product => PRODUCT[product] || product;

const dated = (...parts) => parts.filter(Boolean).join(' · ');

/**
 * A card's one research column: the range and Trend Hedgeye publishes on the security itself. Trade and Tick may be
 * published on its underlying or a related instrument, which the note under them names ("via X"). Each signal is
 * [direction, note, title].
 */
function ownColumn({ symbol, benchmark, tick, trade, proxy, own, underlying, tradable }, marketDate) {
  // A range is good for the session it was printed for (user-specified 2026-12-16): an older one is never drawn against today's price.
  const current = own && own.date === marketDate;
  const [trendProduct, trendDate] = own?.trendDate ? [own.trendProduct, own.trendDate] : [own?.product, own?.date];
  const tradeOn = trade?.ticker === symbol ? symbol : benchmark.label;
  const old = own?.date && !current ? dated(`${fixed(own.low)}–${fixed(own.high)}`, productName(own.product), day(own.date)) : null;
  // Without its own, today's range on what it follows, in that instrument's name and prices.
  const followed = !current && underlying?.date === marketDate ? underlying : null;
  return [{ name: symbol, instrument: true,
    signals: [
      [tick?.direction, tick && dated(tick.ticker !== symbol && `via ${tick.ticker}`, day(tick.date)),
        tick && signalTitle(tick.ticker, tick.published || tick.direction, 'HedgAI', tick.date)],
      [proxy?.trade, trade && dated(tradeOn !== symbol && `via ${tradeOn}`, day(trade.date)),
        trade && signalTitle(tradeOn, trade.direction, trade.source, trade.date)],
      [own?.trend, own && dated(own.trendVia ? `via ${own.trendVia}` : productName(trendProduct), day(trendDate)),
        own && (own.trendVia && underlying ? signalTitle(own.trendVia, underlying.trend, productName(trendProduct), trendDate) : own.trendDate ? signalTitle(symbol, own.trend, productName(trendProduct), trendDate) : own.position ? dated(`ETF Pro: ${symbol} ${own.position}`, day(own.date)) : signalTitle(symbol, own.trend, productName(own.product), own.date))]],
    range: current ? { low: own.low, high: own.high, price: tradable.price, decimals: 2, unit: '' } : followed,
    note: followed ? dated(`${followed.label}${followed.inverse ? ' (moves opposite)' : ''}`, day(followed.date)) : own && dated(productName(own.product), day(own.date)),
    title: followed ? `${productName(followed.product)} on ${followed.label}, in its own prices. No range on ${symbol} itself${old ? ` today; old: ${old}` : ''}` : own ? undefined : `Hedgeye lists no range on ${symbol} now` }];
}

/**
 * Reviews saved before 2026-12-15's list: the underlying (what Hedgeye calls) beside the instrument (the ETF whose
 * options trade), or one column where they are the same. "implied" is the underlying's call restated for the ETF.
 */
function columns(row) {
  const { symbol, benchmark, range, tick, trade, trend, proxy, link, inverse } = row;
  const same = link?.sameInstrument === true;
  const tickTitle = tick && signalTitle(tick.ticker, tick.published || tick.direction, 'HedgAI', tick.date);
  // A Trade published on the ETF itself (QQQ) is the instrument's own, and reaches the underlying by way of the ETF.
  const tradeOnEtf = trade?.ticker === symbol;
  const tradeTitle = trade && signalTitle(tradeOnEtf ? symbol : benchmark.label, trade.direction, trade.source, trade.date);
  const trendTitle = trend && signalTitle(benchmark.label, trend.direction, productName(trend.product), trend.date);
  const etfRange = link?.etfRange;
  const instrument = { name: symbol, role: same ? 'Underlying and instrument' : 'Instrument', instrument: true,
    signals: [
      [tick?.direction, tick?.ticker === symbol ? day(tick.date) : tick && `via ${tick.ticker}`, tickTitle],
      [proxy?.trade, tradeOnEtf || same ? day(trade?.date) : 'implied', tradeTitle],
      [proxy?.trend, same ? day(trend?.date) : 'implied', trendTitle]],
    range: etfRange && { low: etfRange.low, high: etfRange.high, price: row.tradable.price, decimals: 2, unit: '' },
    note: !etfRange ? null : same ? `Published ${day(range?.date)}` : 'Estimated',
    title: !etfRange ? undefined : same ? productName(range?.product)
      : 'Estimated: the underlying’s Risk Range carried into ETF prices by the ETF’s average move with it' };
  if (same) return [instrument];
  const tickRead = tick && (inverse ? OPPOSITE[tick.direction] : tick.direction);
  return [{ name: benchmark.label, role: 'Underlying',
    signals: [[tickRead, tick && `via ${tick.ticker}`, tickTitle],
      [trade?.direction, tradeOnEtf ? `via ${symbol}` : day(trade?.date), tradeTitle],
      [trend?.direction, day(trend?.date), trendTitle]],
    range: range && { low: range.low, high: range.high, price: benchmark.price, decimals: benchmark.decimals ?? 2, unit: benchmark.unit || '' },
    note: range && `Published ${day(range.date)}`, title: range ? productName(range.product) : undefined }, instrument];
}

/**
 * The top bar's shade (user-specified 2026-12-15): light green when Trade and Trend are bullish, light red when they are
 * bearish, white when they disagree or either is neutral. With one of the two published, that one decides; Tick never does.
 */
function stance(row, single, marketDate) {
  const sides = single ? ownColumn(row, marketDate) : columns(row);
  const [, [trade], [trend]] = sides.find(side => side.instrument).signals;
  const published = [trade, trend].filter(direction => WORD[direction]);
  if (!published.length || published.some(direction => direction !== published[0])) return '';
  return { BULLISH: 'is-bullish', BEARISH: 'is-bearish' }[published[0]] || '';
}

/**
 * A prime setup, ringed in blue (user-specified 2026-12-17): Trade and Trend both published and agreeing, price in that
 * side's third of today's Risk Range (bottom for bullish, top for bearish), and decelerating volume: the latest session
 * under its 30-day average, as on the Predictive Markets board. Tick never counts; a price outside the range is not in its
 * third. Where the range is on something that moves opposite (a yield for TLT), its top is the security's low end.
 */
function primeSetup(row, single, marketDate) {
  if (!single) return null;
  const [{ range, signals: [, [trade], [trend]] }] = ownColumn(row, marketDate);
  if (trade !== trend || !['BULLISH', 'BEARISH'].includes(trend) || !(row.volume?.d30 < 0) || !isNum(row.volume.d30)) return null;
  if (!range || ![range.low, range.high, range.price].every(isNum) || range.high <= range.low) return null;
  const position = (range.price - range.low) / (range.high - range.low);
  const own = range.inverse ? 1 - position : position;
  if (own < 0 || own > 1) return null;
  return trend === 'BULLISH' ? (own <= 1 / 3 ? 'long' : null) : own >= 2 / 3 ? 'short' : null;
}

/** Tick, Trade, Trend and Risk Range. */
function Research({ row, single, marketDate }) {
  const sides = single ? ownColumn(row, marketDate) : columns(row);
  const roles = sides.some(side => side.role);
  const tint = side => (side.instrument ? 'is-instrument' : undefined);
  return <table className="analyst-options__table analyst-options__research" aria-label={`${row.symbol} research`}>
    <colgroup><col className="analyst-options__label-col" />{sides.map(side => <col key={side.name} />)}</colgroup>
    {roles && <thead><tr><td />{sides.map(side => <th key={side.name} scope="col" className={tint(side)}>
      <span className={`analyst-options__block${side.instrument ? ' analyst-options__name' : ''}`}>{side.name}</span>
      <span className="analyst-options__muted">{side.role}</span></th>)}</tr></thead>}
    <tbody>
      {['Tick', 'Trade', 'Trend'].map((name, index) => <tr key={name}><th scope="row">{name}</th>
        {sides.map((side) => {
          const [direction, note, title] = side.signals[index];
          return <td key={side.name} className={tint(side)} title={title || undefined}>
            <span className="analyst-options__read"><Bias direction={direction} /></span>
            {WORD[direction] && note && <span className="analyst-options__muted analyst-options__block">{note}</span>}</td>;
        })}</tr>)}
      <tr><th scope="row">Risk Range</th>{sides.map(side => <td key={side.name} className={tint(side)} title={side.title}>
        {side.range ? <><AnalystPredictionRangeBar alphaCodeRow={false} range={{ ...side.range, price: isNum(side.range.price) ? side.range.price : null }} />
          <span className="analyst-options__muted">{side.note}</span></> : NA}</td>)}</tr>
    </tbody>
  </table>;
}

const Line = ({ label, title, children }) => <div className="analyst-options__line" title={title}>
  <span className="analyst-options__muted">{label}</span><span>{children}</span></div>;

/** Saved reviews only: how closely the ETF follows its underlying; how far it moves with it is on hover. */
function Link({ row }) {
  const { link, benchmark, symbol, inverse } = row;
  if (link?.sameInstrument) {
    return <div className="analyst-options__part"><Line label={`Hedgeye covers ${symbol} itself`}>No proxy needed</Line></div>;
  }
  const measured = isNum(link?.correlation);
  const unit = benchmark.unit === '%' ? '0.10 in yield' : `1% in ${benchmark.label}`;
  return <div className="analyst-options__part">
    <Line label={inverse ? 'Moves opposite' : 'Moves together'} title={measured ? [`Daily moves over ${link.observations} sessions to ${day(link.asOf)}, both priced at the ETF's close`,
      '1.00 is a perfect match', isNum(link.sensitivity) ? `${unit} has moved ${symbol} ${Math.abs(link.sensitivity).toFixed(2)}% on average` : null].filter(Boolean).join(' · ') : undefined}>
      Correlation {measured ? <>{Math.abs(link.correlation).toFixed(2)}{link.correlation < 0 ? ' opposite' : ''}
        {link.weak && <span className="is-negative"> Weak</span>}</> : NA}</Line>
  </div>;
}

const VOLUME_WINDOWS = [['1D', 'd1'], ['15D', 'd15'], ['30D', 'd30'], ['90D', 'd90']];
const IVOL_WINDOWS = [['Now', 'premiumPct'], ['1W', 'weekAgoPct'], ['1M', 'monthAgoPct'], ['3M', 'quarterAgoPct']];

/** 30-day implied against realized volatility, now and earlier; under it, the latest session's volume against its averages. */
function Readings({ symbol, vol, volume }) {
  const line = (name, windows, read, title) => <>
    <tr className="is-keys"><td />{windows.map(([key]) => <th key={key} scope="col">{key}</th>)}</tr>
    <tr title={title}><th scope="row">{name}</th>{windows.map(([key, field]) => <td key={key}>{premium(read?.[field])}</td>)}</tr></>;
  return <table className="analyst-options__table analyst-options__readings" aria-label={`${symbol} readings`}>
    <colgroup>{[32, 17, 17, 17, 17].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
    <tbody>
      {line('IVOL Premium', IVOL_WINDOWS, vol, vol ? `30-day implied ${percent(vol.impliedVol)} against realized ${percent(vol.realizedVol)} over ${vol.windowDays} trading days${isNum(vol.zScore) ? ` · one-year Z-score ${vol.zScore.toFixed(1)}` : ''} · IBKR daily history${vol.asOf ? ` to ${day(vol.asOf)}` : ''}` : undefined)}
      {volume !== undefined && line('Volume', VOLUME_WINDOWS, volume, volume ? `${symbol} traded ${volume.volume.toLocaleString('en-US')} shares on ${day(volume.date)}, against the prior session and its 15-, 30- and 90-day averages · red is below, green above` : undefined)}
    </tbody>
  </table>;
}

/** A call or put's ask and break-even; the bid, its distance and what one contract can lose are on hover. */
function SideCells({ term, side }) {
  const title = side ? [`Bid ${isNum(side.bid) ? fixed(side.bid) : 'N/A'}`,
    isNum(side.breakEvenPct) ? `break-even ${Math.abs(side.breakEvenPct).toFixed(1)}% ${side.breakEvenPct < 0 ? 'below' : 'above'} the price` : null,
    isNum(side.premium) ? `${dollars(side.premium)} at risk per contract` : null,
    side.dataType === 'closing' ? 'the last session’s closing quote' : side.dataType && side.dataType !== 'live' ? `IBKR ${side.dataType.replace('_', ' ')} quote` : null].filter(Boolean).join(' · ') : term.reason || undefined;
  return <><td title={title}>{isNum(side?.ask) ? fixed(side.ask) : NA}</td>
    <td title={title}>{isNum(side?.breakEven) ? fixed(side.breakEven) : NA}</td></>;
}

/**
 * The stock's next report, as a line in its own place among the expiries: every one below it is priced with the report
 * inside. Funds have none, and reviews saved before 2027 never carried it.
 */
function EarningsLine({ earnings }) {
  const title = earnings.date ? `${earnings.source || 'Yahoo Finance'}${earnings.asOf ? `, read ${when(earnings.asOf)} PT` : ''}. ${earnings.estimated ? 'Not confirmed by the company yet. ' : ''}Expiries below this line are priced with the report inside them` : earnings.reason;
  return <tr className="is-subject"><td colSpan={7} title={title}>Earnings {earnings.date ? earningsWhen(earnings) : NA}</td></tr>;
}

function Contracts({ row }) {
  // After hours the quotes are the last session's closing ones; the headings say so.
  const closing = row.option.terms.some(term => [term.call, term.put].some(side => side?.dataType === 'closing'));
  const { earnings } = row;
  const reportsBefore = earnings ? row.option.terms.find(term => reportsBeforeExpiry(earnings, term.expiry)) : null;
  return <table className="analyst-options__table" aria-label={`${row.symbol} options`}>
    <colgroup>{[22.5, 12.5, 12, 11.5, 15, 11.5, 15].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
    <thead>
      <tr>{['Expiry', 'Strike', 'vs RVOL'].map(name => <th key={name} scope="col" rowSpan={2}>{name}</th>)}
        {['Call', 'Put'].map(side => <th key={side} scope="colgroup" colSpan={2}>{side}{closing && <span className="analyst-options__muted"> close</span>}</th>)}</tr>
      <tr>{['Call', 'Put'].flatMap(side => [<th key={`${side} ask`} scope="col" aria-label={`${side} ask`}>Ask</th>,
        <th key={`${side} be`} scope="col" aria-label={`${side} break-even`} title="Break-even at expiry">B/E</th>])}</tr>
    </thead>
    <tbody>{row.option.terms.map((term) => {
      const horizon = `${term.label}${term.horizon ? ` (${term.horizon})` : ''}`;
      const iv = [term.call?.impliedVol, term.put?.impliedVol].find(isNum);
      return <React.Fragment key={term.id}>{term === reportsBefore && <EarningsLine earnings={earnings} />}<tr>
        <td title={term.expiry ? `${horizon}${term.monthly ? ' · monthly expiry' : ''}` : `${horizon}: ${term.reason || 'no listed expiry'}`}>
          {term.expiry ? <>{day(term.expiry)} <span className="analyst-options__muted">{term.daysToExpiry}d</span></> : <span className="analyst-options__na">{term.label}</span>}</td>
        <td>{isNum(term.strike) ? Number(term.strike) : NA}</td>
        <td title={isNum(term.realizedVol) ? `Implied ${percent(iv)} against ${percent(term.realizedVol)} realized over the last ${term.realizedDays} trading days` : undefined}>{premium(term.premiumPct)}</td>
        <SideCells term={term} side={term.call} /><SideCells term={term} side={term.put} />
      </tr></React.Fragment>;
    })}{earnings && !reportsBefore && <EarningsLine earnings={earnings} />}</tbody>
  </table>;
}

const priced = value => (isNum(value) ? fixed(value) : NA);

/** Which side the market pays up for, about one implied move out, and the put at the price against a put spread. */
function PutSpread({ row }) {
  const terms = row.option.terms.filter(term => term.skew);
  if (!terms.length) return null;
  return <table className="analyst-options__table analyst-options__spread" aria-label={`${row.symbol} skew and put spread`}>
    <colgroup>{[16, 17, 13, 12, 15, 12, 15].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
    <thead>
      <tr><th scope="col" rowSpan={2}>Expiry</th>
        <th scope="col" rowSpan={2} title="Implied volatility of the put about one implied move below the price against the call as far above it, in volatility points">Skew</th>
        <th scope="colgroup" colSpan={5} title="Buy the put at the price at its ask, sell the lower put at its bid">Put spread</th></tr>
      <tr>{[['Sell', 'Strike of the put sold'], ['Cost', 'The ask paid less the bid received, per share'], ['B/E', 'Break-even at expiry'],
        ['Max', 'The most the spread can gain at expiry, per share'], ['Put <', 'Below this price at expiry the put alone makes more than the spread']]
        .map(([name, title]) => <th key={name} scope="col" title={title}>{name}</th>)}</tr>
    </thead>
    <tbody>{terms.map(({ id, label, expiry, reason, skew, putSpread, put, wingsReason }) => {
      const missing = wingsReason || reason || undefined;
      const compared = putSpread ? [`Put alone ${fixed(put.ask)}, break-even ${fixed(put.breakEven)}`,
        `selling the ${Number(putSpread.soldStrike)} put pays back ${putSpread.savedPct}% of it`,
        isNum(putSpread.breakEvenPct) ? `spread break-even ${Math.abs(putSpread.breakEvenPct).toFixed(1)}% ${putSpread.breakEvenPct < 0 ? 'below' : 'above'} the price` : null,
        `${dollars(putSpread.cost * 100)} at risk per spread`].filter(Boolean).join(' · ') : missing || 'No two-sided price for the spread';
      return <tr key={id}>
        <td>{expiry ? day(expiry) : <span className="analyst-options__na">{label}</span>}</td>
        <td title={isNum(skew.points) ? `${Number(skew.putStrike)} put ${percent(skew.putVol)} against ${Number(skew.callStrike)} call ${percent(skew.callVol)}` : missing}>
          {!isNum(skew.points) ? NA : skew.points === 0 ? 'Even' : `${skew.points > 0 ? 'Puts' : 'Calls'} ${Math.abs(skew.points).toFixed(1)}`}</td>
        <td title={compared}>{putSpread ? Number(putSpread.soldStrike) : NA}</td>
        {['cost', 'breakEven', 'maxGain', 'putBetterBelow'].map(key => <td key={key} title={compared}>{priced(putSpread?.[key])}</td>)}
      </tr>;
    })}</tbody>
  </table>;
}

function Card({ row, single, marketDate }) {
  const vol = isNum(row.volatility?.premiumPct) ? row.volatility : null;
  const quoted = row.option.terms.map(term => term.call?.asOf || term.put?.asOf).find(Boolean) || row.tradable.asOf;
  const prime = primeSetup(row, single, marketDate);
  return <section className={`analyst-options__card${prime ? ' is-prime' : ''}`} aria-label={row.symbol}>
    <header className={['analyst-options__part analyst-options__head', stance(row, single, marketDate)].filter(Boolean).join(' ')}
      title={[READ[vol?.read] || 'No IVOL reading', row.tradable.basis === 'close' ? 'last close: IBKR sent no trade or usable quote' : null, when(quoted) ? `${row.tradable.basis === 'quote' && quoted === row.tradable.asOf ? `Price from ${row.tradable.source || 'the dashboard'}, not IBKR:` : 'IBKR'} ${when(quoted)} PT` : null,
        prime ? `Prime ${prime}: Trade and Trend ${prime === 'long' ? 'bullish, bottom' : 'bearish, top'} third of the range, volume under its 30-day average` : null].filter(Boolean).join(' · ')}>
      <span className="analyst-options__ticker">{row.symbol}</span>
    </header>
    <Research row={row} single={single} marketDate={marketDate} />{!single && <Link row={row} />}<Readings symbol={row.symbol} vol={vol} volume={row.volume} /><Contracts row={row} /><PutSpread row={row} />
  </section>;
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

/** A card needs a range printed for the review's own session (user-specified 2026-12-16), on the security or on what it follows. */
const hasRange = (row, marketDate) => [row.own, row.underlying].some(read => read && read.date === marketDate);

export default function AnalystOptionsReview({ board, messageId }) {
  // Since version 3 every name carries Hedgeye's own range, and the account's options dock beside the window.
  const single = board.version >= 3;
  const shown = single ? board.rows.filter(row => hasRange(row, board.marketDate)) : board.rows;
  return <article data-message-id={messageId} className="analyst-options" aria-label="Options Review">
    {board.sections.map((section) => {
      const rows = shown.filter(row => row.section === section.id);
      if (!rows.length) return null;
      return <section key={section.id} aria-label={section.label}>
        <h2>{section.label}</h2>
        <div className="analyst-options__cards">{rows.map(row => <Card key={row.symbol} row={row} single={single} marketDate={board.marketDate} />)}</div>
        {board.example && rows.some(row => row.symbol === board.example.symbol) && <Example example={board.example} asOf={board.optionsAsOf || board.asOf} />}
      </section>;
    })}
    {single && !shown.length && <p className="analyst-options__muted">No Risk Ranges for {day(board.marketDate) || 'this session'} yet.</p>}
    {single && <div className="analyst-prediction-report"><AnalystOptionsBook book={board.book} /></div>}
  </article>;
}
