const test = require('node:test');
const assert = require('node:assert/strict');
const { createContractSnapshots, decisionOf, fillItem, flattenSnapshots, readingsOf, researchCounts, settleFill, settleSnapshot,
  snapshotItem, toCsv } = require('./predictionContractSnapshots.cjs');

// The slice of DocumentClient the snapshots use, over a sorted Map.
function fakeTable() {
  const items = new Map();
  const reply = (run) => ({ promise: async () => run() });
  const sorted = () => [...items.values()].sort((left, right) => left.recordKey.localeCompare(right.recordKey));
  return { items,
    put: ({ Item, ConditionExpression }) => reply(() => {
      if (ConditionExpression && items.has(Item.recordKey)) throw Object.assign(new Error('exists'), { code: 'ConditionalCheckFailedException' });
      items.set(Item.recordKey, structuredClone(Item)); return {};
    }),
    get: ({ Key }) => reply(() => ({ Item: items.has(Key.recordKey) ? structuredClone(items.get(Key.recordKey)) : undefined })),
    query: ({ KeyConditionExpression, ExpressionAttributeValues: values, ScanIndexForward, Limit }) => reply(() => {
      let list = sorted().filter((item) => (KeyConditionExpression.includes('BETWEEN')
        ? item.recordKey >= values[':from'] && item.recordKey <= values[':to'] : item.recordKey.startsWith(values[':prefix'])));
      if (ScanIndexForward === false) list = list.reverse();
      return { Items: list.slice(0, Limit || list.length).map((item) => structuredClone(item)) };
    }),
    update: ({ Key, UpdateExpression, ConditionExpression, ExpressionAttributeNames: names = {}, ExpressionAttributeValues: values }) => reply(() => {
      const item = items.get(Key.recordKey);
      if (ConditionExpression && item.status !== values[':open']) throw Object.assign(new Error('changed'), { code: 'ConditionalCheckFailedException' });
      for (const part of UpdateExpression.replace(/^SET /, '').split(', ')) {
        const [name, value] = part.split(' = ');
        item[names[name] || name] = values[value];
      }
      return {};
    }) };
}

const market = (strike, yesBid, yesAsk, extra = {}) => ({ ticker: `KXGOLDD-26DEC0417-T${strike}`, floor_strike: strike, strike_type: 'greater',
  yes_bid_dollars: String(yesBid), yes_ask_dollars: String(yesAsk), no_bid_dollars: String(1 - yesAsk), no_ask_dollars: String(1 - yesBid),
  yes_ask_size_fp: '500.00', yes_bid_size_fp: '400.00', volume_fp: '1200.00', open_interest_fp: '800.00',
  close_time: '2026-12-04T22:00:00Z', result: '', ...extra });
const ladder = () => [market(4000, 0.9, 0.92), market(4050, 0.68, 0.7), market(4100, 0.48, 0.5), market(4150, 0.29, 0.31),
  market(4200, 0.15, 0.17), market(4250, 0.06, 0.08)];
const row = () => ({
  id: 'gold', label: 'Gold', group: 'Metals', cadence: 'daily',
  events: [{ eventTicker: 'KXGOLDD-26DEC0417' }], weeklyEvent: { eventTicker: 'KXGOLDW-26DEC0517' },
  price: { value: 4105, symbol: 'GC=F', asOf: '2026-12-04T14:00:00Z' }, range: { low: 4080, high: 4400, date: '2026-12-04', product: 'risk-ranges' },
  position: 0.08, trade: { direction: 'BULLISH', date: '2026-12-03', source: 'ETF Pro' }, trend: 'BULLISH', tick: { direction: 'BEARISH', date: '2026-12-03' },
  setup: { side: 'LONG', reason: null }, zScore: { value: -1.2 }, priceChange: { d1: -0.4, d15: 1.1, d30: 2, d90: 9 },
  structure: { high: { direction: 1, run: 3, steps: '++=+' }, low: { direction: -1, run: 1, steps: '-' } },
  volatility: { symbol: '^GVZ', value: 22, regimeKey: 'gvz', changePct: 3, w1: 12, d15: 5, m1: -4 },
  usdCorrelation: { d15: -0.6, d30: -0.55, d60: -0.4, d90: -0.3 },
  volume: { d30: -18, signal: { move: 'DV', tone: 'supports', direction: 'down' } },
  research: { findings: [{ product: 'early-look', kind: 'signal', trade: 'Bullish', trend: 'Bullish' },
    { product: 'macro-show', kind: 'position', side: 'Short', inverse: false }, { product: 'macro-show', kind: 'mention' }] },
  sizing: { side: 'LONG', scorePct: 4, pct: 3.5, spentPct: 3.4, wide: true, event: 'KXGOLDD-26DEC0417',
    components: [{ key: 'usd', weight: 1, points: 1 }, { key: 'tick', weight: 0.5, points: -0.5 }, { key: 'volume', weight: 0.5, points: 0.5 },
      { key: 'zScore', weight: 0.5, points: 0, missing: true }],
    lines: [{ ticker: 'KXGOLDD-26DEC0417-T4150', buy: 'YES', pct: 2 }, { ticker: 'KXGOLDD-26DEC0417-T4200', buy: 'YES', pct: 1.4 }],
    weekly: { event: 'KXGOLDW-26DEC0517', lines: [], reason: 'No liquid line' } },
});
const board = (markets = ladder()) => {
  const value = { marketDate: '2026-12-04', asOf: '2026-12-04T14:00:00Z', usd: { trend: 'BEARISH', trade: { direction: 'BEARISH' } }, rows: [row()] };
  Object.defineProperty(value, 'kalshiMarkets', { value: new Map([['KXGOLDD-26DEC0417', markets]]), enumerable: false });
  return value;
};

