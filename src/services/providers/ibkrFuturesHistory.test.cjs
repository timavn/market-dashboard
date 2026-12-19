const test = require('node:test');
const assert = require('node:assert/strict');
const { createIbkrFuturesHistory, ibkrContract } = require('./ibkrFuturesHistory.cjs');

const bar = (date, close, volume = 10) => ({ date, open: close, high: close + 1, low: close - 1, close, volume });
const reply = (localSymbol, bars, lastTradeDateOrContractMonth = '20261224') => ({ ok: true, source: 'ibkr', bars, contract: { localSymbol, lastTradeDateOrContractMonth } });
const at = (iso) => () => Date.parse(iso);

test('a contract symbol names its root and delivery month at IBKR', () => {
  assert.deepEqual(ibkrContract('MSLZ26.CME'), { symbol: 'MSL', secType: 'FUT', exchange: 'CME', currency: 'USD', lastTradeDateOrContractMonth: '202612' });
  assert.equal(ibkrContract('METF27.CME').lastTradeDateOrContractMonth, '202701');
  assert.deepEqual(ibkrContract('BTCZ26.CME'), { symbol: 'BRR', multiplier: '5', secType: 'FUT', exchange: 'CME', currency: 'USD', lastTradeDateOrContractMonth: '202612' });
  assert.equal(ibkrContract('ETHZ26.CME').symbol, 'ETHUSDRR');
  assert.deepEqual(ibkrContract('MNGF27.NYM'), { symbol: 'MHNG', secType: 'FUT', exchange: 'NYMEX', currency: 'USD', lastTradeDateOrContractMonth: '202701' });
  assert.throws(() => ibkrContract('BTC-USD'), /No IBKR contract/);
});

test('only completed sessions are kept, on a weekday and over a weekend', async () => {
  const bars = [bar('2026-12-17', 58.05, 1179), bar('2026-12-18', 56.75, 581), bar('2026-12-21', 57)];
  const load = (iso) => createIbkrFuturesHistory({ request: async () => reply('MSLZ6', bars), clock: at(iso) })('MSLZ26.CME');
  assert.deepEqual(await load('2026-12-18T17:30:00Z'), { bars: [{ date: '2026-12-17', rawClose: 58.05, rawHigh: 59.05, rawLow: 57.05, volume: 1179 }] });
  assert.deepEqual((await load('2026-12-20T17:30:00Z')).bars.map((item) => item.date), ['2026-12-17', '2026-12-18']);
});

test('requests go one at a time, and an outage fails the rest at once until the wait is over', async () => {
  let now = Date.parse('2026-12-18T17:30:00Z');
  let down = true;
  let open = 0;
  let calls = 0;
  const load = createIbkrFuturesHistory({ clock: () => now, request: async (path, { body }) => {
    calls += 1;
    open += 1;
    assert.equal(open, 1);
    assert.equal(path, '/historical');
    assert.equal(body.useRth, false);
    await new Promise((resolve) => { setTimeout(resolve, 1); });
    open -= 1;
    if (down) throw new Error('timeout');
    return reply(`${body.instrument.symbol}Z6`, [bar('2026-12-17', 1)]);
  } });
  const symbols = ['MBTZ26.CME', 'METZ26.CME', 'MSLZ26.CME'];
  assert.ok((await Promise.allSettled(symbols.map(load))).every((item) => item.status === 'rejected'));
  assert.equal(calls, 1);
  down = false;
  now += 60_000;
  await assert.rejects(load('MBTZ26.CME'), /unavailable/);
  now += 5 * 60_000;
  assert.ok((await Promise.allSettled(symbols.map(load))).every((item) => item.status === 'fulfilled'));
  assert.equal(calls, 4);
});

test('an unlisted month fails alone, and another contract is never taken for the one asked', async () => {
  const load = createIbkrFuturesHistory({ clock: at('2026-12-18T17:30:00Z'), request: async (path, { body }) => {
    if (body.instrument.symbol === 'MLN') return { ok: false, message: 'Could not qualify contract', bars: [] };
    return reply(`${body.instrument.symbol}${body.instrument.symbol === 'MXL' ? 'H7' : 'Z6'}`, [bar('2026-12-17', 1)]);
  } });
  await assert.rejects(load('MLNF27.CME'), /qualify/);
  await assert.rejects(load('MXLZ26.CME'), /another contract/);
  assert.equal((await load('MXPZ26.CME')).bars.length, 1);
});

test('January gas stops trading in December and is still the January contract', async () => {
  const load = (localSymbol, lastTrade) => createIbkrFuturesHistory({ clock: at('2026-12-18T17:30:00Z'),
    request: async () => reply(localSymbol, [bar('2026-12-17', 3.607)], lastTrade) })('MNGF27.NYM');
  assert.equal((await load('MNGF7', '20261228')).bars.length, 1);
  await assert.rejects(load('MNGG7', '20270126'), /another contract/);
});
