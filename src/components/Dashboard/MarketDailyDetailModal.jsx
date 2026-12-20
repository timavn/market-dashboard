import React, { useId, useLayoutEffect, useMemo, useState } from 'react';
import useMarketCardNote from '../../hooks/useMarketCardNote';
import { createPortal } from 'react-dom';
import { buildMarketDailyDetail, formatMarketDailyTime } from '../../utils/marketDailyNarrative';
import AnalystSemanticText from './AnalystSemanticText';
import AnalystSpinner from './AnalystSpinner';
import DelayedDataMarker from './DelayedDataMarker';
import { PortfolioReviewCompanyNamesContext, PortfolioReviewTextContext } from './PortfolioReviewTextContext';
import './workspace/DashboardWorkspaceWindow.css';
import './MarketDailyDetailModal.css';

const dateLabel = formatMarketDailyTime;
const indexHeading = detail => ['breadth', 'leadership', 'movers'].includes(detail.id);
const detailHeading = detail => `${detail.title}${indexHeading(detail) ? ' · S&P 500' : ''}`;
const detailSubtitle = detail => indexHeading(detail) ? '' : detail.subtitle;
const MarketDailyTimestamp = ({ detail }) => {
  const delayed = !['LIVE', 'UNAVAILABLE'].includes(detail.status);
  return <span className="market-daily-detail__timestamp">{delayed
    ? <DelayedDataMarker status="delayed" updatedAt={detail.asOf} marketSessionDate={detail.marketDate}
      popoverLabel={`Updated ${dateLabel(detail.asOf) || 'time unavailable'}`} />
    : detail.status}</span>;
};

function MarketDailyTable({ detail, group }) {
  const layout = group.layout || 'metrics';
  const columns = layout === 'columns';
  const securities = layout === 'securities';
  const comparison = layout === 'comparison';
  // Hovering a row pops up that metric's definition at once, and nothing else: status and time are on the D marker.
  const [hovered, setHovered] = useState(null);
  const definitionOf = row => String(row.definition || '').split('\n')[0].trim();
  const definitionFor = row => group.explained && definitionOf(row) ? {
    onMouseEnter: event => setHovered({ id: row.id, text: definitionOf(row), rect: event.currentTarget.getBoundingClientRect() }),
    onMouseLeave: () => setHovered(current => current?.id === row.id ? null : current),
  } : {};
  return <><table className={`market-daily-detail__table--${layout}`} aria-label={group.title}>
    {(layout !== 'metrics' || group.explained) && <caption>{group.title}</caption>}
    {securities && <thead><tr><th scope="col">Ticker</th><th scope="col" className="market-daily-detail__security">Security</th><th scope="col" className="market-daily-detail__value">{group.valueLabel}</th></tr></thead>}
    {columns && <thead><tr>{group.columns.map((heading, index) => <th key={heading} scope="col" className={index ? 'market-daily-detail__value' : undefined}>{heading}</th>)}</tr></thead>}
    {comparison && <thead><tr><th scope="col">Comparison</th><th scope="col" className="market-daily-detail__leg">First ETF</th><th scope="col" className="market-daily-detail__leg">Second ETF</th><th scope="col" className="market-daily-detail__value">Spread</th></tr></thead>}
    <tbody>{group.rows.map(row => <tr key={row.id} title={group.explained ? undefined : row.detail} {...definitionFor(row)}>
      <th scope="row">{securities ? row.ticker || '—' : row.label}{columns && row.note ? <span className="market-daily-detail__row-note">{row.note}</span> : null}</th>
      {securities && <td className="market-daily-detail__security" title={group.explained ? undefined : [row.ticker, row.name].filter(Boolean).join(' · ')}>{row.name || '—'}</td>}
      {comparison && row.legs.map((leg, index) => <td key={index} className="market-daily-detail__leg" title={group.explained ? undefined : [leg.name, leg.detail].filter(Boolean).join('\n')}>
        <span>{leg.ticker}</span>{' '}<span className={`is-${leg.tone}`}>{leg.value}</span>
      </td>)}
      {columns ? row.cells.map((item, index) => <td key={index} className={`market-daily-detail__value is-${item.tone}`}>{item.text}</td>)
      : <td className={`market-daily-detail__value is-${row.tone || 'neutral'}`}>
        {row.valueParts?.length ? row.valueParts.map((part, index) => <span key={index} className={`is-${part.tone || 'neutral'}`}>{part.text}</span>) : row.value}
      </td>}
    </tr>)}</tbody>
  </table>
  {hovered && createPortal(<div role="tooltip" className="market-daily-detail__definition"
    style={{ left: hovered.rect.left, top: hovered.rect.bottom, width: hovered.rect.width }}>{hovered.text}</div>, document.body)}</>;
}