test('research findings are counted by the way each states, against the setup side', () => {
  const counts = researchCounts(row().research.findings, 'BULLISH');
  assert.deepEqual([counts.findings, counts.bullish, counts.bearish, counts.agree, counts.oppose], [3, 2, 1, 2, 1]);
  assert.deepEqual(counts.byProduct['macro-show'], { findings: 2, bullish: 0, bearish: 1 });
  // A long on an inverse proxy states the opposite way.
  assert.equal(researchCounts([{ kind: 'position', side: 'Long', inverse: true }], null).bearish, 1);
});

test('readings keep every indicator flat and the decision keeps each input', () => {
  const readings = readingsOf(row(), { trend: 'BEARISH' });
  assert.deepEqual([readings.trade, readings.trend, readings.tick, readings.tradeTrendAgree, readings.position], ['BULLISH', 'BULLISH', 'BEARISH', true, 0.08]);
  assert.deepEqual([readings.zScore, readings.change90d, readings.usdCorr30d, readings.usdTrend, readings.volumeTone], [-1.2, 9, -0.55, 'BEARISH', 'supports']);
  assert.deepEqual([readings.volExpanding, readings.structureHighSteps], [true, '++=+']);
  const daily = decisionOf(row(), 'KXGOLDD-26DEC0417', 'daily');
  assert.deepEqual([daily.sized, daily.pct, daily.usdPoints, daily.tickPoints, daily.zScorePoints], [true, 3.5, 1, -0.5, null]);
  const weekly = decisionOf(row(), 'KXGOLDW-26DEC0517', 'weekly');
  assert.deepEqual([weekly.sized, weekly.reason], [false, 'No liquid line']);
  const unsized = decisionOf({ ...row(), sizing: undefined, setup: { side: null, reason: 'Below range' } }, 'X', 'daily');
  assert.deepEqual([unsized.sized, unsized.reason], [false, 'Below range']);
  assert.equal(decisionOf({ ...row(), sizing: undefined, setup: { side: 'SHORT' } }, 'X', 'daily').reason, 'Market not sized');
});

test('a snapshot keeps every quoted line with its distance, zone and stake', () => {
  const item = snapshotItem({ board: board(), row: row(), event: 'KXGOLDD-26DEC0417', duration: 'daily', markets: ladder(), kind: 'open',
    takenAt: new Date('2026-12-04T15:00:00Z'), recordKey: 'snap#2026-12-04#open#KXGOLDD-26DEC0417' });
  assert.equal(item.lines.length, 6);
  assert.equal(item.hoursToClose, 7);
  assert.ok(item.ladder.centre > 4080 && item.ladder.centre < 4120 && item.ladder.sigma > 0);
  const line = item.lines.find((entry) => entry.strike === 4150);
  assert.deepEqual([line.zone, line.ticketBuy, line.ticketPct, line.volume, line.openInterest], ['target', 'YES', 2, 1200, 800]);
  assert.ok(line.oddsMoves > 0.45 && line.oddsMoves < 0.55);
  assert.equal(item.lines.find((entry) => entry.strike === 4000).zone, 'far');
});

