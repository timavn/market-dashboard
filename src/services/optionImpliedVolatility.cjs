'use strict';

// IBKR's 30-day implied volatility per security, from the daily history the sidecar keeps on disk
// (scripts/ibkr_sidecar/option_volatility.py). Read-only: nothing here asks IBKR for anything.

const fs = require('fs/promises');
const path = require('path');

const HISTORY_FILE = path.join(__dirname, '../../data/runtime-reference/option-volatility-history.json');
// Long enough for a holiday weekend; an older reading is not today's market.
const MAX_AGE_DAYS = 7;
const MAX_SYMBOLS = 50;
const SYMBOL = /^[A-Z][A-Z0-9.]{0,9}$/;

/** symbol -> { value, asOf }, for the requested securities that have a recent reading. */
function latestImplied(history, symbols, now = Date.now()) {
  return Object.fromEntries(symbols.flatMap((symbol) => {
    const [asOf, value] = history?.[symbol]?.implied?.at(-1) || [];
    const age = (now - Date.parse(`${asOf}T00:00:00Z`)) / 86_400_000;
    return value > 0 && age <= MAX_AGE_DAYS ? [[symbol, { value, asOf }]] : [];
  }));
}

/** GET /api/options/implied-volatility?symbols=QQQ,TLT */
function createImpliedVolatilityHandler({ file = HISTORY_FILE, now = Date.now } = {}) {
  return async (req, res) => {
    const symbols = [...new Set(String(req.query.symbols || '').toUpperCase().split(',').map((symbol) => symbol.trim()).filter(Boolean))];
    if (!symbols.length || symbols.length > MAX_SYMBOLS || !symbols.every((symbol) => SYMBOL.test(symbol))) {
      return res.status(400).json({ error: 'invalid_symbols' });
    }
    try {
      return res.json({ source: 'ibkr', implied: latestImplied(JSON.parse(await fs.readFile(file, 'utf8')), symbols, now()) });
    } catch (error) {
      console.error('[option-implied-volatility]', error.message);
      return res.status(503).json({ error: 'Implied volatility unavailable' });
    }
  };
}

module.exports = { createImpliedVolatilityHandler, latestImplied };
