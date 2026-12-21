import catalog from '../constants/exposureTree.json';
import classifications from '../constants/securityClassifications.json';
import { buildExposureTree, exposureSummary, heldSymbols, optionUnderlyings, placeSecurity } from './exposureTree';
import { impliedVolatility, optionExposure } from './optionExposure';

const NOW = Date.parse('2026-12-18T23:27:00Z');
const stock = (symbol, quantity, marketValue) => ({ positionId: symbol, symbol, secType: 'STK', quantity, marketValue, description: symbol });
const option = (symbol, code, quantity, price) => ({ positionId: `${symbol}${code}`, symbol, secType: 'OPT', quantity, price,
  marketValue: price === null ? null : quantity * price * 100, description: `${symbol.padEnd(6)}${code}` });
const find = (tree, regionId, assetId, label) => tree.regions.find((region) => region.id === regionId).assets.find((asset) => asset.id === assetId)
  .groups.find((group) => group.label === label);
const build = (holdings, underlyings = {}) => buildExposureTree({ holdings, nav: 100000, underlyings, now: NOW });

test('every group lists its holdings largest first, and the totals add up through each level', () => {
  const tree = build([stock('GS', -5, -3000), stock('HOOD', -50, -5000), stock('TBIL', 100, 20000), stock('EWJ', -10, -2000), stock('INDA', 10, 2500)]);
  const financials = find(tree, 'us', 'equities', 'Financials');
  expect(financials.lines.map((line) => [line.label, line.pct])).toEqual([['HOOD', -5], ['GS', -3]]);
  expect(financials.net).toBeCloseTo(-8);
  expect(find(tree, 'international', 'equities', 'Asia')).toMatchObject({ long: 2.5, short: 2, net: 0.5 });
  expect(tree).toMatchObject({ long: 22.5, short: 10, net: 12.5, uncounted: [] });
  expect(tree.regions.reduce((sum, region) => sum + region.net, 0)).toBeCloseTo(tree.net);
});

test('a catalog group with nothing held stays listed at zero, and its example gives way once held', () => {
  const empty = find(build([stock('GS', -5, -3000)]), 'us', 'crypto', 'Coins');
  expect(empty).toMatchObject({ long: 0, short: 0, net: 0 });
  expect(empty.lines.map((line) => [line.label, line.empty])).toEqual([['ETHA', true], ['IBIT', true]]);
  const held = find(build([stock('IBIT', 100, 4000)]), 'us', 'crypto', 'Coins');
  expect(held.lines.map((line) => [line.label, line.pct, Boolean(line.empty)])).toEqual([['IBIT', 4, false], ['ETHA', 0, true]]);
});

test('an option counts at what it stands in for, not its market value, on the side it leans', () => {
  const tree = build([option('QQQ', '270129P00655000', 5, 11), option('TLT', '270319C00082000', 21, 1.31), stock('QQQ', -5, -3390)],
    { QQQ: { spot: 677.9 }, TLT: { spot: 80.34 } });
  const [puts, shares] = find(tree, 'us', 'equities', 'Index').lines;
  expect(puts).toMatchObject({ label: 'QQQ puts', estimated: true });
  expect(puts.pct).toBeCloseTo(-106, 0);
  expect(puts.details[0]).toBe('Bought 5 QQQ 655 puts, Jan 29, 2027 · delta -0.31 · market value 5.5%');
  expect(shares).toMatchObject({ label: 'QQQ', pct: -3.39 });
  expect(find(tree, 'us', 'fixedIncome', 'Treasuries').lines[0].pct).toBeCloseTo(65, 0);
});

test('sold options lean the other way and stay apart from bought ones', () => {
  const tree = build([option('NVDA', '270319P00120000', 1, 5.85), option('NVDA', '270319P00110000', -2, 3.5)], { NVDA: { spot: 141.22 } });
  const lines = find(tree, 'us', 'equities', 'Technology').lines;
  expect(lines.map((line) => [line.label, Math.sign(line.pct)])).toEqual([['Sold NVDA puts', 1], ['NVDA put', -1]]);
});

test('an option with no price uses the implied volatility of its underlying; with neither it is named and left out', () => {
  const holdings = [option('USO', '270319P00134000', 1, null), stock('GS', -5, -3000)];
  const estimated = build(holdings, { USO: { spot: 136.62, vol: 0.333 } });
  expect(find(estimated, 'us', 'commodities', 'Oil').lines[0].pct).toBeCloseTo(-5.75, 1);
  for (const underlyings of [{}, { USO: { spot: 136.62, vol: null } }, { USO: { spot: null, vol: 0.333 } }]) {
    const tree = build(holdings, underlyings);
    expect(find(tree, 'us', 'commodities', 'Oil')).toMatchObject({ unknown: true, lines: [{ label: 'USO put', pct: null }] });
    expect(tree).toMatchObject({ short: 3, uncounted: ['USO put'] });
  }
});

test('an inverse fund held long counts as short', () => {
  const tree = build([stock('SPDN', 800, 8000)]);
  expect(find(tree, 'us', 'equities', 'Index').lines[0].pct).toBe(-8);
  expect(tree).toMatchObject({ long: 0, short: 8 });
});

test('a holding nobody has labelled is shown as not placed and still counted', () => {
  const tree = build([stock('ZZZZ', 10, 1000), stock('GS', -5, -3000)]);
  const region = tree.regions.at(-1);
  expect(region).toMatchObject({ label: 'Not placed', net: 1 });
  expect(region.assets[0].groups[0].lines[0].label).toBe('ZZZZ');
  expect(tree.net).toBe(-2);
  expect(build([stock('GS', -5, -3000)]).regions.map((item) => item.label)).toEqual(['United States', 'International']);
});