test('a snapshot settles only when every line has a result, with returns on both sides', () => {
  const item = snapshotItem({ board: board(), row: row(), event: 'KXGOLDD-26DEC0417', duration: 'daily', markets: ladder(), kind: 'open',
    takenAt: new Date('2026-12-04T15:00:00Z'), recordKey: 'k' });
  assert.equal(settleSnapshot(item, ladder()), null);
  const settled = ladder().map((entry) => ({ ...entry, result: entry.floor_strike < 4180 ? 'yes' : 'no', expiration_value: '4180.5' }));
  const outcome = settleSnapshot(item, settled);
  assert.equal(outcome.settleValue, 4180.5);
  assert.ok(outcome.realizedMoves > 0);
  const won = outcome.lines.find((entry) => entry.strike === 4150);
  assert.ok(Math.abs(won.returnYes - (1 / (0.31 + 0.07 * 0.31 * 0.69) - 1)) < 1e-9);
  assert.equal(won.returnNo, -1);
  // The ticket made 2% × the 4150 win and lost its 1.4% on 4200.
  assert.ok(Math.abs(outcome.ticketPnlPct - (2 * won.returnYes - 1.4)) < 1e-9);
});

test('a fill scores what its contracts made after the fee, buys and sells alike', () => {
  const fill = fillItem({ fill_id: 'f1', ticker: 'KXGOLDD-26DEC0417-T4150', side: 'yes', action: 'buy', count_fp: '100.00',
    yes_price_dollars: '0.3100', no_price_dollars: '0.6900', fee_cost: '1.50', is_taker: true, created_time: '2026-12-04T15:01:00Z' });
  assert.deepEqual([fill.market, fill.event, fill.price, fill.contracts, fill.backfilled], ['gold', 'KXGOLDD-26DEC0417', 0.31, 100, true]);
  assert.ok(Math.abs(settleFill(fill, { result: 'yes', expiration_value: '4180' }).pnl - (100 * 0.69 - 1.5)) < 1e-9);
  // Closing a NO bought at 26¢ by selling it at 96¢ is reported as sell, side YES, 4¢: the pair pays $1 either way.
  const no = fillItem({ fill_id: 'n', ticker: 'KXWTI-26NOV3014-T83.49', side: 'no', action: 'buy', count_fp: '100', no_price_dollars: '0.26', fee_cost: '1', created_time: 'a' });
  const close = fillItem({ fill_id: 'c', ticker: 'KXWTI-26NOV3014-T83.49', side: 'yes', action: 'sell', count_fp: '100', yes_price_dollars: '0.04', fee_cost: '0.5', created_time: 'b' });
  for (const result of ['yes', 'no']) {
    const total = settleFill(no, { result }).pnl + settleFill(close, { result }).pnl;
    assert.ok(Math.abs(total - (100 * (0.96 - 0.26) - 1.5)) < 1e-9);
  }
  assert.equal(settleFill(fill, { result: '' }), null);
});

