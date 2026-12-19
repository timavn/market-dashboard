// Daily bars of one futures delivery month from IBKR, for the crypto contracts and Micro natural gas: Yahoo keeps
// none for those micros, and its Bitcoin highs and lows are wrong (some closes fall outside them).
// Read-only: contract lookups and completed daily bars, never an order.

const MONTH_CODES = 'FGHJKMNQUVXZ';
const EXCHANGES = { CME: 'CME', NYM: 'NYMEX' };
// Those IBKR lists under its own name, with the contract size where a micro shares that name.
const IBKR_NAMES = { BTC: { symbol: 'BRR', multiplier: '5' }, ETH: { symbol: 'ETHUSDRR', multiplier: '50' }, MNG: { symbol: 'MHNG' } };
const etDay = (value) => new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** `MSLZ26.CME` as IBKR names it: root, exchange and delivery month. */
function ibkrContract(symbol) {
  const [, root, code, year, suffix] = /^([A-Z0-9]{2,4})([FGHJKMNQUVXZ])(\d{2})\.(CME|NYM)$/.exec(symbol) || [];
  if (!root) throw new Error(`No IBKR contract for ${symbol}`);
  return { symbol: root, ...IBKR_NAMES[root], secType: 'FUT', exchange: EXCHANGES[suffix], currency: 'USD',
    lastTradeDateOrContractMonth: `20${year}${String(MONTH_CODES.indexOf(code) + 1).padStart(2, '0')}` };
}

/**
 * A loader of completed daily bars by contract symbol. IBKR answers one history request at a time, so they are asked in turn.
 * When IBKR is down or slow the rest fail at once and it is left alone for `retryMs`, so the window never waits on each contract.
 */
function createIbkrFuturesHistory({ request, timeoutMs = 5000, retryMs = 5 * 60_000, clock = Date.now }) {
  let queue = Promise.resolve();
  let restingUntil = 0;
  const read = async (symbol) => {
    const instrument = ibkrContract(symbol);
    if (clock() < restingUntil) throw new Error('IBKR history unavailable');
    let response;
    try {
      response = await request('/historical', { method: 'POST', timeoutMs, body: { instrument, range: '1y', interval: '1d', useRth: false } });
    } catch (error) {
      restingUntil = clock() + retryMs;
      throw error;
    }
    if (response?.ok !== true || response.source !== 'ibkr' || !response.bars?.length) {
      // An unlisted month says nothing about the others; anything else is IBKR itself.
      if (!/qualify/i.test(response?.message || '')) restingUntil = clock() + retryMs;
      throw new Error(response?.message || `No IBKR history for ${symbol}`);
    }
    // IBKR's own name carries the delivery month (MNGF7); the last trading day can fall in the month before it.
    if (response.contract?.localSymbol !== symbol.replace(/\d(\d)\.[A-Z]+$/, '$1')) {
      throw new Error(`IBKR returned another contract for ${symbol}`);
    }
    // The bar dated today, or later over a weekend, is still trading.
    const today = etDay(clock());
    return { bars: response.bars.filter((bar) => bar.date < today).map((bar) => ({ date: bar.date,
      rawClose: bar.close, rawHigh: bar.high, rawLow: bar.low, volume: bar.volume })) };
  };
  return (symbol) => {
    const pending = queue.then(() => read(symbol));
    queue = pending.catch(() => {});
    return pending;
  };
}

module.exports = { createIbkrFuturesHistory, ibkrContract };
