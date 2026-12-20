'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { threadId } = require('node:worker_threads');
const { retainMarketDailyReference, validateMarketDailyReference } = require('../utils/marketDailyReference.cjs');
// Runtime state lives in a folder git has never tracked, so switching branches cannot overwrite it.
const DEFAULT_REFERENCE_PATH = path.join(process.cwd(), 'data', 'runtime-reference', 'market-daily-v1.json');
const LEGACY_REFERENCE_PATH = path.join(process.cwd(), 'data', 'market-daily', 'last-verified-v1.json');

function createMarketDailyReferenceStore({ referencePath = DEFAULT_REFERENCE_PATH, legacyReferencePath = referencePath === DEFAULT_REFERENCE_PATH ? LEGACY_REFERENCE_PATH : null, now = Date.now } = {}) {
  return {
    read() {
      if (!referencePath) return null;
      try {
        // The first start after the move carries the retained reference forward from the old tracked file.
        const source = legacyReferencePath && !fs.existsSync(referencePath) ? legacyReferencePath : referencePath;
        const stored = JSON.parse(fs.readFileSync(source, 'utf8'));
        return stored.schemaVersion === 1 ? retainMarketDailyReference(stored.snapshot, Number(now())) : null;
      } catch { return null; }
    },
    write(snapshot) {
      const verified = validateMarketDailyReference(snapshot, Number(now()));
      if (!referencePath || !verified) return;
      try {
        fs.mkdirSync(path.dirname(referencePath), { recursive: true, mode: 0o700 });
        const temporary = `${referencePath}.${process.pid}.${threadId}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ schemaVersion: 1, snapshot: verified }), { mode: 0o600 });
        fs.renameSync(temporary, referencePath);
      } catch (error) {
        // An unwritable reference store must not hide verified data.
        console.warn(`[market-daily-reference] snapshot not saved: ${error.message}`);
      }
    },
  };
}

module.exports = { createMarketDailyReferenceStore, DEFAULT_REFERENCE_PATH };
