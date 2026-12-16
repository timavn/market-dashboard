'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readAccountFileForUpdate } = require('./accountStoreFile.cjs');
const intraday = require('./intradayAccountValues.cjs');
const nav = require('./ibkrFlexNavHistory.cjs');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'account-store-'));
const MONDAY = Date.parse('2026-12-07T15:02:00Z');

for (const [name, file, write] of [
  ['intraday readings', 'intraday-values.json', (dataDir) => intraday.record('U1', 1000, { at: MONDAY, dataDir })],
  ['daily values', 'nav-history.json', (dataDir) => nav.recordSkipped('2026-12-25', 'holiday', { dataDir })],
]) {
  test(`${name}: a cut-off file is kept aside, never written over`, () => {
    const dataDir = tempDir();
    const cutOff = '{"version":1,"accounts":{"U1":{"2026-12-04":{"10:00":9';
    fs.writeFileSync(path.join(dataDir, file), cutOff);
    write(dataDir);
    const kept = fs.readdirSync(dataDir).filter((entry) => entry.startsWith(`${file}.damaged-`));
    assert.equal(kept.length, 1);
    assert.equal(fs.readFileSync(path.join(dataDir, kept[0]), 'utf8'), cutOff);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')));
  });

  test(`${name}: a file that cannot be read stops the write`, () => {
    const dataDir = tempDir();
    fs.mkdirSync(path.join(dataDir, file)); // reading a folder fails with EISDIR, not ENOENT
    assert.throws(() => write(dataDir), { code: 'EISDIR' });
    assert.equal(fs.statSync(path.join(dataDir, file)).isDirectory(), true);
  });
}

test('reading a damaged file for display changes nothing on disk', () => {
  const dataDir = tempDir();
  fs.writeFileSync(path.join(dataDir, 'nav-history.json'), '{"days":');
  assert.deepEqual(nav.navHistory('U1', { dataDir }), []);
  assert.deepEqual(intraday.readings('U1', { dataDir }), {});
  assert.deepEqual(fs.readdirSync(dataDir), ['nav-history.json']);
  assert.equal(readAccountFileForUpdate(path.join(dataDir, 'missing.json')), null);
});