test('the day opens once, fills are backfilled and snapshotted, and everything settles', async () => {
  const table = fakeTable();
  let markets = ladder();
  const fills = [
    { fill_id: 'old', ticker: 'KXSILVERD-26NOV2017-T50', side: 'no', action: 'buy', count_fp: '10', no_price_dollars: '0.40', fee_cost: '0.17', created_time: '2026-11-20T15:00:00Z' },
    { fill_id: 'new', ticker: 'KXGOLDD-26DEC0417-T4150', side: 'yes', action: 'buy', count_fp: '50', yes_price_dollars: '0.31', fee_cost: '0.75', created_time: '2026-12-04T19:58:00Z' },
  ];
  const floors = [];
  let boardLoads = 0;
  const snapshots = createContractSnapshots({ dynamodb: table,
    loadKalshiMarkets: async (event) => (event === 'KXSILVERD-26NOV2017'
      ? [{ ticker: 'KXSILVERD-26NOV2017-T50', result: 'yes', close_time: '2026-11-20T22:00:00Z', expiration_value: '51' }]
      : event === 'KXGOLDD-26DEC0417' ? markets : []),
    loadFills: async (floor) => { floors.push(floor); return fills; },
    loadBoard: async () => { boardLoads += 1; return board(markets); },
    marketDateFor: () => '2026-12-04' });

  // A board that could not read the account's positions does not open the day; the next one does.
  const blind = Object.assign(board(), { sourceStatus: { kalshiPositions: 'failed' } });
  assert.equal(await snapshots.recordBoard(blind, { now: new Date('2026-12-04T14:55:00Z') }), 0);
  assert.equal(table.items.size, 0);
  assert.equal(await snapshots.recordBoard(board(), { now: new Date('2026-12-04T15:00:00Z') }), 1);
  assert.equal(await snapshots.recordBoard(board(), { now: new Date('2026-12-04T15:05:00Z') }), 0);
  assert.ok(table.items.has('snap#2026-12-04#open#KXGOLDD-26DEC0417'));

  // 20:00Z: both fills arrive; the recent one snapshots its event, the old one is kept as backfill and settles at once.
  await snapshots.tick({ now: new Date('2026-12-04T20:00:00Z') });
  assert.deepEqual(floors, [null]);
  const backfilled = table.items.get('fill#2026-11-20T15:00:00Z#old');
  assert.deepEqual([backfilled.status, backfilled.result, backfilled.backfilled, backfilled.snapshotKey], ['settled', 'yes', true, null]);
  assert.ok(Math.abs(backfilled.pnl - (10 * -0.4 - 0.17)) < 1e-9);
  const recent = table.items.get('fill#2026-12-04T19:58:00Z#new');
  assert.equal(recent.snapshotKey, 'snap#2026-12-04#fill#KXGOLDD-26DEC0417#2026-12-04T20:00:00.000Z');
  assert.deepEqual(table.items.get(recent.snapshotKey).fillIds, ['new']);

  // 21:45Z is 15 minutes before the 22:00Z close: one close snapshot, from a fresh board.
  await snapshots.tick({ now: new Date('2026-12-04T21:45:00Z') });
  await snapshots.tick({ now: new Date('2026-12-04T21:50:00Z') });
  assert.ok(table.items.has('snap#2026-12-04#close#KXGOLDD-26DEC0417'));
  assert.equal(boardLoads, 2);
  assert.deepEqual(floors.slice(1), [Date.parse('2026-12-04T19:58:00Z') / 1000 - 60, Date.parse('2026-12-04T19:58:00Z') / 1000 - 60]);

  // Kalshi settles: every snapshot of the event and the open fill are scored on the next settle pass.
  markets = ladder().map((entry) => ({ ...entry, result: entry.floor_strike < 4180 ? 'yes' : 'no', expiration_value: '4180.5' }));
  const scored = await snapshots.settle({ now: new Date('2026-12-04T23:00:00Z'), force: true });
  assert.equal(scored, 4);
  for (const key of ['snap#2026-12-04#open#KXGOLDD-26DEC0417', 'snap#2026-12-04#close#KXGOLDD-26DEC0417', recent.snapshotKey]) {
    assert.equal(table.items.get(key).status, 'settled');
  }
  assert.ok(Math.abs(table.items.get('fill#2026-12-04T19:58:00Z#new').pnl - (50 * 0.69 - 0.75)) < 1e-9);
  assert.equal(await snapshots.settle({ now: new Date('2026-12-04T23:30:00Z'), force: true }), 0);

  const rows = await snapshots.list({ from: '2026-12-04', to: '2026-12-04' });
  assert.equal(rows.length, 18);
  assert.deepEqual(Object.keys(rows[0]).slice(0, 3), ['snapshot', 'takenAt', 'marketDate']);
  assert.ok(toCsv(rows).split('\n')[0].includes('returnYes'));
  assert.equal((await snapshots.list({ from: '2026-11-10', to: '2026-12-04', type: 'fills' })).length, 2);
  await assert.rejects(snapshots.list({ from: '2026-10-01', to: '2026-12-04' }), /at most 31 days/);
});

test('flattened rows carry the readings, decision and research once per line', () => {
  const item = snapshotItem({ board: board(), row: row(), event: 'KXGOLDD-26DEC0417', duration: 'daily', markets: ladder(), kind: 'open',
    takenAt: new Date('2026-12-04T15:00:00Z'), recordKey: 'k' });
  const [first] = flattenSnapshots([item]);
  assert.deepEqual([first.trade, first.decisionSized, first.decisionUsdPoints, first.researchAgree, first.strike], ['BULLISH', true, 1, 2, 4000]);
  assert.equal(first.research, undefined);
});
