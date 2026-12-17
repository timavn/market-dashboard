const { validateQuoteObservation } = require('./quoteContract.cjs');

/**
 * Map canonical quote to legacy API shape used by dashboard components.
 * @param {import('./normalizeQuote').normalizeQuote extends Function ? ReturnType<import('./normalizeQuote').normalizeQuote> : object} canonical
 */
function toLegacyQuote(canonical) {
  if (!canonical || !canonical.valid || (canonical.observation && !validateQuoteObservation(canonical).valid)) {
    return null;
  }
  const mark = canonical.mark;
  const close = canonical.close;
  const change = close != null && mark != null ? mark - close : null;
  const changePercent = close > 0 && change != null ? (change / close) * 100 : null;
  // A coin asked for by its explicit symbol (XRP-USD) carries no secType; under $10 a cent is a
  // large share of its price, so it keeps four places.
  const cheapCoin = /-USD$/.test(String(canonical.providerSymbol || canonical.symbol || '')) && mark != null && Math.abs(mark) < 10;
  // A currency pair's daily move is mostly in its third and fourth decimals (EUR/USD 1.0688).
  // Asked for by its plain symbol, only Yahoo's name for it (EURUSD=X) says it is one.
  const currencyPair = String(canonical.secType || '').toUpperCase() === 'CASH' || /=X$/.test(String(canonical.providerSymbol || ''));
  // Copper, gas and gasoline futures tick in fractions of a cent, as does anything under a dollar.
  const future = String(canonical.secType || '').toUpperCase() === 'FUT' || /=F$/.test(String(canonical.providerSymbol || ''));
  const size = mark == null ? Infinity : Math.abs(mark);
  const fourPlaces = cheapCoin || currencyPair || (future && size < 10) || size < 1;
  const priceText = (value) => value == null ? null
    : canonical.secType === 'CRYPTO' ? String(value) : value.toFixed(fourPlaces ? 4 : 2);

  return {
    symbol: canonical.symbol,
    price: priceText(mark),
    change: priceText(change),
    changePercent: changePercent == null ? null : changePercent.toFixed(2),
    previousClose: priceText(close),
    connectionGeneration: canonical.connectionGeneration,
    accountId: canonical.accountId,
    providerSymbol: canonical.providerSymbol,
    providerRootSymbol: canonical.providerRootSymbol,
    lastTradeDateOrContractMonth: canonical.lastTradeDateOrContractMonth,
    tradingClass: canonical.tradingClass,
    multiplier: canonical.multiplier,
    secType: canonical.secType,
    observedAt: canonical.observedAt,
    receivedAt: canonical.receivedAt,
    expiresAt: canonical.expiresAt,
    observation: canonical.observation,
    timestamp: canonical.timestamp,
    source: canonical.source,
    mark: canonical.mark,
    mid: canonical.mid,
    conid: canonical.conid,
    dataType: canonical.dataType,
    warning: canonical.warning,
    bid: canonical.bid,
    ask: canonical.ask,
    last: canonical.last,
    currency: canonical.currency,
    exchange: canonical.exchange,
    entitlementStatus: canonical.entitlementStatus,
  };
}

module.exports = { toLegacyQuote };
