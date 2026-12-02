'use strict';

// Reads the two things pasted or uploaded by hand into the Analyst's source library that carry product facts:
// the positions export ("current holdings" CSV: ticker, side, the products listing it, entry date, Trend Range)
// and the Top Daily Movers list (ticker, name, products, and a side only when the page prints one).
// Nothing is inferred here: a row keeps exactly what the text prints, and a side that is not printed stays null.

const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/;
const PRODUCT_KEYS = { 'investing ideas': 'investing-ideas', 'signal strength': 'signal-strength', 'etf pro': 'etf-pro',
  'portfolio solutions': 'portfolio-solutions', 'go anywhere': 'go-anywhere' };
const SIDES = { long: 'LONG', short: 'SHORT' };
const money = value => {
  const number = Number(String(value || '').replace(/[$,\s]/g, ''));
  return String(value || '').trim() && Number.isFinite(number) && number > 0 ? number : null;
};
const productKeys = value => String(value || '').split(',').map(name => PRODUCT_KEYS[name.trim().toLowerCase()]).filter(Boolean);

/** One CSV line into cells, honouring quoted cells and doubled quotes. */
function csvCells(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { cell += '"'; index += 1; } else if (char === '"') quoted = false; else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { cells.push(cell); cell = ''; } else cell += char;
  }
  cells.push(cell);
  return cells.map(value => value.trim());
}

const HOLDINGS_HEADER = ['ticker', 'name', 'position', 'product', 'entry date', 'trend range low', 'trend range high'];
/** The positions export, or null when the text is not one. */
function parseHoldingsCsv(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter(line => line.trim());
  const header = csvCells(lines[0] || '').map(cell => cell.toLowerCase());
  if (!HOLDINGS_HEADER.every((name, index) => header[index] === name)) return null;
  const rows = [];
  for (const line of lines.slice(1)) {
    const [ticker, name, position, product, entryDate, low, high] = csvCells(line);
    const symbol = String(ticker || '').toUpperCase();
    const side = SIDES[String(position || '').toLowerCase()] || null;
    const products = productKeys(product);
    if (!TICKER.test(symbol) || !side || !products.length) continue;
    const range = { low: money(low), high: money(high) };
    rows.push({ symbol, name: name || null, side, products, entryDate: /^\d{4}-\d{2}-\d{2}$/.test(entryDate) ? entryDate : null,
      trendRange: range.low !== null && range.high !== null && range.low < range.high ? range : null });
  }
  return rows.length ? { kind: 'positions', rows } : null;
}

const MOVERS_TITLE = /^\s*top daily movers\s*$/im;
const PRICE_LINE = /^(?:(Long|Short)\s+)?\$[\d,]+(?:\.\d+)?\s+([+\-−]\d+(?:\.\d+)?)%$/i;
/** The Top Daily Movers list, or null when the text is not one. Each mover is a ticker line, a name line,
 * one line per product, then the price line, which starts with the side when the page prints it. */
function parseMoversText(text) {
  const body = String(text || '').replace(/\r/g, '');
  if (!MOVERS_TITLE.test(body)) return null;
  const lines = body.split('\n').map(line => line.trim()).filter(Boolean);
  const rows = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!TICKER.test(lines[index])) continue;
    const end = lines.findIndex((line, at) => at > index && PRICE_LINE.test(line));
    // A mover never spans more than a name and a handful of products before its price.
    if (end < 0 || end - index < 2 || end - index > 8 || lines.slice(index + 1, end).some(line => TICKER.test(line) && !PRODUCT_KEYS[line.toLowerCase()])) continue;
    const price = lines[end].match(PRICE_LINE);
    const products = lines.slice(index + 2, end).flatMap(productKeys);
    if (products.length) rows.push({ symbol: lines[index], name: lines[index + 1], products, side: SIDES[String(price[1] || '').toLowerCase()] || null });
    index = end;
  }
  return rows.length ? { kind: 'movers', rows } : null;
}

const parseManualUpload = text => parseHoldingsCsv(text) || parseMoversText(text);

// The day's notes as Manual Text Entry ledger rows, the shape the Lambda stores (aws/lambda/manual_text_entry.py):
// one row per printed line, exactly as printed. The stance book reads these until the stored rows arrive, and
// reads both the same way.
function manualStanceEvents(notes = []) {
  const events = [];
  for (const note of Array.isArray(notes) ? notes : []) {
    const parsed = parseManualUpload(note?.text);
    const date = String(note?.publicationDate || '');
    if (!parsed || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !note.sourceUri) continue;
    parsed.rows.forEach((row, index) => events.push({ entityType: 'ticker', entityId: row.symbol, productKey: 'manual-text-entry', eventType: 'manual_listing',
      fieldPath: `data.rows[${index}]`, marketDate: date, sourceUrl: note.sourceUri, qualityStatus: 'validated',
      excerpt: JSON.stringify({ ticker: row.symbol, name: row.name || null, kind: parsed.kind, side: row.side, products: row.products, entryDate: row.entryDate || null }),
      publishedAt: Number.isFinite(Date.parse(note.createdAt)) ? new Date(note.createdAt).toISOString() : `${date}T00:00:00.000Z` }));
  }
  return events;
}

module.exports = { manualStanceEvents, parseHoldingsCsv, parseManualUpload, parseMoversText };
