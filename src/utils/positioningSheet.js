// The Positioning sheet's own reading of a holding (user-specified 2027-01-01): where the price sits in its Risk
// Range, what Trade and Trend say, and its size against MIN and MAX, turned into one action per row. The products'
// own listings (src/services/analyst/backingLedger.cjs) still decide Sell and Reduce; this adds Trim and Add.
// Display only: nothing here places an order, and every size is a share of NLV.

/** The outer fifths of a Risk Range count as its high and low end. */
export const RANGE_EDGE_PCT = 20;
const TOLERANCE_PP = 0.1;
const isNum = value => typeof value === 'number' && Number.isFinite(value);
const trim = value => String(Number(value.toFixed(2)));
const DIRECTIONS = new Set(['BULLISH', 'BEARISH', 'NEUTRAL']);

/** Trade, Trend and the sizing inputs from a central security record. Another instrument's reading is not this one's. */
export function readingFromRecord(record) {
  const signal = (field) => (field?.status === 'available' && field.match !== 'proxy' && DIRECTIONS.has(field.value)
    ? { value: field.value, source: field.source || null, asOf: field.asOf || null } : null);
  const number = field => (field?.status === 'available' && isNum(field.value) ? field.value : null);
  return {
    trade: signal(record?.research?.trade), trend: signal(record?.research?.trend),
    atrPct: number(record?.risk?.atrPct), beta: number(record?.risk?.beta),
    // A common stock is equity whether or not anyone has reviewed its labels; a fund needs the review.
    stock: record?.risk?.instrumentType?.status === 'available' && String(record.risk.instrumentType.value).toUpperCase() === 'EQUITY',
    stopPct: record?.risk?.sizing?.status === 'available' && isNum(record.risk.sizing.value?.stopDistancePct) ? record.risk.sizing.value.stopDistancePct : null,
  };
}

/** Where the price sits in the range, 0 at the low and 100 at the high; outside the range runs past either end. */
export const rangePosition = (range, price) => (range && isNum(price) && range.high > range.low ? ((price - range.low) / (range.high - range.low)) * 100 : null);

/**
 * One action for a holding, most urgent first: the products took it off (red), it is over MAX (blue), then the
 * range rule (blue): with Trade and Trend both on the position's side, the high end of the range trims a long toward
 * MIN and the low end adds toward MAX; a short mirrors it. New backing with room is last.
 */
export function sheetAction(row, { price = null, trade = null, trend = null } = {}) {
  const weight = isNum(row.weightPct) ? Math.abs(row.weightPct) : null;
  const min = isNum(row.minPct) ? row.minPct : null;
  const max = isNum(row.maxPct) && row.maxPct < 100 ? row.maxPct : null;
  const sized = (verb, bound, value) => (value === null ? verb : `${verb} to ${bound} ${trim(value)}%`);
  const ledger = row.action?.kind;
  if (ledger === 'remove') return { kind: 'sell', tone: 'red', text: row.side === 'short' ? 'Cover' : 'Sell', why: row.backing?.length ? 'Products came off' : 'Came off, nothing backs it' };
  if (ledger === 'reduce') return { kind: 'reduce', tone: 'red', text: sized('Reduce', 'MIN', isNum(row.action.toPct) ? row.action.toPct : null), why: 'A product came off, others still back it' };
  if (row.option || row.status === 'cash') return ledger === 'add' ? { kind: 'add', tone: 'blue', text: 'Add', why: 'New backing' } : null;
  if (weight !== null && max !== null && weight > max + TOLERANCE_PP) return { kind: 'trim', tone: 'blue', text: sized('Trim', 'MAX', max), why: `Over MAX by ${trim(weight - max)} pts` };

  const position = rangePosition(row.riskRange, price);
  const side = row.side === 'short' ? 'BEARISH' : row.side === 'long' ? 'BULLISH' : null;
  if (position !== null && side && trade?.value === side && trend?.value === side) {
    const word = side === 'BULLISH' ? 'bullish' : 'bearish';
    // A long takes profit at the high end; a short takes it at the low end.
    const profitEnd = side === 'BULLISH' ? position >= 100 - RANGE_EDGE_PCT : position <= RANGE_EDGE_PCT;
    const entryEnd = side === 'BULLISH' ? position <= RANGE_EDGE_PCT : position >= 100 - RANGE_EDGE_PCT;
    const where = position > 100 ? 'Above the Risk Range' : position < 0 ? 'Below the Risk Range' : `${position >= 50 ? 'High' : 'Low'} end of Risk Range`;
    if (profitEnd && !(min !== null && weight !== null && weight <= min + TOLERANCE_PP)) {
      return { kind: 'trim', tone: 'blue', text: sized('Trim', 'MIN', min), why: `${where}, ${word} Trade and Trend` };
    }
    if (entryEnd && !(max !== null && weight !== null && weight >= max - TOLERANCE_PP)) {
      return { kind: 'add', tone: 'blue', text: sized('Add', 'MAX', max), why: `${where}, ${word} Trade and Trend` };
    }
  }
  if (ledger === 'add') return { kind: 'add', tone: 'blue', text: sized('Add', 'MAX', isNum(row.action.toPct) ? row.action.toPct : null), why: 'New backing, room under MAX' };
  return null;
}

const ACTION_ORDER = { sell: 0, reduce: 1, trim: 2, add: 3 };
const CLASS_ORDER = ['Equity', 'Fixed income', 'Commodity', 'Currency', 'Crypto'];
export const OPTIONS_GROUP = 'Options';
export const CASH_GROUP = 'Cash';
export const UNLABELLED_GROUP = 'Not labelled';
const LAST = [OPTIONS_GROUP, CASH_GROUP, UNLABELLED_GROUP];

/** Rows under their asset class, each group's actions first and then by size. `classOf` gives a ticker's reviewed label. */
export function groupRows(rows, classOf = () => null) {
  const groups = new Map();
  for (const row of rows) {
    const label = row.option ? OPTIONS_GROUP : row.status === 'cash' ? CASH_GROUP : classOf(row.ticker) || UNLABELLED_GROUP;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  const rank = label => (LAST.includes(label) ? 100 + LAST.indexOf(label) : CLASS_ORDER.includes(label) ? CLASS_ORDER.indexOf(label) : 50);
  return [...groups].sort(([left], [right]) => rank(left) - rank(right) || left.localeCompare(right)).map(([label, members]) => ({
    label,
    weightPct: members.reduce((sum, row) => sum + (isNum(row.weightPct) ? Math.abs(row.weightPct) : 0), 0),
    rows: [...members].sort((left, right) => (ACTION_ORDER[left.sheet?.kind] ?? 9) - (ACTION_ORDER[right.sheet?.kind] ?? 9)
      || Math.abs(right.weightPct || 0) - Math.abs(left.weightPct || 0) || left.ticker.localeCompare(right.ticker)),
  }));
}
