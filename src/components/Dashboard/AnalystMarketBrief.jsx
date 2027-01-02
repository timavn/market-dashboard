import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, RefreshCw, X } from 'lucide-react';
import CATALOG from '../../constants/marketBriefCatalog.json';
import { analystWorkspaceApi as api } from '../../services/analyst/analystClient';
import AnalystSpinner from './AnalystSpinner';
import AnalystSourcePanel from './AnalystSourcePanel';
import AnalystSourceEmail from './AnalystSourceEmail';
import AnalystSourceExcerpt from './AnalystSourceExcerpt';
import AnalystMarketBriefReport from './AnalystMarketBriefReport';
import { Breadth, Change, Correlations, Gauges, Na, Nowcast, RowChange, Sheet, pacificTime, priceText, shortDate } from './AnalystMarketBriefTables';
import ExposureTree from './ExposureTree';
import './AnalystMarketBrief.css';

const SECTIONS = CATALOG.sections;
const ALL = SECTIONS.map(section => section.id);
// The Tree closes the sheet, after the market sections (user-specified 2027-01-01). It is the live book, not a
// generated section: the strip shows at once and the whole tree opens under it.
const TREE = 'tree';
const MODULES = [...ALL, TREE];
let treeOpen = false;
// The sheet is drawn for this width and scales down with a narrower window, so no cell is cut off.
const DRAWN_WIDTH = 1080;
// The last brief generated, for as long as the page is open: reopening shows it while a new one is generated.
let kept = null;
export const forgetMarketBrief = () => { kept = null; };

const excerptKey = line => `${line.product}|${line.markets.join()}|${line.text}`;
/** The new sections over the ones shown; a line the section did not have before is marked new. */
export function mergeBrief(current, next) {
  const before = current?.marketDate === next.marketDate ? current : null;
  const sections = { ...before?.sections };
  for (const [id, section] of Object.entries(next.sections)) {
    const seen = before?.sections[id] && new Set(before.sections[id].excerpts.map(excerptKey));
    sections[id] = { ...section, products: next.products, excerpts: section.excerpts.map(line => ({ ...line, isNew: Boolean(seen) && !seen.has(excerptKey(line)) })) };
  }
  return { marketDate: next.marketDate, products: next.products, sections };
}

function useMarketBrief() {
  const [brief, setBrief] = useState(kept);
  const [busy, setBusy] = useState({});
  const [failed, setFailed] = useState({});
  const latest = useRef({});
  const refresh = useCallback(async ids => {
    const token = {};
    const since = new Date().toISOString();
    const mark = value => current => ({ ...current, ...Object.fromEntries(ids.filter(id => latest.current[id] === token).map(id => [id, value])) });
    ids.forEach(id => { latest.current[id] = token; });
    setBusy(mark(since));
    setFailed(mark(false));
    try {
      const next = await api.request(`/brief?sections=${ids.join(',')}`);
      // A section asked for again since then takes the later answer.
      const sections = Object.fromEntries(Object.entries(next.sections).filter(([id]) => latest.current[id] === token));
      kept = mergeBrief(kept, { ...next, sections });
      setBrief(kept);
    } catch {
      setFailed(mark(true));
    }
    setBusy(mark(null));
  }, []);
  useEffect(() => { refresh(ALL); }, [refresh]);
  return { brief, busy, failed, refresh };
}

const rowOf = (section, id) => section?.groups?.flatMap(group => group.rows).find(row => row.id === id);
function Headline({ headline, section }) {
  if (!section) return null;
  if (headline.signal) return <>{headline.label} <b>{section.report?.signals.find(signal => signal.id === headline.signal)?.value || <Na />}</b></>;
  if (headline.gauge) {
    const gauge = section.gauges?.find(item => item.key === headline.gauge);
    return <>{headline.label} <b>{Number.isFinite(gauge?.level) ? gauge.level.toFixed(2) : <Na />}</b> <Change value={gauge?.changes.d1} suffix="%" /></>;
  }
  const row = rowOf(section, headline.row);
  return <>{headline.label} <b>{priceText(row) ?? <Na />}</b> {row && <RowChange row={row} value={row.changes.d1} suffix />}</>;
}

