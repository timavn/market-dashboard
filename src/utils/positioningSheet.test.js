import { groupRows, rangePosition, readingFromRecord, sheetAction } from './positioningSheet';

const row = (extra = {}) => ({ ticker: 'AAA', side: 'long', option: null, status: 'backed', weightPct: 3, minPct: 1, maxPct: 4,
  backing: [{ product: 'ETF Pro' }], riskRange: { low: 90, high: 110 }, action: null, ...extra });
const BULL = { trade: { value: 'BULLISH' }, trend: { value: 'BULLISH' } };
const BEAR = { trade: { value: 'BEARISH' }, trend: { value: 'BEARISH' } };

test('a record gives its own Trade and Trend, never a proxy\'s', () => {
  const field = (value, extra = {}) => ({ status: 'available', value, source: 'Risk Ranges', asOf: '2026-12-31', ...extra });
  const reading = readingFromRecord({ research: { trade: field('BULLISH'), trend: field('BEARISH', { match: 'proxy' }) },
    risk: { atrPct: field(1.8), beta: field(0.9), sizing: field({ stopDistancePct: 3.6 }), instrumentType: field('EQUITY') } });
  expect(reading).toEqual({ trade: { value: 'BULLISH', source: 'Risk Ranges', asOf: '2026-12-31' }, trend: null, atrPct: 1.8, beta: 0.9, stock: true, stopPct: 3.6 });
  expect(readingFromRecord(null)).toEqual({ trade: null, trend: null, atrPct: null, beta: null, stock: false, stopPct: null });
});

test('the price is placed in the range and runs past either end', () => {
  expect(rangePosition({ low: 90, high: 110 }, 100)).toBeCloseTo(50);
  expect(rangePosition({ low: 90, high: 110 }, 112)).toBeCloseTo(110);
  expect([rangePosition(null, 100), rangePosition({ low: 90, high: 110 }, null)]).toEqual([null, null]);
});

test('the products coming off outrank everything, in red', () => {
  expect(sheetAction(row({ action: { kind: 'remove' }, backing: [] }), { price: 109, ...BULL })).toMatchObject({ kind: 'sell', tone: 'red', text: 'Sell' });
  expect(sheetAction(row({ side: 'short', action: { kind: 'remove' }, backing: [] })).text).toBe('Cover');
  expect(sheetAction(row({ action: { kind: 'reduce', toPct: 1 } }), { price: 91, ...BULL })).toMatchObject({ kind: 'reduce', tone: 'red', text: 'Reduce to MIN 1%' });
});

test('over MAX trims to MAX whatever the signals say', () => {
  expect(sheetAction(row({ weightPct: 5.5 }), { price: 100 })).toEqual({ kind: 'trim', tone: 'blue', text: 'Trim to MAX 4%', why: 'Over MAX by 1.5 pts' });
});

test('a bullish long trims at the high end and adds at the low end', () => {
  expect(sheetAction(row(), { price: 107, ...BULL })).toEqual({ kind: 'trim', tone: 'blue', text: 'Trim to MIN 1%', why: 'High end of Risk Range, bullish Trade and Trend' });
  expect(sheetAction(row(), { price: 112, ...BULL }).why).toBe('Above the Risk Range, bullish Trade and Trend');
  expect(sheetAction(row(), { price: 92, ...BULL })).toMatchObject({ kind: 'add', text: 'Add to MAX 4%', why: 'Low end of Risk Range, bullish Trade and Trend' });
  expect(sheetAction(row(), { price: 100, ...BULL })).toBeNull();
});

test('a bearish short mirrors it', () => {
  const short = row({ side: 'short', weightPct: -3 });
  expect(sheetAction(short, { price: 92, ...BEAR })).toMatchObject({ kind: 'trim', text: 'Trim to MIN 1%' });
  expect(sheetAction(short, { price: 108, ...BEAR })).toMatchObject({ kind: 'add', text: 'Add to MAX 4%' });
});

test('no range rule without both signals on the position\'s side, a price, a range, or room', () => {
  expect(sheetAction(row(), { price: 108, trade: BULL.trade, trend: null })).toBeNull();
  expect(sheetAction(row(), { price: 108, ...BEAR })).toBeNull();
  expect(sheetAction(row(), { ...BULL })).toBeNull();
  expect(sheetAction(row({ riskRange: null }), { price: 108, ...BULL })).toBeNull();
  expect(sheetAction(row({ weightPct: 1 }), { price: 108, ...BULL })).toBeNull();
  expect(sheetAction(row({ weightPct: 4 }), { price: 92, ...BULL })).toBeNull();
  expect(sheetAction(row({ option: 'AAA 100 C' }), { price: 108, ...BULL })).toBeNull();
});

test('the range rule outranks new backing, which still shows when the range is quiet', () => {
  const fresh = row({ action: { kind: 'add', toPct: 4 } });
  expect(sheetAction(fresh, { price: 108, ...BULL }).kind).toBe('trim');
  expect(sheetAction(fresh, { price: 100, ...BULL })).toMatchObject({ kind: 'add', text: 'Add to MAX 4%', why: 'New backing, room under MAX' });
});

test('rows group by asset class, actions first, with options, cash and unlabelled last', () => {
  const rows = [row({ ticker: 'GLD', weightPct: 2 }), row({ ticker: 'XLE', weightPct: 2 }), row({ ticker: 'NVDA', weightPct: 1, sheet: { kind: 'trim' } }),
    row({ ticker: 'ODD' }), row({ ticker: 'QQQ', option: 'QQQ 500 P' }), row({ ticker: 'USD', status: 'cash', weightPct: 10 })];
  const labels = { GLD: 'Commodity', XLE: 'Equity', NVDA: 'Equity' };
  const groups = groupRows(rows, ticker => labels[ticker]);
  expect(groups.map(group => [group.label, group.rows.map(item => item.ticker), group.weightPct]))
    .toEqual([['Equity', ['NVDA', 'XLE'], 3], ['Commodity', ['GLD'], 2], ['Options', ['QQQ'], 3], ['Cash', ['USD'], 10], ['Not labelled', ['ODD'], 3]]);
});
