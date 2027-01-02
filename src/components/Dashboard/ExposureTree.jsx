import React, { useMemo } from 'react';
import LoadingIndicator from '../common/LoadingIndicator';
import { useSurfaceActivity } from '../common/PersistentSurface';
import useOptionUnderlyings from '../../hooks/useOptionUnderlyings';
import useSecurityRisk from '../../hooks/useSecurityRisk';
import { buildExposureTree, exposureSummary, heldSymbols, optionUnderlyings } from '../../utils/exposureTree';
import './ExposureTree.css';

// The dock's Tree window: the live book as region, asset class, group and holding, each in % of net liquidation value.
// The tree itself is built in src/utils/exposureTree.js from src/constants/exposureTree.json.

const ROWS_PER_COLUMN = 30;
const COLUMN_EM = 15.4;
const REGION_GAP_EM = 1.4;
const ROW_EM = 1.9;
const GROUP_GAP_EM = 0.8;
const HEAD_EM = 23;

const size = (value) => Math.abs(value).toFixed(1);
const isZero = (value) => Math.abs(value) < 0.05;
const signed = (value) => (isZero(value) ? '0' : `${value > 0 ? '+' : '−'}${size(value)}`);
const tone = (value) => (isZero(value) ? 'is-zero' : value > 0 ? 'is-long' : 'is-short');
const pacificTime = (value) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value)).map(({ type, value: text }) => [type, text]));
  return `${parts.month} ${parts.day} ${parts.hour}:${parts.minute} PT`;
};

const BETA_NOTE = 'Each line × its one-year daily beta to SPY; an option by its underlying\'s. A long with a negative beta counts on the short side.';
const list = (entries, text) => entries.map((entry) => `${entry.label} ${entry.weight.toFixed(1)}% (${text(entry)})`).join('\n');

/** Short to the left of zero and long to the right, on the scale both bars share, then the net. */
function Bar({ label, totals, scale, title }) {
  const width = (value) => `${(value / (scale.short + scale.long)) * 100}%`;
  return <div className="exposure-tree__bar" title={title}>
    <span>{label}</span>
    <i className="is-short">{size(totals.short)}</i>
    <span className="exposure-tree__track" style={{ '--zero': width(scale.short) }} aria-hidden="true">
      <span className="is-short" style={{ width: width(totals.short) }} /><span className="is-long" style={{ width: width(totals.long) }} />
    </span>
    <i className="is-long">{size(totals.long)}</i>
    <span>Net <b className={tone(totals.net)}>{signed(totals.net)}</b></span>
  </div>;
}

export function ExposureStrip({ tree, risk }) {
  const { gross, beta, sizes } = exposureSummary(tree, risk);
  const scale = { short: Math.max(tree.short, beta?.short || 0), long: Math.max(tree.long, beta?.long || 0) };
  return <div className="exposure-tree__strip">
    <span>Gross <b>{size(gross)}</b></span>
    <Bar label="% of NLV" totals={tree} scale={scale} />
    {beta ? <Bar label="× beta" totals={beta} scale={scale} title={BETA_NOTE} />
      : <div className="exposure-tree__bar"><span>× beta</span>{risk ? <span className="exposure-tree__muted">Unavailable</span>
        : <LoadingIndicator label="Loading beta and sizing" size="sm" />}</div>}
    {beta?.missing.length > 0 && <span className="exposure-tree__muted" title={beta.missing.join('\n')}>{beta.missing.length} without beta, not counted</span>}
    {risk && <span className="exposure-tree__sizes">Sizes {sizes ? <>
      <b className="is-over" title={list(sizes.over, (entry) => `MAX ${entry.limit}%`)}>{sizes.over.length} over MAX</b>
      <span title={list(sizes.within, (entry) => `${entry.min}–${entry.max}%`)}>{sizes.within.length} in band</span>
      <b className="is-under" title={list(sizes.under, (entry) => `MIN ${entry.limit}%`)}>{sizes.under.length} under MIN</b>
      {sizes.unsized.length > 0 && <span className="exposure-tree__muted" title={sizes.unsized.join('\n')}>{sizes.unsized.length} not sized</span>}
    </> : <span className="exposure-tree__muted">Unavailable</span>}</span>}
  </div>;
}

const rowsOf = (group) => 1 + group.lines.length;
/** An asset class taller than a column is cut, in order, into as many columns of about the same height as it needs. */
export function columnsOf(groups) {
  const rows = groups.reduce((sum, group) => sum + rowsOf(group), 0);
  const count = Math.max(1, Math.ceil(rows / ROWS_PER_COLUMN));
  const columns = Array.from({ length: count }, () => []);
  let passed = 0;
  for (const group of groups) {
    columns[Math.min(count - 1, Math.floor(((passed + rowsOf(group) / 2) / rows) * count))].push(group);
    passed += rowsOf(group);
  }
  return columns.filter((column) => column.length);
}