const SIGNED_FIGURE = /(?<![\w.])[+−-]\d[\d,]*(?:\.\d+)?(?:%|\u00a0?pp\b| pp\b)/g;

// The dashboard's color coding for prose: signed returns and spreads green or red as in the
// tables, and (through AnalystSemanticText) blue tickers and security names plus direction words.
function ExplanationText({ children }) {
  const text = String(children || '');
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(SIGNED_FIGURE)) {
    const value = Number(match[0].replace('−', '-').replace(/[^\d.+-]/g, ''));
    if (!value) continue;
    if (match.index > cursor) parts.push(<AnalystSemanticText key={cursor}>{text.slice(cursor, match.index)}</AnalystSemanticText>);
    parts.push(<span key={`figure-${match.index}`} className={value > 0 ? 'is-positive' : 'is-negative'}>{match[0]}</span>);
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(<AnalystSemanticText key={cursor}>{text.slice(cursor)}</AnalystSemanticText>);
  return <>{parts}</>;
}

// One block per window: the Analyst's reading of all its metrics. Status and time stay on the header's D marker.
function MarketDailyExplanation({ detail, analyst }) {
  // A failed provider clears the readings, so nothing written from them may stay either.
  const available = detail.status !== 'UNAVAILABLE';
  const ready = available && analyst.status === 'ready' && analyst.notes?.happening && analyst.notes?.matters;
  const loading = available && analyst.status === 'loading';
  const stale = ready && analyst.asOf && analyst.asOf !== detail.asOf ? ` Written from the ${dateLabel(analyst.asOf)} reading.` : '';
  // This window's own securities are the identities shown in blue.
  const securities = detail.groups.flatMap(group => group.rows.flatMap(row => [row, ...(row.legs || [])]));
  const tickers = new Set(securities.flatMap(row => String(row.ticker || '').split(' / ')).filter(ticker => /^[A-Z][A-Z0-9.]*$/.test(ticker)));
  const names = new Set(securities.map(row => row.name).filter(Boolean));
  const failed = available && !loading && !ready && analyst.status !== 'idle';
  // Only the Analyst's words appear here: a ring while it reads, never a code-written stand-in.
  return <PortfolioReviewTextContext.Provider value={tickers}><PortfolioReviewCompanyNamesContext.Provider value={names}><div className="market-daily-detail__explanation">
    {loading && <p className="market-daily-detail__explanation-wait"><AnalystSpinner size={12} elapsed since={analyst.startedAt} label="The Analyst is reading this window" /></p>}
    {failed && <p className="market-daily-detail__explanation-wait">Analyst explanation unavailable.</p>}
    {ready && <><h3>What’s happening</h3><p><ExplanationText>{analyst.notes.happening}</ExplanationText></p>
      <h3>Why it matters</h3><p><ExplanationText>{analyst.notes.matters}</ExplanationText>{stale}</p></>}
  </div></PortfolioReviewCompanyNamesContext.Provider></PortfolioReviewTextContext.Provider>;
}

function MarketDailyDetailContent({ detail }) {
  const analyst = useMarketCardNote({ enabled: true, detail });
  // Tables, then the Analyst's explanation: no per-security research lines and no footer.
  return <section className={`market-daily-detail__section market-daily-detail--${detail.id}`} aria-label={detail.title}>
    {detail.groups.map(group => <section className="market-daily-detail__group" key={group.id} aria-label={group.title}>
      <MarketDailyTable detail={detail} group={group} />
    </section>)}
    <MarketDailyExplanation detail={detail} analyst={analyst} />
  </section>;
}

