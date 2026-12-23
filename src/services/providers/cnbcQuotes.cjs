'use strict';

// CNBC's public quote service: many symbols in one request, with trades from outside regular hours.
const CNBC_QUOTE_URL = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol';
const BATCH = 50;

const numeric = (value) => {
  const text = String(value ?? '').replace(/[,%]/g, '').trim();
  return text !== '' && Number.isFinite(Number(text)) ? Number(text) : null;
};
const zoned = (value) => (/T\d{2}:\d{2}.*[+-]\d{4}$/.test(String(value || '')) ? Date.parse(value) : NaN);

function parseCnbcQuote(row) {
  const price = numeric(row?.last);
  if (!row?.symbol || !(price > 0)) return null;
  const observedAt = zoned(row.last_time);
  // After a rollover CNBC sends a bare date, calls the day unchanged and repeats the close as the previous one, so
  // only a reading with its time says what the session before closed at. The change is right even when the
  // published previous close has already rolled.
  const change = row.change === 'UNCH' ? 0 : numeric(row.change);
  const extendedPrice = numeric(row.ExtendedMktQuote?.last);
  const extendedAt = zoned(row.ExtendedMktQuote?.last_time);
  return {
    symbol: row.symbol,
    price,
    // The exchange's own date; CNBC's offsets are not reliable for every market.
    sessionDate: String(row.last_time || '').slice(0, 10) || null,
    timestamp: Number.isFinite(observedAt) ? new Date(observedAt).toISOString() : null,
    previousClose: Number.isFinite(observedAt) && change !== null && price - change > 0 ? price - change : null,
    extended: extendedPrice > 0 && Number.isFinite(extendedAt)
      ? { price: extendedPrice, timestamp: new Date(extendedAt).toISOString() } : null,
  };
}

/** Readings by CNBC symbol; a symbol CNBC does not know is left out. */
async function fetchCnbcQuotes(symbols, { httpClient = require('axios'), timeoutMs = 6000 } = {}) {
  const batches = [];
  for (let index = 0; index < symbols.length; index += BATCH) batches.push(symbols.slice(index, index + BATCH));
  const quotes = {};
  await Promise.all(batches.map(async (batch) => {
    const response = await httpClient.get(CNBC_QUOTE_URL, {
      params: { symbols: batch.join('|'), requestMethod: 'itv', noform: 1, partnerId: 2, fund: 1, exthrs: 1, output: 'json' },
      timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    const rows = response?.data?.FormattedQuoteResult?.FormattedQuote;
    for (const row of Array.isArray(rows) ? rows : []) {
      const quote = parseCnbcQuote(row);
      if (quote) quotes[quote.symbol] = quote;
    }
  }));
  return quotes;
}

module.exports = { fetchCnbcQuotes, parseCnbcQuote };