function Box({ node, root = false }) {
  return <div className={`exposure-tree__box${root ? ' is-root' : ''}`}>
    <strong>{node.label}</strong>
    <b className={tone(node.net)}>{signed(node.net)}</b>
    {(!isZero(node.long) || !isZero(node.short)) && <span>
      {!isZero(node.long) && <i className="is-long">{size(node.long)}</i>}
      {!isZero(node.short) && <i className="is-short">{size(node.short)}</i>}
    </span>}
  </div>;
}

function Line({ line }) {
  const value = line.empty ? '0' : line.pct === null ? '–' : `${line.estimated ? '≈' : ''}${line.pct < 0 ? '−' : ''}${size(line.pct)}`;
  const side = line.empty || line.pct === null ? 'is-empty' : line.pct < 0 ? 'is-short' : 'is-long';
  return <li className={`exposure-tree__line ${side}`} title={line.details.join('\n') || undefined}
    style={side === 'is-empty' ? undefined : { '--tint': `${Math.round(Math.min(0.07 + Math.abs(line.pct) / 120, 0.42) * 100)}%` }}>
    <span>{line.label}</span><span>{value}</span>
  </li>;
}

function Asset({ asset }) {
  const columns = columnsOf(asset.groups);
  return <li className="exposure-tree__branch" style={{ flexGrow: columns.length }}>
    <Box node={asset} />
    <div className={`exposure-tree__columns${columns.length > 1 ? ' is-split' : ''}`} style={{ '--columns': columns.length }}>
      {columns.map((groups) => <ul key={groups[0].label} className="exposure-tree__groups">
        {groups.map((group) => <li key={group.label}>
          <div className="exposure-tree__group"><span title={group.label}>{group.label}</span><b className={tone(group.net)}>{group.unknown ? '–' : signed(group.net)}</b></div>
          {group.lines.length > 0 && <ul>{group.lines.map((line) => <Line key={line.key} line={line} />)}</ul>}
        </li>)}
      </ul>)}
    </div>
  </li>;
}

/**
 * `embedded`: inside another sheet (the Analyst's Brief), which supplies the title. `summary`: the strip alone,
 * without the tree under it.
 */
export default function ExposureTree({ portfolioData, isLoading = false, embedded = false, summary = false }) {
  const active = useSurfaceActivity();
  const holdings = portfolioData?.holdings;
  const symbols = useMemo(() => optionUnderlyings(holdings), [holdings]);
  const { ready, underlyings } = useOptionUnderlyings(symbols, active);
  const held = useMemo(() => heldSymbols(holdings), [holdings]);
  const risk = useSecurityRisk(held, active);
  const tree = useMemo(() => (ready ? buildExposureTree({ holdings, nav: portfolioData?.accountSummary?.netLiquidation, underlyings }) : null),
    [ready, holdings, portfolioData, underlyings]);
  // The type is sized so the whole tree fits the window: its width and height in em are known from its columns and rows.
  const fit = useMemo(() => {
    const columns = (tree?.regions || []).flatMap((region) => region.assets.flatMap((asset) => columnsOf(asset.groups)));
    const tallest = Math.max(0, ...columns.map((groups) => groups.reduce((sum, group) => sum + rowsOf(group) * ROW_EM + GROUP_GAP_EM, 0)));
    return { '--width-em': columns.length * COLUMN_EM + (tree?.regions.length || 0) * REGION_GAP_EM, '--height-em': HEAD_EM + tallest };
  }, [tree]);
  const waiting = isLoading || (portfolioData && !ready);

  return <section className={`exposure-tree${embedded ? ' is-embedded' : ''}${summary ? ' is-summary' : ''}`} aria-label="Exposure tree">
    <header className="exposure-tree__header">
      {!embedded && <h2>Tree</h2>}
      {tree && <>
        <span>% of NLV</span>
        {portfolioData.fetchedAt && <time dateTime={portfolioData.fetchedAt}>{pacificTime(portfolioData.fetchedAt)}</time>}
        {tree.uncounted.length > 0 && <span className="exposure-tree__missing" role="status">No value yet, not counted: {tree.uncounted.join(', ')}</span>}
        <span className="exposure-tree__key"><span>Boxes: <b>net</b>, then long and short</span><span>≈ option exposure, estimated</span></span>
      </>}
    </header>
    {tree && <ExposureStrip tree={tree} risk={risk} />}
    {summary && tree ? null : !tree ? <div className="exposure-tree__empty">{waiting ? <LoadingIndicator label="Loading exposure tree" centered /> : 'Unavailable'}</div>
      : <div className="exposure-tree__body"><div className="exposure-tree__canvas" style={fit}>
        <Box root node={{ ...tree, label: 'Portfolio' }} />
        <ul className="exposure-tree__level">
          {tree.regions.map((region) => <li key={region.id} className="exposure-tree__branch"
            style={{ flexGrow: region.assets.reduce((sum, asset) => sum + columnsOf(asset.groups).length, 0) }}>
            <Box root node={region} />
            <ul className="exposure-tree__level">{region.assets.map((asset) => <Asset key={asset.id} asset={asset} />)}</ul>
          </li>)}
        </ul>
      </div></div>}
  </section>;
}
