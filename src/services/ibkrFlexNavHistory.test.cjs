const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./ibkrFlexNavHistory.cjs');

const statement = (toDate, cash, marketValue) => ({ accounts: [{
  accountId: 'U1', toDate, positions: [{ marketValue }],
  statementOfFunds: [{ description: 'Ending Balance', balance: cash, levelOfDetail: 'BaseCurrency' }],
}] });

test('each statement records its end day per account; a later one replaces it; history comes back in date order', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-history-'));
  store.recordSkipped('2026-12-02', 'flex busy', { dataDir });
  assert.equal(store.recordStatement(statement('2026-12-03', 100, 50), { dataDir }), 1);
  store.recordStatement(statement('2026-12-02', 90, 40), { dataDir });
  store.recordStatement(statement('2026-12-03', 110, 50), { dataDir });
  assert.deepEqual(store.navHistory('U1', { dataDir }), [{ date: '2026-12-02', total: 130 }, { date: '2026-12-03', total: 160 }]);
  assert.deepEqual(store.readStore(dataDir).skipped, {});
  assert.deepEqual(store.navHistory('U2', { dataDir }), []);
});

test('deposits and withdrawals are kept by day, once each, after they leave the statement', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-history-'));
  const funds = (...rows) => ({ accounts: [{ accountId: 'U1', toDate: '2026-12-03', positions: [{ marketValue: 1 }],
    statementOfFunds: [{ description: 'Ending Balance', balance: 1, levelOfDetail: 'BaseCurrency' },
      ...rows.map(([occurredAt, amount, transactionId]) => ({ lineType: amount < 0 ? 'WITH' : 'DEP', occurredAt, amount, transactionId }))] }] });
  const deposit = ['2026-05-18T14:00:00Z', 195000, 'T1'];
  store.recordStatement(funds(deposit, ['2026-07-01T14:00:00Z', -500], ['2026-07-01T14:00:00Z', -500]), { dataDir });
  assert.deepEqual(store.flowHistory('U1', { dataDir }), [{ date: '2026-05-18', amount: 195000 }, { date: '2026-07-01', amount: -500 }, { date: '2026-07-01', amount: -500 }]);
  // The same lines again add nothing; a year on, the deposit has left the statement and is still here.
  assert.equal(store.recordFlows(funds(deposit, ['2026-07-01T14:00:00Z', -500], ['2026-07-01T14:00:00Z', -500]), { dataDir }), 0);
  assert.equal(store.recordFlows(funds(['2027-06-01T14:00:00Z', 1000, 'T9']), { dataDir }), 1);
  assert.deepEqual(store.flowHistory('U1', { dataDir }).map((row) => row.amount), [195000, -500, -500, 1000]);
  assert.deepEqual(store.flowHistory('U2', { dataDir }), []);
  // The daily values file is untouched by it.
  assert.deepEqual(Object.keys(store.readStore(dataDir)), ['version', 'days', 'skipped']);
});
