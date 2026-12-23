const test = require('node:test');
const assert = require('node:assert/strict');
const { createExtendedHoursQuotes, futuresContract } = require('./extendedHoursQuotes.cjs');

const NOW = Date.parse('2026-12-22T23:40:00-05:00');
const seconds = (text) => Date.parse(text) / 1000;
const futuresClient = (calls = []) => ({ get: async (url, { params }) => {
  calls.push(`${url.split('/').at(-1)} ${params.interval}`);
  return { data: { chart: { result: [{ meta: { symbol: 'ESH27.CME', regularMarketPrice: 7350, regularMarketTime: seconds('2026-12-22T23:35:00-05:00') },
    timestamp: ['15:50', '15:55', '16:00'].map((time) => seconds(`2026-12-22T${time}:00-05:00`)),
    indicators: { quote: [{ close: [7490, 7500, 7600] }] } }] } } };
} });
const readCnbc = async () => ({
  TLT: { price: 80, extended: { price: 79.6, timestamp: '2026-12-23T04:30:00Z' } },
  XLC: { price: 116.23, extended: { price: 116.25, timestamp: '2026-12-23T00:17:00Z' } },
  'BRK.B': { price: 500, extended: { price: 505, timestamp: '2026-12-23T04:30:00Z' } },
});
const service = (options = {}) => createExtendedHoursQuotes({ httpClient: futuresClient(options.calls), readCnbc, now: () => options.now ?? NOW });
const spx = { symbol: 'SPX', secType: 'IND', price: '7300', timestamp: '2026-12-22T21:36:55Z' };

test('an index is implied from its futures’ move since the cash close, and its official price is untouched', async () => {
  const [row] = await service().attach([spx]);
  assert.equal(row.price, '7300');
  assert.equal(row.extended.price, 7300 * (7350 / 7500));
  assert.equal(row.extended.implied, true);
  assert.equal(row.extended.session, 'overnight');
  assert.match(row.extended.basis, /ESH27/);
  assert.equal(row.extended.executable, false);
});

test('an index whose official close is not the latest session’s implies nothing', async () => {
  const [old, midday] = await service().attach([{ ...spx, timestamp: '2026-12-21T21:36:55Z' }, { ...spx, timestamp: '2026-12-22T18:00:00Z' }]);
  assert.equal(old.extended, undefined);
  assert.equal(midday.extended, undefined);
});

test('a fund shows its own trade only once it has traded in the running session', async () => {
  const [tlt, xlc, yieldRow] = await service().attach([{ symbol: 'TLT', secType: 'ETF', price: '80' }, { symbol: 'XLC', secType: 'ETF', price: '116.23' },
    { symbol: 'UST10Y', secType: 'IND', price: '5.01' }]);
  assert.equal(tlt.extended.price, 79.6);
  assert.equal(xlc.extended, undefined);
  assert.equal(yieldRow.extended, undefined);
  assert.deepEqual(Object.keys(await service().forTickers(['BRK B', 'TLT'])), ['BRK B', 'TLT']);
});

test('nothing is asked for or added during regular hours', async () => {
  const calls = [];
  const rows = [spx];
  assert.equal(await service({ calls, now: Date.parse('2026-12-22T11:00:00-05:00') }).attach(rows), rows);
  assert.deepEqual(calls, []);
});

test('the futures price at the close is read once and the latest is shared for half a minute', async () => {
  const calls = [];
  const quotes = service({ calls });
  await quotes.attach([spx]);
  await quotes.attach([spx]);
  assert.deepEqual(calls.sort(), ['ESH27.CME 1d', 'ESH27.CME 5m']);
});

test('the futures contract rolls on the Monday of expiry week', () => {
  const es = { root: 'ES', exchange: 'CME' };
  assert.equal(futuresContract(es, '2026-12-13'), 'ESZ26.CME');
  assert.equal(futuresContract(es, '2026-12-14'), 'ESH27.CME');
  assert.equal(futuresContract(es, '2027-01-05'), 'ESH27.CME');
  assert.equal(futuresContract(es, '2027-04-01'), 'ESM27.CME');
});

test('a trade made before midnight stays until the session ends, though CNBC drops its time at midnight', async () => {
  let time = NOW;
  let extended = { price: 79.6, timestamp: '2026-12-23T04:30:00Z' };
  const quotes = createExtendedHoursQuotes({ readCnbc: async () => ({ TLT: { price: 80, extended } }), now: () => time });
  assert.equal((await quotes.forTickers(['TLT'])).TLT.price, 79.6);
  time = Date.parse('2026-12-23T00:10:00-05:00');
  extended = null;
  const kept = (await quotes.forTickers(['TLT'])).TLT;
  assert.equal(kept.price, 79.6);
  assert.equal(kept.timestamp, '2026-12-23T04:30:00Z');
  time = Date.parse('2026-12-23T04:05:00-05:00');
  assert.deepEqual(await quotes.forTickers(['TLT']), {});
});
