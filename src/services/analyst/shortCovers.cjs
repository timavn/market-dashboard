// Whether a short was already partly covered after a Cover-SOME. The Inbox measures a cover from the size the
// position had when its alert was first raised, so shares bought back before that are read from IBKR's trade reports.
const { symbolOf } = require('./stanceBook.cjs');

const DAY_MS = 86_400_000;

/** Stock bought back to close a short: [{ symbol, date, at }]. */
function coversFromTrades(trades = []) {
  return trades.filter(trade => String(trade?.secType).toUpperCase() === 'STK' && trade.side === 'BUY'
    && /\bC\b/.test(String(trade.openCloseIndicator || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(trade.tradeDate)))
    .map(trade => ({ symbol: symbolOf(trade.symbol), date: trade.tradeDate, at: Number.isFinite(Date.parse(trade.executionTime)) ? trade.executionTime : null }));
}

// Real-Time Alerts are stored with their date only. A Gmail message id carries its own arrival time in
// milliseconds; it is used only when it agrees with the alert's date.
function callTime(call) {
  if (!/^[a-f0-9]{16}$/i.test(String(call?.sourceMessageId || ''))) return null;
  const at = Number(BigInt(`0x${call.sourceMessageId}`) >> 20n);
  return Math.abs(at - Date.parse(`${call.date}T12:00:00Z`)) <= DAY_MS ? at : null;
}

/** True when some of the short was bought back after the call. Without both times, a same-day buy does not count. */
function coveredSince(covers, symbol, call) {
  const called = callTime(call);
  return (covers || []).some(cover => cover.symbol === symbol
    && (called !== null && cover.at ? Date.parse(cover.at) > called : cover.date > call.date));
}

module.exports = { callTime, coveredSince, coversFromTrades };