test('no tree without an account value; closed lines and event contracts are not holdings', () => {
  expect(buildExposureTree({ holdings: [stock('GS', 1, 1)], nav: null })).toBeNull();
  expect(buildExposureTree({ holdings: null, nav: 1000 })).toBeNull();
  const tree = build([stock('GS', 0, 0), { ...option('KXCPIYOY', 'x', 5, 0.4), isPredictionMarket: true }]);
  expect(tree).toMatchObject({ long: 0, short: 0, uncounted: [] });
  expect(optionUnderlyings([option('TLT', '270319C00082000', 1, 1), option('QQQ', '270129P00655000', 1, 1), stock('GS', 1, 1)])).toEqual(['QQQ', 'TLT']);
});

test('the strip weighs each counted line by its beta, splits by sign, and names the lines with none', () => {
  const tree = build([stock('GS', -5, -3000), stock('SPDN', 400, 4000), stock('TLT', 10, 2000), stock('TBIL', 100, 20000), stock('EWJ', -10, -2000),
    option('QQQ', '270129P00655000', 5, 11), option('USO', '270319P00134000', 1, null)], { QQQ: { spot: 677.9 } });
  const puts = find(tree, 'us', 'equities', 'Index').lines.find((line) => line.label === 'QQQ puts');
  const risk = { GS: { beta: 1.2 }, SPDN: { beta: -1 }, TLT: { beta: -0.2 }, TBIL: { beta: 0 }, QQQ: { beta: 1.1 }, USO: { beta: 0.4 } };
  const { gross, beta } = exposureSummary(tree, risk);
  expect(gross).toBeCloseTo(tree.long + tree.short);
  // SPDN is already turned short, so its negative beta must not turn it back; TLT's negative beta moves a long to the short side.
  expect(beta.long).toBe(0);
  expect(beta.short).toBeCloseTo(3 * 1.2 + 4 + 2 * 0.2 - puts.pct * 1.1);
  expect(beta.net).toBeCloseTo(-beta.short);
  // EWJ has no beta and the USO put no value: neither is counted, and only EWJ is named here (the put is named in the header).
  expect(beta.missing).toEqual(['EWJ']);
  expect(exposureSummary(tree, null)).toEqual({ gross, beta: null, sizes: null });
  expect(exposureSummary(tree, { GS: { beta: null } }).beta).toBeNull();
});

test('sizes compare share lines with MIN and MAX within the review tolerance, and leave out options and cash', () => {
  const tree = build([stock('GS', -5, -3000), stock('HOOD', -50, -5000), stock('SPDN', 400, 4000), stock('TLT', 10, 2000), stock('TBIL', 100, 20000),
    option('QQQ', '270129P00655000', 5, 11)], { QQQ: { spot: 677.9 } });
  const band = (min, max) => ({ beta: 1, sizing: { min, max } });
  const { sizes } = exposureSummary(tree, { GS: band(1, 2.95), HOOD: band(1.5, 4.5), SPDN: band(4.5, 9), TLT: { beta: 1, sizing: null },
    TBIL: band(0, 100), QQQ: band(2, 4) });
  expect(sizes.over).toEqual([{ label: 'HOOD', weight: 5, limit: 4.5 }]);
  expect(sizes.within).toEqual([{ label: 'GS', weight: 3, min: 1, max: 2.95 }]);
  expect(sizes.under).toEqual([{ label: 'SPDN', weight: 4, limit: 4.5 }]);
  expect(sizes.unsized).toEqual(['TLT']);
  expect(exposureSummary(tree, { TLT: { beta: 1, sizing: null } }).sizes).toBeNull();
  expect(heldSymbols([option('TLT', '270319C00082000', 1, 1), stock('GS', 1, 1), stock('TLT', 1, 1)])).toEqual(['GS', 'TLT']);
});

test('every labelled security has a place, and the catalog names each security once', () => {
  expect(Object.keys(classifications.securities).filter((symbol) => !placeSecurity(symbol))).toEqual([]);
  const named = catalog.regions.flatMap((region) => region.assets.flatMap((asset) => asset.groups.flatMap((group) => group.symbols || [])));
  expect(new Set(named).size).toBe(named.length);
  const shown = catalog.regions.flatMap((region) => region.assets.flatMap((asset) => asset.groups.flatMap((group) =>
    (group.show || []).map((symbol) => [placeSecurity(symbol), [region.id, asset.id, group.label]]))));
  shown.forEach(([place, expected]) => expect(place).toEqual(expected));
});

test('the delta estimate gives back the option price it was read from, and nothing once the contract has expired', () => {
  const years = (Date.parse('2027-01-29T21:00:00Z') - NOW) / (365 * 86400000);
  const vol = impliedVolatility({ right: 'put', strike: 655, spot: 677.9, years, price: 11 });
  expect(vol).toBeCloseTo(0.227, 2);
  expect(impliedVolatility({ right: 'call', strike: 100, spot: 120, years, price: 5 })).toBeNull();
  const contract = { right: 'call', strike: 100, contracts: 1, price: null, spot: 100, fallbackVol: 0.2, now: NOW };
  expect(optionExposure({ ...contract, expiry: '2027-03-19' }).delta).toBeCloseTo(0.52, 2);
  expect(optionExposure({ ...contract, expiry: '2026-12-17' })).toBeNull();
});
