// Shared provenance checks for the dashboard's dated, non-executable readings.
const ALLOWED_SOURCES = new Set(['ibkr', 'yahoo', 'fred', 'stooq', 'derived', 'trading_economics',
  'bundesbank', 'japan_mof', 'bank_of_england', 'us_treasury', 'cnbc']);
const VERIFIED_AVAILABILITIES = new Set(['current', 'delayed', 'historical']);
const SYNTHETIC_EVIDENCE = /mock|seed|synthetic|inferred|portfolio-derived|cost-basis/i;
const FAILED_EVIDENCE = /stale|expired|offline|disconnected|cache|not[_ -]?entitled|unentitled/i;

// Spot currencies and metals have no trade prints at IBKR: the quoted market is their price.
const QUOTE_ONLY_TYPES = new Set(['CASH', 'CMDTY']);
const isQuoteOnlyInstrument = (quote) => QUOTE_ONLY_TYPES.has(String(quote?.secType || '').toUpperCase());

// Anything that trades is priced by its last trade, never by the middle of its bid and ask
// (UUP 29.60 x 34.41 on 2026-11-23, shown as up 7.47% on the day while it last traded at 29.94).
const pricedWithoutTrade = (quote) => {
  const positive = (value) => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) > 0;
  if (String(quote?.source || '').toLowerCase() !== 'ibkr' && quote?.source != null) return false;
  if (isQuoteOnlyInstrument(quote)) return false;
  // `price` on a served row is the mark; only a raw quote's `price` is a trade.
  const traded = positive(quote.last) || (!('mark' in quote) && !('mid' in quote) && positive(quote.price));
  return !traded && positive(quote.bid) && positive(quote.ask);
};

const rowTimestamp = (row) => (
  (row?.availability === 'reference' ? row.lastVerifiedAt : null)
    || row?.quoteAsOf || row?.timestamp || row?.asOf || null
);

const hasVerifiedOrigin = (row, now) => {
  const source = String(row?.source || row?.provider || '').trim().toLowerCase();
  const timestamp = Date.parse(String(rowTimestamp(row) || ''));
  const evidence = [row?.source, row?.provider, row?.dataType, row?.quoteMode,
    row?.warning, row?.error, row?.provenance, row?.sourceStatus, row?.freshness].filter(Boolean).join(' ');
  return Boolean(
    row && String(row.symbol || row.ticker || '').trim()
      && row.price !== '' && row.price != null && Number.isFinite(Number(row.price))
      && Number.isFinite(timestamp) && timestamp <= Number(now) + 5 * 60 * 1000
      && ALLOWED_SOURCES.has(source) && !SYNTHETIC_EVIDENCE.test(evidence)
      && !['mock', 'isMock', 'seeded', 'synthetic', 'inferred', 'cacheOnly', 'fromCache']
        .some((key) => row[key] === true || row.meta?.[key] === true)
      && row._cache?.stale !== true && row._cache?.hit !== true
      && !pricedWithoutTrade(row)
  );
};

const hasFailedEvidence = (row) => {
  // Preserve the rejected IBKR attempt when Yahoo supplied a verified quote.
  const rejectedProviderWarning = String(row.source || row.provider || '').toLowerCase() === 'yahoo'
    && /^ibkr\s*:/i.test(String(row.warning || ''));
  return ['stale', 'isStale', 'providerOffline', 'disconnected'].some((key) => row[key] === true)
    || row.connected === false
    || FAILED_EVIDENCE.test([row.dataType, row.error, row.sourceStatus, row.entitlementStatus,
      rejectedProviderWarning ? null : row.warning].filter(Boolean).join(' '));
};

const isVerifiedProviderRow = (row, now = Date.now()) => (
  hasVerifiedOrigin(row, now)
    && VERIFIED_AVAILABILITIES.has(row.availability)
    && !FAILED_EVIDENCE.test(String(row.freshness || ''))
    && !hasFailedEvidence(row)
);

const isRetainedQuoteReference = (row, now = Date.now()) => (
  hasVerifiedOrigin(row, now)
    && row.availability === 'reference'
    && row.displayOnly === true && row.executable === false && row.displayDelayed === true
    && Number.isFinite(Date.parse(String(row.lastVerifiedAt || '')))
    && !hasFailedEvidence(row)
);

const markRetainedReference = (row, reason, now = Date.now()) => {
  if (!isVerifiedProviderRow(row, now) && !isRetainedQuoteReference(row, now)) return null;
  const lastVerifiedAt = rowTimestamp(row);
  return {
    ...row,
    timestamp: lastVerifiedAt,
    quoteAsOf: lastVerifiedAt,
    lastVerifiedAt,
    availability: 'reference',
    freshness: 'refresh-delayed',
    quoteMode: 'last-verified-reference',
    refreshDelayed: true,
    displayDelayed: true,
    displayOnly: true,
    executable: false,
    directNative: false,
    retentionReason: reason || 'provider_refresh_unavailable',
  };
};

module.exports = { isVerifiedProviderRow, isRetainedQuoteReference, markRetainedReference, rowTimestamp, isQuoteOnlyInstrument, pricedWithoutTrade };
