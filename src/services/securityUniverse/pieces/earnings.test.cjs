'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEarningsPiece, earningsAnswered, emptyEarnings } = require('./earnings.cjs');

const row = (symbol, start, changes = {}) => ({ symbol, quoteType: 'EQUITY', start, end: start, estimated: true, ...changes });
const read = async (rows, symbols, now = '2027-01-01T20:00:00Z') => createEarningsPiece({ now: () => Date.parse(now),
  loadEarningsDates: async () => ({ checkedAt: '2027-01-01T19:59:00Z', rows }) }).loadMany(symbols);

test('a date keeps its New York day and session, and says whether it is estimated', async () => {
  const rows = await read([row('AAPL', '2027-01-28T21:00:00Z'), row('JPM', '2027-01-14T13:30:00Z', { estimated: false })], ['AAPL', 'JPM']);
  assert.deepEqual(rows.get('AAPL').next, { status: 'available', value: { date: '2027-01-28', endDate: null, session: 'after-close', estimated: true },
    source: 'Yahoo Finance', asOf: '2027-01-01T19:59:00Z', reason: null });
  assert.deepEqual(rows.get('JPM').next.value, { date: '2027-01-14', endDate: null, session: 'before-open', estimated: false });
});

test('a date Yahoo does not call confirmed is an estimate; a window keeps both ends; a bare day has no session', async () => {
  const rows = await read([row('A', '2027-02-02T05:00:00Z', { estimated: null }), row('B', '2027-02-01T21:00:00Z', { end: '2027-02-05T21:00:00Z' })], ['A', 'B']);
  assert.deepEqual(rows.get('A').next.value, { date: '2027-02-02', endDate: null, session: null, estimated: true });
  assert.equal(rows.get('B').next.value.endDate, '2027-02-05');
});

test('a fund, a past report and a ticker Yahoo does not know each have a reason and no date', async () => {
  const rows = await read([row('SPY', null, { quoteType: 'ETF' }), row('OLD', '2026-12-31T21:00:00Z'), row('NEW', null)], ['SPY', 'OLD', 'NEW', 'GONE']);
  assert.deepEqual(['SPY', 'OLD', 'NEW', 'GONE'].map(symbol => [rows.get(symbol).next.value, rows.get(symbol).next.reason]),
    [[null, 'not-a-stock'], [null, 'no-date-published'], [null, 'no-date-published'], [null, 'provider-returned-no-quote']]);
  assert.ok([...rows.values()].every(earningsAnswered));
  assert.equal(earningsAnswered(emptyEarnings('piece-unavailable')), false);
  // A report due today still stands that evening in New York.
  assert.equal((await read([row('DAY', '2027-01-01T13:00:00Z')], ['DAY'], '2027-01-02T03:00:00Z')).get('DAY').next.value.date, '2027-01-01');
});

test('a share class is asked for under its listed ticker and answers under the dashboard one', async () => {
  let asked;
  const piece = createEarningsPiece({ loadEarningsDates: async symbols => { asked = symbols; return { checkedAt: null, rows: [row('BRK-B', '2099-02-20T13:00:00Z')] }; } });
  assert.equal((await piece.loadMany(['BRK.B'])).get('BRK.B').next.value.date, '2099-02-20');
  assert.deepEqual(asked, ['BRK-B']);
});
