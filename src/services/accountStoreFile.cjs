'use strict';

// The account-history files under data/ibkr-flex hold readings nobody can fetch again, so a file that cannot be read
// is never treated as an empty one and written over: a damaged file is set aside under a dated name first, and any
// other read error stops the write.

const fs = require('fs');
const path = require('path');

/** Parsed contents, or null when there is no file. Throws when the file exists but cannot be read or parsed. */
function readAccountFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* Reported below. */ }
  throw Object.assign(new Error(`${path.basename(file)} is damaged`), { code: 'ACCOUNT_FILE_DAMAGED' });
}

/** Contents to add to. A damaged file is kept beside the new one as <name>.damaged-<time>. */
function readAccountFileForUpdate(file, { log = console } = {}) {
  try {
    return readAccountFile(file);
  } catch (error) {
    if (error.code !== 'ACCOUNT_FILE_DAMAGED') throw error;
    const kept = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(file, kept);
    log.warn?.(`[account-store] ${error.message}; kept as ${path.basename(kept)} and started a new file`);
    return null;
  }
}

/** Replace the file in one step, on disk before the old one goes: the Mac can lose power mid-write. */
function writeAccountFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  const handle = fs.openSync(temporary, 'w', 0o600);
  try {
    fs.writeFileSync(handle, text);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temporary, file);
}

module.exports = { readAccountFile, readAccountFileForUpdate, writeAccountFile };
