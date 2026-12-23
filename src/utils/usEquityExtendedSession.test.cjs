const test = require('node:test');
const assert = require('node:assert/strict');
const { activeExtendedQuote, lastClosedSession, usEquityExtendedSession } = require('./usEquityExtendedSession.cjs');

const at = (text) => Date.parse(text);
const session = (text) => usEquityExtendedSession(at(text))?.session ?? null;

test('each part of a trading day has its own session', () => {
  assert.equal(session('2026-12-22T04:00:00-05:00'), 'extended');
  assert.equal(session('2026-12-22T09:29:59-05:00'), 'extended');
  assert.equal(session('2026-12-22T09:30:00-05:00'), null);
  assert.equal(session('2026-12-22T15:59:59-05:00'), null);
  assert.equal(session('2026-12-22T16:00:00-05:00'), 'extended');
  assert.equal(session('2026-12-22T19:59:59-05:00'), 'extended');
  assert.equal(session('2026-12-22T20:00:00-05:00'), null);
  assert.equal(session('2026-12-22T21:00:00-05:00'), 'overnight');
  assert.equal(session('2026-12-23T03:59:59-05:00'), 'overnight');
});

test('weekends, holidays and early closes follow the exchange calendar', () => {
  assert.equal(session('2026-12-18T22:00:00-05:00'), null); // Friday night
  assert.equal(session('2026-12-20T22:00:00-05:00'), 'overnight'); // Sunday night
  assert.equal(session('2026-12-24T14:00:00-05:00'), 'extended'); // 13:00 close on Christmas Eve
  assert.equal(session('2026-12-24T17:30:00-05:00'), null);
  assert.equal(session('2026-12-24T22:00:00-05:00'), null); // Christmas follows
  assert.equal(session('2026-12-25T10:00:00-05:00'), null);
  assert.equal(session('2026-12-01T22:00:00-05:00'), null); // before overnight trading began
});

test('a session starts when it opened, across midnight too', () => {
  assert.equal(usEquityExtendedSession(at('2026-12-23T01:15:30-05:00')).startedAt, at('2026-12-22T21:00:00-05:00'));
  assert.equal(usEquityExtendedSession(at('2026-12-22T17:10:00-05:00')).startedAt, at('2026-12-22T16:00:00-05:00'));
});

test('only a trade from the running session counts', () => {
  const now = at('2026-12-22T23:00:00-05:00');
  const quote = { session: 'overnight', price: 101, officialClose: 100, timestamp: '2026-12-23T03:30:00Z' };
  assert.equal(activeExtendedQuote(quote, now), quote);
  assert.equal(activeExtendedQuote({ ...quote, timestamp: '2026-12-23T00:30:00Z' }, now), null);
  assert.equal(activeExtendedQuote({ ...quote, session: 'extended' }, now), null);
  assert.equal(activeExtendedQuote(quote, at('2026-12-23T10:00:00-05:00')), null);
});

test('the last closed session skips weekends and waits for the close', () => {
  assert.equal(lastClosedSession(at('2026-12-22T15:00:00-05:00')), '2026-12-21');
  assert.equal(lastClosedSession(at('2026-12-22T16:00:00-05:00')), '2026-12-22');
  assert.equal(lastClosedSession(at('2026-12-20T22:00:00-05:00')), '2026-12-18');
});
