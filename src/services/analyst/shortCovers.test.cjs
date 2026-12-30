const test = require('node:test');
const assert = require('node:assert/strict');
const { callTime, coveredSince, coversFromTrades } = require('./shortCovers.cjs');

const messageAt = iso => ((BigInt(Date.parse(iso)) << 20n) | 1n).toString(16);
const trade = extra => ({ symbol: 'EWJ', secType: 'STK', side: 'BUY', openCloseIndicator: 'C', tradeDate: '2026-12-09', executionTime: '2026-12-09T14:39:00.000Z', ...extra });

test('only stock bought to close a short is a cover', () => {
  assert.deepEqual(coversFromTrades([trade(), trade({ side: 'SELL', openCloseIndicator: 'O' }), trade({ openCloseIndicator: 'O' }), trade({ secType: 'OPT' })]),
    [{ symbol: 'EWJ', date: '2026-12-09', at: '2026-12-09T14:39:00.000Z' }]);
  assert.equal(coversFromTrades([trade({ symbol: 'BRK B' })])[0].symbol, 'BRK.B');
});

test('a cover counts only after the call, by the minute on the same day', () => {
  const covers = coversFromTrades([trade()]);
  const call = iso => ({ date: iso.slice(0, 10), sourceMessageId: messageAt(iso) });
  assert.equal(coveredSince(covers, 'EWJ', call('2026-12-07T15:23:00Z')), true);
  assert.equal(coveredSince(covers, 'EWJ', call('2026-12-09T14:30:00Z')), true);
  assert.equal(coveredSince(covers, 'EWJ', call('2026-12-09T15:00:00Z')), false);
  assert.equal(coveredSince(covers, 'HOOD', call('2026-12-07T15:23:00Z')), false);
  assert.equal(coveredSince(null, 'EWJ', call('2026-12-07T15:23:00Z')), false);
});

test('without a trustworthy call time only a later day counts', () => {
  const covers = coversFromTrades([trade()]);
  assert.equal(callTime({ date: '2026-12-09', sourceMessageId: messageAt('2026-11-01T15:00:00Z') }), null);
  assert.equal(coveredSince(covers, 'EWJ', { date: '2026-12-09', sourceMessageId: null }), false);
  assert.equal(coveredSince(covers, 'EWJ', { date: '2026-12-08', sourceMessageId: null }), true);
});
