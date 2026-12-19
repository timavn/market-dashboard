// Many last prices in a few requests: Yahoo's spark endpoint takes up to 20 symbols and leaves out any it does not know.
// Prices are exchange-delayed and informational; nothing here supplies an executable quote.
const SPARK_URL = 'https://query1.finance.yahoo.com/v7/finance/spark';
const BATCH = 20;
const CONCURRENT = 5;

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** One symbol's reading, or null without both a price and the time it traded. */
function sparkQuote(entry) {
  const meta = entry?.response?.[0]?.meta;
  const price = finite(meta?.regularMarketPrice);
  const at = finite(meta?.regularMarketTime);
  if (price === null || price <= 0 || at === null) return null;
  const previousClose = finite(meta.chartPreviousClose) ?? finite(meta.previousClose);
  return { mark: price, previousClose: previousClose > 0 ? previousClose : null, volume: finite(meta.regularMarketVolume),
    timestamp: new Date(at * 1000).toISOString(), source: 'yahoo' };
}

/** { quotes: { [symbol]: reading }, failed: symbols whose request failed }. Throws only when every request fails. */
async function fetchYahooSparkQuotes({ symbols, httpClient = require('axios'), timeoutMs = 8000 }) {
  const batches = [];
  for (let index = 0; index < symbols.length; index += BATCH) batches.push(symbols.slice(index, index + BATCH));
  const quotes = {};
  const failed = [];
  let lastError = null;
  const read = async (batch) => {
    try {
      const response = await httpClient.get(SPARK_URL, { params: { symbols: batch.join(','), range: '1d', interval: '1d' },
        timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0' } });
      for (const entry of response.data?.spark?.result || []) {
        const quote = sparkQuote(entry);
        if (quote) quotes[entry.symbol] = quote;
      }
    } catch (error) {
      lastError = error;
      failed.push(...batch);
    }
  };
  for (let index = 0; index < batches.length; index += CONCURRENT) await Promise.all(batches.slice(index, index + CONCURRENT).map(read));
  if (symbols.length && failed.length === symbols.length) throw lastError;
  return { quotes, failed };
}

module.exports = { fetchYahooSparkQuotes, sparkQuote };