const PRODUCT_STATUS = { missing: 'Not out', unread: 'Unavailable' };
function Contents({ brief, busy, active, onGo, onRefresh, tree }) {
  const running = ALL.map(id => busy[id]).filter(Boolean);
  return <nav className="market-brief__rail" aria-label="Contents">
    <div className="market-brief__rail-head"><h3>Contents</h3>{running.length === ALL.length
      ? <AnalystSpinner size={11} elapsed since={running[0]} label="Refreshing every section" />
      : <button type="button" onClick={onRefresh}>Refresh all</button>}</div>
    {SECTIONS.map(section => <button key={section.id} type="button" className={`market-brief__link${active === section.id ? ' is-active' : ''}`}
      aria-current={active === section.id || undefined} onClick={() => onGo(section.id)}>
      <span>{section.label}</span><small><Headline headline={section.headline} section={brief?.sections[section.id]} /></small></button>)}
    {tree && <button type="button" className={`market-brief__link${active === TREE ? ' is-active' : ''}`} aria-current={active === TREE || undefined} onClick={() => onGo(TREE)}>
      <span>Tree</span><small>Where the book is long and short</small></button>}
    {brief && <div className="market-brief__products"><h3>Products today</h3>{brief.products.map(product =>
      <div key={product.id} className={product.status === 'out' ? undefined : 'is-waiting'}><span>{product.label}</span><span>{PRODUCT_STATUS[product.status] || pacificTime(product.time) || 'Out'}</span></div>)}</div>}
  </nav>;
}

function Excerpts({ section, open, onSource }) {
  const waiting = section.products.filter(product => product.status === 'missing');
  const unread = section.products.some(product => product.status === 'unread');
  const groups = [];
  for (const line of section.excerpts) {
    const group = groups.find(item => item[0].product === line.product);
    if (group) group.push(line); else groups.push([line]);
  }
  return <table className="market-brief__excerpts" aria-label={`${section.label}: from today's products`}>
    <colgroup><col style={{ width: '15%' }} /><col style={{ width: '14%' }} /><col /><col style={{ width: '6%' }} /></colgroup>
    <thead><tr><th scope="col">Product</th><th scope="col">Market</th><th scope="col">Context</th><th aria-label="Source" /></tr></thead>
    <tbody>{groups.map(lines => lines.map((line, index) => {
      const key = `${section.id}-${excerptKey(line)}`;
      return <tr key={key} className={index ? undefined : 'is-first'}>
        {!index && <th scope="rowgroup" rowSpan={lines.length}>{line.label} <span>{pacificTime(line.time)}</span></th>}
        <td className="is-market">{line.markets.join(', ')}</td>
        <td>{line.isNew && <span className="market-brief__new">New</span>}{line.text}</td>
        <td className="is-source">{line.messageId && <button type="button" aria-expanded={open === key} onClick={() => onSource(key, line)}>Source</button>}</td></tr>;
    }))}
      {!groups.length && <tr className="is-first is-waiting"><td colSpan={4}>{unread ? 'Products unavailable' : 'Not mentioned'}</td></tr>}
      {waiting.length > 0 && <tr className="is-first is-waiting"><td>Not out at {pacificTime(section.generatedAt)}</td><td colSpan={3}>{waiting.map(product => product.label).join(', ')}</td></tr>}
    </tbody></table>;
}

function Body({ section }) {
  return <>
    {section.breadth && <Breadth breadth={section.breadth} />}
    {section.gauges && <Gauges gauges={section.gauges} />}
    {section.groups.length > 0 && <Sheet groups={section.groups} label={section.label} />}
    {section.nowcast && <Nowcast nowcast={section.nowcast} />}
    {section.correlations && <Correlations correlations={section.correlations} />}
    {'report' in section && <AnalystMarketBriefReport report={section.report} />}
  </>;
}