const renderedBorderWidth = (element, side) => {
  if (!element) return 0;
  const style = window.getComputedStyle(element);
  const borderWidth = parseFloat(style[side]) || 0;
  const layoutWidth = parseFloat(style.width) || element.offsetWidth;
  const scale = layoutWidth > 0 ? element.getBoundingClientRect().width / layoutWidth : 1;
  return borderWidth * scale;
};

export const getMarketDailyExpansionPosition = anchor => {
  const rect = anchor?.getBoundingClientRect();
  if (!rect) return null;
  // A shared divider belongs to the next card; include its rendered border so
  // the expansion's right rule lines up even when the dashboard is scaled.
  const nextPanel = anchor.nextElementSibling?.matches('.market-daily-strip__panel')
    ? anchor.nextElementSibling : null;
  const rightDivider = renderedBorderWidth(nextPanel || anchor.closest('.efr-topbar'),
    nextPanel ? 'borderLeftWidth' : 'borderRightWidth');
  const width = Math.max(0, Math.min(rect.width + rightDivider, window.innerWidth - 16));
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  // Open directly under the card's header band, over its four compact rows: the window repeats
  // those readings, and the extra height saves scrolling inside it.
  const heading = anchor.querySelector?.('.market-daily-strip__heading')?.getBoundingClientRect();
  const top = heading?.height > 0 ? heading.bottom : rect.bottom;
  const dock = document.querySelector('.dashboard-bottom-navigation')?.getBoundingClientRect();
  const bottom = dock?.top > top ? dock.top - 2 : window.innerHeight - 66;
  // Every window is the same full height, down to just above the dock, even when its content is shorter.
  const height = Math.max(0, bottom - top);
  return { left, top, width, height, maxHeight: height };
};

const POSITION_KEYS = ['left', 'top', 'width', 'height', 'maxHeight'];

export default function MarketDailyDetailModal({ id, section, snapshot, rotationSnapshot, macroSnapshot, anchor }) {
  // Rebuilt when a reading changes, or the minute does (ages are judged against the clock); not on every render.
  const minute = Math.floor(Date.now() / 60_000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const detail = useMemo(() => buildMarketDailyDetail(section, snapshot, rotationSnapshot, Date.now(), macroSnapshot), [section, snapshot, rotationSnapshot, macroSnapshot, minute]);
  const title = detailHeading(detail);
  const subtitle = detailSubtitle(detail);
  const titleId = useId();
  const [position, setPosition] = useState(() => getMarketDailyExpansionPosition(anchor));

  useLayoutEffect(() => {
    // The same place is the same state: a scroll that moves nothing renders nothing.
    const reposition = () => setPosition(current => {
      const next = getMarketDailyExpansionPosition(anchor);
      return current && next && POSITION_KEYS.every(key => current[key] === next[key]) ? current : next;
    });
    // Only a scroller that holds the card can move it; a window scrolling its own list cannot.
    const onScroll = event => { if (!anchor || event.target === document || event.target?.contains?.(anchor)) reposition(); };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', onScroll, true);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;
    if (anchor) observer?.observe(anchor);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', onScroll, true);
      observer?.disconnect();
    };
  }, [anchor]);

  return createPortal(
      <section id={id} className={`market-daily-detail market-daily-detail--expanded market-daily-detail--${section}`} style={position || { visibility: 'hidden' }} role="dialog" aria-modal="false" aria-labelledby={titleId}>
        <header className="market-daily-detail__header">
          <div className="market-daily-detail__heading"><h2 id={titleId}>{title}</h2>{subtitle && <p className="market-daily-detail__subtitle">{subtitle}</p>}</div>
          <MarketDailyTimestamp detail={detail} />
        </header>
        <div className="market-daily-detail__body">
          <MarketDailyDetailContent detail={detail} />
        </div>
      </section>
    , document.body,
  );
}
