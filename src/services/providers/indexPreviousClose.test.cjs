const test = require('node:test');
const assert = require('node:assert/strict');
const { createIndexQuoteCorrection } = require('./yahoo/indexPreviousClose.cjs');
const { parseCnbcQuote } = require('./cnbcQuotes.cjs');

const seconds = (text) => Date.parse(text) / 1000;
const meta = (overrides = {}) => ({ symbol: '^RUT', instrumentType: 'INDEX', exchangeTimezoneName: 'America/New_York',
  regularMarketPrice: 2676.87, regularMarketTime: seconds('2026-12-22T16:30:00-05:00'), chartPreviousClose: 2687.17, ...overrides });
const correction = ({ closes = [2687.17, 2695.66, 2676.87], cnbc = {}, calls = [] } = {}) => createIndexQuoteCorrection({
  httpClient: { get: async () => { calls.push('bars'); return { data: { chart: { result: [{ meta: { symbol: '^RUT', exchangeTimezoneName: 'America/New_York' },
    timestamp: ['18', '21', '22'].map((day) => seconds(`2026-12-${day}T09:30:00-05:00`)), indicators: { quote: [{ close: closes }] } }] } } }; } },
  readCnbc: async () => cnbc,
});

test('an index is compared with the session before, not Yahoo’s close from two sessions back', async () => {
  const calls = [];
  const correct = correction({ calls });
  assert.equal((await correct('^RUT', meta())).previousClose, 2695.66);
  await correct('^RUT', meta());
  assert.equal(calls.length, 1);
});

test('a missing bar takes the published close only when it is not one of the older closes', async () => {
  assert.equal((await correction({ closes: [2687.17, null, 2676.87] })('^RUT', meta({ chartPreviousClose: 2695.66 }))).previousClose, 2695.66);
  assert.equal((await correction({ closes: [2687.17, null, 2676.87] })('^RUT', meta())).previousClose, null);
});

test('CNBC fills a missing bar, and stands in while Yahoo is a session behind', async () => {
  const reading = { price: 2676.87, previousClose: 2695.66, sessionDate: '2026-12-22', timestamp: '2026-12-22T21:30:00.000Z' };
  assert.equal((await correction({ closes: [2687.17, null, 2676.87], cnbc: { '.RUT': reading } })('^RUT', meta())).previousClose, 2695.66);
  const behind = await correction({ cnbc: { '.RUT': reading } })('^RUT', meta({ regularMarketTime: seconds('2026-12-21T16:30:00-05:00') }));
  assert.deepEqual(behind, { price: 2676.87, previousClose: 2695.66, timestamp: reading.timestamp, source: 'cnbc' });
});

test('stocks, funds and the dollar index keep Yahoo’s figure, which is right for them', async () => {
  assert.equal(await correction()('AAPL', meta({ instrumentType: 'EQUITY' })), null);
  assert.equal(await correction()('DX-Y.NYB', meta()), null);
});

test('a CNBC reading without its time gives no previous close: the day has already rolled over', () => {
  const row = { symbol: '.GDAXI', last: '25,939.93', change: 'UNCH', last_time: '2026-12-22' };
  assert.equal(parseCnbcQuote(row).previousClose, null);
  assert.equal(parseCnbcQuote({ ...row, change: '-31.09', last: '7,318.07', last_time: '2026-12-22T16:36:55.000-0500' }).previousClose.toFixed(2), '7349.16');
});