/** The Brief: the market day in one scroll, a sheet per section with what each Hedgeye product says about it underneath. */
// Inside the Analyst the header leads back to it (onBack); opened from the dock it closes its own window (onClose).
export default function AnalystMarketBrief({ onBack, onClose, portfolioData }) {
  const { brief, busy, failed, refresh } = useMarketBrief();
  const [active, setActive] = useState(ALL[0]);
  const [source, setSource] = useState(null);
  const [frame, setFrame] = useState(null);
  const [scroller, setScroller] = useState(null);
  const [scale, setScale] = useState(1);
  const [expanded, setExpanded] = useState(treeOpen);
  const toggleTree = () => setExpanded(open => { treeOpen = !open; return treeOpen; });
  const modules = useRef({});
  useLayoutEffect(() => {
    if (!frame || typeof ResizeObserver !== 'function') return undefined;
    const fit = () => setScale(Math.max(0.5, Math.min(1, frame.clientWidth / DRAWN_WIDTH)));
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(frame);
    return () => resized.disconnect();
  }, [frame]);
  const offset = id => (modules.current[id].getBoundingClientRect().top - scroller.getBoundingClientRect().top) / scale;
  const follow = () => setActive([...MODULES].reverse().find(id => modules.current[id] && offset(id) <= 60) || ALL[0]);
  const go = id => { scroller.scrollTop += offset(id); setActive(id); };
  const toggleSource = (key, line) => setSource(current => (current?.key === key ? null : { key, line }));
  const date = brief?.marketDate;
  return <div className="market-brief" ref={setFrame}>
    <header className={onClose ? 'market-brief__bar' : 'analyst-chat-header'}>
      {!onClose && <button type="button" className="analyst-chat-back" aria-label="Back to The Analyst" onClick={onBack}><ArrowLeft size={14} /><span>The Analyst</span></button>}
      <span className={onClose ? 'market-brief__title' : 'analyst-chat-title'}>The Brief</span>
      {date && <time dateTime={date}>{new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' })}</time>}
      {onClose && <button type="button" className="market-brief__close" aria-label="Close The Brief" onClick={onClose}><X size={14} /></button>}
    </header>
    <div className="market-brief__main" style={scale < 1 ? { zoom: scale } : undefined}>
      <Contents brief={brief} busy={busy} active={active} onGo={go} onRefresh={() => refresh(ALL)} tree={Boolean(portfolioData)} />
      <div className="market-brief__scroll" ref={setScroller} onScroll={follow}>
        {SECTIONS.map(({ id, label }) => {
          const section = brief?.sections[id];
          const report = section?.report;
          return <section key={id} ref={node => { modules.current[id] = node; }} className="market-brief__module" aria-label={label}>
            <header><h2>{label}</h2>
              {report && report.date !== date && <span className="market-brief__stamp">Report of {shortDate(report.date)}</span>}
              {failed[id] ? <span className="market-brief__stamp is-down" role="alert">{section ? `Refresh failed, as of ${pacificTime(section.generatedAt)} PT` : 'Unavailable'}</span>
                : section && <span className="market-brief__stamp">{pacificTime(section.generatedAt)} PT</span>}
              {busy[id] ? <AnalystSpinner size={12} elapsed since={busy[id]} label={`Refreshing ${label}`} />
                : <button type="button" className="market-brief__refresh" aria-label={`Refresh ${label}`} onClick={() => refresh([id])}><RefreshCw size={10} aria-hidden="true" />Refresh</button>}
            </header>
            {section && <><Body section={section} /><Excerpts section={section} open={source?.key} onSource={toggleSource} /></>}
          </section>;
        })}
        {portfolioData && <section ref={node => { modules.current[TREE] = node; }} className="market-brief__module market-brief__tree" aria-label="Tree">
          <header><h2>Tree</h2>
            <button type="button" className="market-brief__refresh" aria-expanded={expanded} onClick={toggleTree}>
              {expanded ? <ChevronDown size={10} aria-hidden="true" /> : <ChevronRight size={10} aria-hidden="true" />}{expanded ? 'Hide tree' : 'Show tree'}</button>
          </header>
          <ExposureTree portfolioData={portfolioData} embedded summary={!expanded} />
        </section>}
      </div>
    </div>
    {source && <AnalystSourcePanel host={frame?.closest('.analyst-panel') || document.body} reading={scroller} title={source.line.label} onClose={() => setSource(null)}
      meta={[source.line.markets.join(', '), pacificTime(source.line.time) && `${pacificTime(source.line.time)} PT`].filter(Boolean).join(' · ')}>
      <AnalystSourceEmail key={source.key} messageId={source.line.messageId} quote={source.line.quote} title={source.line.label} excerpt={source.line.text}
        fallback={<AnalystSourceExcerpt excerpt={source.line.text} />} />
    </AnalystSourcePanel>}
  </div>;
}
