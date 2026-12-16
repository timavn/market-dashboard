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

test('holidays record nothing and an early close ends the session at 1pm', () => {
  const at = (text) => values.inSession(Date.parse(text));
  assert.equal(at('2026-12-24T17:55:00Z'), true); // 12:55pm Christmas Eve
  assert.equal(at('2026-12-24T18:00:00Z'), true); // 1pm
  assert.equal(at('2026-12-24T18:05:00Z'), false);
  assert.equal(at('2026-12-25T16:00:00Z'), false); // Christmas Day, a Friday
  assert.equal(at('2026-12-28T20:55:00Z'), true);
});

test('a frozen value is left out of the chart and stays in the file', () => {
  const dataDir = tempDir();
  const mark = (index) => `${String(10 + Math.floor(index / 12)).padStart(2, '0')}:${String((index % 12) * 5).padStart(2, '0')}`;
  const day = (list) => Object.fromEntries(list.map((value, index) => [mark(index), value]));
  const accounts = { U1: {
    '2026-12-14': day(Array(30).fill(500)), // never moved
    '2026-12-15': day([501, 502, ...Array(12).fill(503), 504]), // stuck for an hour, then recovered
    '2026-12-16': day([505, 505, 505, 506]), // quiet, not stuck
  } };
  fs.writeFileSync(path.join(dataDir, 'intraday-values.json'), JSON.stringify({ version: 1, accounts }));
  const read = values.readings('U1', { dataDir });
  assert.deepEqual(Object.keys(read), ['2026-12-15', '2026-12-16']);
  assert.deepEqual(read['2026-12-15'].map((row) => row.value), [501, 502, 503, 504]);
  assert.equal(read['2026-12-16'].length, 4);
  values.record('U1', 507, { at: Date.parse('2026-12-17T15:00:00Z'), dataDir });
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'intraday-values.json'), 'utf8'));
  assert.deepEqual(stored.accounts.U1['2026-12-14'], accounts.U1['2026-12-14']);
});
