const {
  isPredictionMarketContract,
  normalizeIbkrPosition,
} = require('./normalizePosition');

describe('IBKR position normalization', () => {
  test('retains an unfamiliar ForecastEx contract for the Prediction Markets Other bucket', () => {
    expect(isPredictionMarketContract({
      secType: 'OPT',
      exchange: 'FORECASTX',
      symbol: 'UNFAMILIAR',
      localSymbol: 'UNFAMILIAR CONTRACT',
    })).toBe(true);
  });

  test('keeps absent numeric values unavailable while preserving genuine zeroes', () => {
    expect(normalizeIbkrPosition({
      account: 'U1',
      symbol: 'KXUNKNOWN',
      secType: 'EVENT',
      position: 2,
    })).toEqual(expect.objectContaining({
      quantity: 2,
      avgCost: null,
      costBasis: null,
      marketValue: null,
      gainLoss: null,
    }));

    expect(normalizeIbkrPosition({
      account: 'U1',
      symbol: 'KXUNKNOWN',
      secType: 'EVENT',
      position: 0,
      avgCost: 0,
      marketValue: 0,
    })).toEqual(expect.objectContaining({
      quantity: 0,
      avgCost: 0,
      costBasis: 0,
      marketValue: 0,
    }));
  });

  test('labels a completed daily close as reference data and derives session PnL', () => {
    const position = normalizeIbkrPosition(
      {
        account: 'U1',
        conId: 101,
        symbol: 'SPY',
        secType: 'STK',
        position: -3,
      },
      {
        mark: 102,
        priceState: 'historical_close',
        priceSource: 'ibkr_historical_daily_close',
        priceObservedAt: '2026-07-25T15:00:00Z',
        priceSessionDate: '2026-07-24',
        referenceClose: 102,
        referenceCloseSource: 'ibkr_historical_daily_close',
        referenceCloseSessionDate: '2026-07-24',
        referenceCloseObservedAt: '2026-07-25T15:00:00Z',
        previousClose: 100,
        previousCloseSessionDate: '2026-07-23',
      },
    );

    expect(position).toEqual(expect.objectContaining({
      price: 102,
      priceState: 'historical_close',
      marketValue: -306,
      marketValueState: 'historical_close',
      priceSource: 'ibkr_historical_daily_close',
      priceSessionDate: '2026-07-24',
      referenceClose: 102,
      previousClose: 100,
      dayPriceChange: 2,
      dayChange: -6,
      dayGainLoss: -6,
      dayChangePercent: -2,
      dayChangeState: 'historical_session',
      dayChangeSessionDate: '2026-07-24',
      warning: null,
    }));
  });

  test('values an option per contract: the per-share mark times its multiplier', () => {
    const put = normalizeIbkrPosition(
      { account: 'U1', conId: 9, symbol: 'QQQ', localSymbol: 'QQQ   270129P00655000', secType: 'OPT', multiplier: '100', position: 4, avgCost: 2059.3903 },
      { mark: 31.63, priceState: 'live', referenceClose: 30.63 },
    );
    expect(put.price).toBe(31.63);
    expect(put.marketValue).toBeCloseTo(12652, 6);
    expect(put.costBasis).toBeCloseTo(8237.5612, 6);
    expect(put.gainLossPercent).toBeCloseTo(53.59, 1);
    expect(put.dayGainLoss).toBeCloseTo(400, 6);
    expect(put.dayChangePercent).toBeCloseTo(3.265, 2);
    // A stock row that happens to carry a multiplier is left alone.
    expect(normalizeIbkrPosition({ account: 'U1', conId: 1, symbol: 'QQQ', secType: 'STK', multiplier: '100', position: 2, avgCost: 600 }, { mark: 640 }).marketValue).toBe(1280);
  });

  test('values a short future per contract: the mark times its multiplier', () => {
    const future = normalizeIbkrPosition(
      { account: 'U1', conId: 923367054, symbol: 'M6E', localSymbol: 'M6EH7', secType: 'FUT', multiplier: '12500', position: -3, avgCost: 13416.25 },
      { mark: 1.0783, priceState: 'live', referenceClose: 1.0733 },
    );
    expect(future.price).toBe(1.0783);
    expect(future.marketValue).toBeCloseTo(-40436.25, 6);
    expect(future.costBasis).toBeCloseTo(-40248.75, 6);
    expect(future.gainLoss).toBeCloseTo(-187.5, 6);
    expect(future.dayGainLoss).toBeCloseTo(-187.5, 6);
    expect(future.dayChangePercent).toBeCloseTo(-0.466, 3);
  });

  test('does not turn a structured mark failure into a zero value', () => {
    const failure = {
      account: 'U1',
      conId: 101,
      errorCode: 'REFERENCE_MARK_HISTORY_TIMEOUT',
      stage: 'historical_daily_close',
      retryable: true,
      observedAt: '2026-07-25T15:00:00Z',
    };
    const position = normalizeIbkrPosition(
      {
        account: 'U1',
        conId: 101,
        symbol: 'SPY',
        secType: 'STK',
        position: 2,
      },
      { failure },
    );

    expect(position).toEqual(expect.objectContaining({
      price: null,
      priceState: 'unavailable',
      marketValue: null,
      marketValueState: 'unavailable',
      dayChange: null,
      dayGainLoss: null,
      markFailure: failure,
      warning: 'missing_market_value',
    }));
  });
});
