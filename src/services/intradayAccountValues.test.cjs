'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const values = require('./intradayAccountValues.cjs');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'intraday-values-'));
// 2026-12-07 is a Monday; 15:02 UTC is 10:02 Eastern.
const MONDAY_10_02 = Date.parse('2026-12-07T15:02:00Z');

test('readings land on their five-minute mark during the session only', () => {
  const dataDir = tempDir();
  assert.equal(values.record('U1', 1000, { at: MONDAY_10_02, dataDir }), true);
  assert.equal(values.record('U1', 1001, { at: Date.parse('2026-12-07T13:00:00Z'), dataDir }), false); // 8am
  assert.equal(values.record('U1', 1002, { at: Date.parse('2026-12-06T15:00:00Z'), dataDir }), false); // Sunday
  assert.equal(values.record('U1', 1003, { at: Date.parse('2026-12-07T21:00:00Z'), dataDir }), true); // 4pm
  assert.deepEqual(values.readings('U1', { dataDir }), { '2026-12-07': [{ time: '10:00', value: 1000 }, { time: '16:00', value: 1003 }] });
});

test('a stale or missing sidecar summary records nothing', async () => {
  const dataDir = tempDir();
  const reply = (updatedAt, value = 5000, account = 'U1') => async () => ({ ok: true, summary: { account, NetLiquidation: value, updated_at: updatedAt } });
  assert.equal((await values.captureOnce({ accountId: 'U1', request: reply('2026-12-07T14:40:00Z'), now: MONDAY_10_02, dataDir })).recorded, false);
  assert.equal((await values.captureOnce({ accountId: 'U1', request: reply('2026-12-07T15:00:00Z', 5000, 'U2'), now: MONDAY_10_02, dataDir })).recorded, false);
  assert.equal((await values.captureOnce({ accountId: 'U1', request: async () => ({ ok: false, summary: {} }), now: MONDAY_10_02, dataDir })).recorded, false);
  assert.equal((await values.captureOnce({ accountId: 'U1', request: reply('2026-12-07T15:00:00Z'), now: MONDAY_10_02, dataDir })).recorded, true);
  assert.deepEqual(values.readings('U1', { dataDir })['2026-12-07'], [{ time: '10:00', value: 5000 }]);
});
