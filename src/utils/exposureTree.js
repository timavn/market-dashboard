import catalog from '../constants/exposureTree.json';
import classifications from '../constants/securityClassifications.json';
import { parseOptionSymbol } from '../services/optionsBook.cjs';
import { PORTFOLIO_WEIGHT_TOLERANCE_PP } from './portfolioReviewRules';
import { optionExposure } from './optionExposure';

// The book as a tree: region, asset class, group, holding, each as signed % of net liquidation value. The catalog's
// shape and named symbols come first; any other security is placed by its three reviewed labels, and one with neither
// shows under Not placed, never guessed.

const US_GROUPS = { 'Communication Services': 'Communication', 'Consumer Discretionary': 'Cons. discretionary', 'Consumer Staples': 'Cons. staples',
  Broad: 'Index', 'Health Care': 'Health care', 'Real Estate': 'Real estate' };
const FIXED_INCOME = { Cash: 'T-bills (cash)', Rates: 'Treasuries', Credit: 'Other credit' };
const COMMODITIES = { 'Oil & gas': 'Natural gas', 'Precious metals': 'Platinum', Broad: 'Broad basket' };
const FOREIGN = Object.fromEntries(Object.entries({
  Asia: ['Japan', 'South Korea', 'Taiwan', 'India', 'Philippines', 'China', 'Hong Kong', 'Singapore', 'Indonesia'],
  Europe: ['Europe', 'UK', 'France', 'Germany'],
  'Latin America': ['Latin America', 'Brazil', 'Mexico'],
  'Global themes': ['Global'],
  'Broad ex-US': ['Global ex-US', 'Developed ex-US'],
  'Middle East & Africa': ['Israel', 'Turkey', 'South Africa'],
}).flatMap(([group, regions]) => regions.map((region) => [region, group])));

function placeByLabels([assetClass, group, region]) {
  if (assetClass === 'Commodity') return ['us', 'commodities', COMMODITIES[group] || group];
  if (group === 'Crypto') return ['us', 'crypto', 'Coins'];
  if (group === 'Insurance') return ['us', 'fixedIncome', 'Catastrophe bonds'];
  if (assetClass === 'Currency') return [region === 'US' ? 'us' : 'international', 'currency', group];
  if (assetClass === 'Fixed income') {
    if (region === 'US') return ['us', 'fixedIncome', FIXED_INCOME[group] || group];
    return ['international', 'fixedIncome', region === 'Global' ? 'Global ex-US bonds' : `${region} bonds`];
  }
  if (assetClass === 'Equity' || group === 'Equity hedge') {
    return region === 'US' ? ['us', 'equities', US_GROUPS[group] || group] : ['international', 'equities', FOREIGN[region] || region];
  }
  return null;
}

const NAMED = new Map(catalog.regions.flatMap((region) => region.assets.flatMap((asset) => asset.groups.flatMap((group) =>
  (group.symbols || []).map((symbol) => [symbol, [region.id, asset.id, group.label]])))));
const INVERSE = new Set(catalog.inverseFunds);
const NOT_PLACED = { id: 'notPlaced', label: 'Not placed' };

/** Where a security sits, as [region id, asset class id, group], or null when nobody has placed or labelled it. */
export function placeSecurity(symbol) {
  const labels = classifications.securities[symbol];
  return NAMED.get(symbol) || (labels ? placeByLabels(labels) : null);
}

