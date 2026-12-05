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