const finite = (value) => (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const symbolOf = (holding) => String(holding?.symbol || '').trim().toUpperCase();
const isOption = (holding) => ['OPT', 'FOP'].includes(String(holding?.secType || '').toUpperCase());
// Event contracts are bets on an outcome, not holdings of a security.
const held = (holdings) => (Array.isArray(holdings) ? holdings : [])
  .filter((holding) => symbolOf(holding) && finite(holding.quantity) && holding.isPredictionMarket !== true);

/** The securities whose price the held options need. */
export const optionUnderlyings = (holdings) => [...new Set(held(holdings).filter(isOption).map(symbolOf))].sort();
/** Every security the book holds or holds options on. */
export const heldSymbols = (holdings) => [...new Set(held(holdings).map(symbolOf))].sort();

function optionLine(holding, nav, underlyings, now) {
  const symbol = symbolOf(holding);
  const contracts = finite(holding.quantity);
  const contract = parseOptionSymbol(holding.description);
  if (!contract) return { symbol, key: holding.positionId || holding.description || symbol, label: `${symbol} option`, pct: null, details: [] };
  const { spot, vol } = underlyings[symbol] || {};
  const exposure = optionExposure({ ...contract, contracts, price: finite(holding.price), spot: finite(spot), fallbackVol: finite(vol), now });
  const marketValue = finite(holding.marketValue);
  const sold = contracts < 0;
  return { symbol, key: `${symbol} ${contract.right} ${sold ? 'sold' : 'bought'}`, right: contract.right, sold, contracts: Math.abs(contracts), estimated: true,
    pct: exposure ? (exposure.value / nav) * 100 : null,
    details: [[`${sold ? 'Sold' : 'Bought'} ${Math.abs(contracts)} ${symbol} ${contract.strike} ${contract.right}${Math.abs(contracts) === 1 ? '' : 's'}, ${day(contract.expiry)}`,
      exposure ? `delta ${exposure.delta.toFixed(2)}` : 'no price to estimate exposure from',
      marketValue === null ? null : `market value ${((marketValue / nav) * 100).toFixed(1)}%`].filter(Boolean).join(' · ')] };
}

function shareLine(holding, nav) {
  const symbol = symbolOf(holding);
  const value = finite(holding.marketValue);
  return { symbol, key: symbol, label: symbol, pct: value === null ? null : (value / nav) * 100, details: [] };
}

/** One line per security, and one per underlying for its bought or sold calls or puts. */
function bookLines(holdings, nav, underlyings, now) {
  const lines = new Map();
  for (const holding of held(holdings)) {
    const line = isOption(holding) ? optionLine(holding, nav, underlyings, now) : shareLine(holding, nav);
    if (INVERSE.has(line.symbol)) {
      line.inverse = true;
      if (line.pct !== null) line.pct = -line.pct;
      line.details.push('Inverse fund: counts on the opposite side');
    }
    const seen = lines.get(line.key);
    if (!seen) lines.set(line.key, line);
    else {
      seen.pct = seen.pct === null || line.pct === null ? null : seen.pct + line.pct;
      seen.contracts += line.contracts || 0;
      seen.details = [...new Set([...seen.details, ...line.details])];
    }
  }
  return [...lines.values()].map((line) => ({ ...line,
    label: line.label || `${line.sold ? 'Sold ' : ''}${line.symbol} ${line.right}${line.contracts === 1 ? '' : 's'}` }));
}

const total = (lines) => {
  const known = lines.map((line) => line.pct).filter((pct) => pct !== null && pct !== undefined);
  const long = known.reduce((sum, pct) => sum + Math.max(pct, 0), 0);
  const short = known.reduce((sum, pct) => sum + Math.max(-pct, 0), 0);
  return { long, short, net: long - short };
};
const rank = (line) => (line.empty ? -2 : line.pct === null ? -1 : Math.abs(line.pct));
const bySize = (left, right) => rank(right) - rank(left) || left.label.localeCompare(right.label);

/**
 * The tree to draw, or null without a net liquidation value. Every catalog group is listed even when nothing is held, so
 * a zero is visible. `uncounted` names holdings with no value yet: they show a dash and are in no total.
 * A group of only those is `unknown`, not zero.
 */
export function buildExposureTree({ holdings, nav, underlyings = {}, now = Date.now() } = {}) {
  const navValue = finite(nav);
  if (!(navValue > 0) || !Array.isArray(holdings)) return null;
  const lines = bookLines(holdings, navValue, underlyings, now);
  const heldSymbols = new Set(lines.map((line) => line.symbol));
  const regions = catalog.regions.map((region) => ({ id: region.id, label: region.label, assets: region.assets.map((asset) => ({ id: asset.id, label: asset.label,
    groups: asset.groups.map((group) => ({ label: group.label, lines: (group.show || []).filter((symbol) => !heldSymbols.has(symbol))
      .map((symbol) => ({ symbol, key: symbol, label: symbol, pct: 0, empty: true, details: [] })) })) })) }));
  const unplaced = [];
  for (const line of lines) {
    const place = placeSecurity(line.symbol);
    const asset = place && regions.find((region) => region.id === place[0]).assets.find((item) => item.id === place[1]);
    if (!asset) { unplaced.push(line); continue; }
    let group = asset.groups.find((item) => item.label === place[2]);
    if (!group) asset.groups.push(group = { label: place[2], lines: [] });
    group.lines.push(line);
  }
  if (unplaced.length) regions.push({ ...NOT_PLACED, assets: [{ id: 'holdings', label: 'Holdings', groups: [{ label: 'No group yet', lines: unplaced }] }] });
  for (const region of regions) {
    for (const asset of region.assets) {
      for (const group of asset.groups) Object.assign(group, { lines: group.lines.sort(bySize), unknown: group.lines.some((line) => line.pct === null) && !group.lines.some((line) => line.pct) }, total(group.lines));
      Object.assign(asset, total(asset.groups.flatMap((group) => group.lines)));
    }
    Object.assign(region, total(region.assets.flatMap((asset) => asset.groups.flatMap((group) => group.lines))));
  }
  return { ...total(lines), regions, uncounted: lines.filter((line) => line.pct === null).map((line) => line.label) };
}

const share = ({ label, pct }, extra) => ({ label, weight: Math.abs(pct), ...extra });

/**
 * The strip above the tree. Gross is long plus short. Beta multiplies each counted line by its security's one-year
 * beta to SPY (an option's line by its underlying's), and splits the products by sign, so a long with a negative beta
 * adds to the short side; an inverse fund, already turned to its side, takes its beta unsigned. A line with no beta is
 * named in `missing` and left out, never counted as 0. Sizes put each share line against its MIN and MAX with the
 * Portfolio Review's tolerance; options are sized by contract and cash has no MAX, so neither is counted. `risk` is
 * symbol -> { beta, sizing: { min, max } }, or null until it is read, which leaves beta and sizes null.
 */
export function exposureSummary(tree, risk) {
  const lines = tree.regions.flatMap((region) => region.assets.flatMap((asset) => asset.groups.flatMap((group) => group.lines)))
    .filter((line) => !line.empty && line.pct !== null);
  const summary = { gross: tree.long + tree.short, beta: null, sizes: null };
  if (!risk) return summary;
  const weighted = [];
  const missing = [];
  for (const line of lines) {
    const beta = finite(risk[line.symbol]?.beta);
    if (beta === null) missing.push(line.label);
    else weighted.push({ pct: line.pct * (line.inverse ? Math.abs(beta) : beta) });
  }
  if (weighted.length) summary.beta = { ...total(weighted), missing };
  const sizes = { over: [], within: [], under: [], unsized: [] };
  for (const line of lines.filter((item) => !item.estimated)) {
    const { min, max } = risk[line.symbol]?.sizing || {};
    if (finite(min) === null || finite(max) === null) sizes.unsized.push(line.label);
    else if (max >= 100) continue;
    else if (Math.abs(line.pct) - max > PORTFOLIO_WEIGHT_TOLERANCE_PP + 1e-9) sizes.over.push(share(line, { limit: max }));
    else if (min - Math.abs(line.pct) > PORTFOLIO_WEIGHT_TOLERANCE_PP + 1e-9) sizes.under.push(share(line, { limit: min }));
    else sizes.within.push(share(line, { min, max }));
  }
  const heaviest = (left, right) => right.weight - left.weight || left.label.localeCompare(right.label);
  for (const list of [sizes.over, sizes.within, sizes.under]) list.sort(heaviest);
  if (sizes.over.length + sizes.within.length + sizes.under.length) summary.sizes = sizes;
  return summary;
}
