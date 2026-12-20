import { buildMarketMacro, mergeMarketMacro, restoreMarketMacro } from './marketMacro';

const NOW = new Date('2026-09-22T18:00:00.000Z').getTime();
const quote = (price, change, changePercent, source = 'yahoo', fields = {}) => ({
  price: String(price), change: String(change), changePercent: String(changePercent), sessionDate: '2026-09-22', ...fields,
  observation: { valid: true, source, dataType: 'delayed', observedAt: '2026-09-22T17:59:00.000Z', expiresAt: '2026-09-26T17:59:00.000Z', ...fields.observation },
});
const quotes = (overrides = {}) => ({
  UST2Y: quote(4.5, -0.02, -0.44, 'cnbc'), UST10Y: quote(4.75, 0.03, 0.64, 'cnbc'), UST30Y: quote(5.1, 0.05, 0.99, 'cnbc'),
  BUND10Y: quote(3.0, 0.01, 0.33, 'cnbc'), JGB10Y: quote(2.5, 0.004, 0.16, 'cnbc'),
  'EUR/USD': quote(1.08, -0.01, -0.6), 'USD/YEN': quote(160, 0.8, 0.5), 'GBP/USD': quote(1.3, 0, 0.25),
  'CHF=X': quote(0.87, 0, -0.1), 'CAD=X': quote(1.44, 0, 0.3), 'AUDUSD=X': quote(0.65, -0.01, -1.1),
  ...overrides,
});
const at = (observedAt, price = 1.08, fields = {}) => quote(price, -0.01, -0.6, 'yahoo', { ...fields, observation: { observedAt } });

test('a reading that arrives older than the one held never replaces it', () => {
  const held = buildMarketMacro(quotes(), NOW);
  const late = buildMarketMacro(quotes({ 'EUR/USD': at('2026-09-22T17:40:00.000Z', 1.2), UST10Y: quote(4.9, 0.18, 3.8, 'cnbc') }), NOW);
  const merged = mergeMarketMacro(held, late);
  expect(merged.rows.eur.value).toBe(1.08);
  expect(merged.rows.eur.asOf).toBe('2026-09-22T17:59:00.000Z');
  // A reading of the same age or newer does replace it.
  expect(merged.rows.ust10y.value).toBe(4.9);
  const newer = mergeMarketMacro(held, buildMarketMacro(quotes({ 'EUR/USD': at('2026-09-22T17:59:30.000Z', 1.2) }), NOW));
  expect(newer.rows.eur.value).toBe(1.2);
});

test('an older ranking never replaces a newer one', () => {
  const earlier = Object.fromEntries(['EUR/USD', 'USD/YEN', 'GBP/USD', 'CHF=X', 'CAD=X', 'AUDUSD=X'].map(symbol => [symbol, at('2026-09-22T17:30:00.000Z')]));
  const held = buildMarketMacro(quotes(), NOW);
  const merged = mergeMarketMacro(held, buildMarketMacro(quotes(earlier), NOW));
  expect(merged.majors.asOf).toBe('2026-09-22T17:59:00.000Z');
  expect(merged.majors.retained).toBe(true);
});

test('the majors are ranked only when all six share a session', () => {
  expect(buildMarketMacro(quotes(), NOW).majors.total).toBe(6);
  // Minutes apart, but one reading already belongs to the next session.
  const straddle = buildMarketMacro(quotes({ 'USD/YEN': quote(160, 0.8, 0.5, 'yahoo', { sessionDate: '2026-09-23' }) }), NOW);
  expect(straddle.majors).toBeNull();
  // The ranking held from before stays whole.
  expect(mergeMarketMacro(buildMarketMacro(quotes(), NOW), straddle).majors).toEqual(expect.objectContaining({ retained: true, total: 6 }));
});

test('a stored snapshot is restored only where it is whole', () => {
  const stored = JSON.parse(JSON.stringify(buildMarketMacro(quotes(), NOW)));
  const whole = restoreMarketMacro(stored, NOW);
  expect(Object.keys(whole.gaps).sort()).toEqual(['bund10y', 'jgb10y']);
  expect(whole.majors.ranked).toHaveLength(6);
  // A gap needs a known market and both of its yields; a bare number is not a reading.
  const noLegs = restoreMarketMacro({ ...stored, rows: { eur: stored.rows.eur }, gaps: { bund10y: { gapBp: 42 }, made_up: { gapBp: 1 } } }, NOW);
  expect(noLegs.gaps).toEqual({});
  expect(restoreMarketMacro({ ...stored, gaps: { ...stored.gaps, made_up: { gapBp: 1 } } }, NOW).gaps.made_up).toBeUndefined();
  // Six rows of one currency are not the six majors.
  const copies = { ...stored.majors, ranked: Array(6).fill(stored.rows.eur) };
  expect(restoreMarketMacro({ ...stored, majors: copies }, NOW).majors).toBeNull();
  expect(restoreMarketMacro({ ...stored, majors: { ...stored.majors, asOf: 'nonsense' } }, NOW).majors).toBeNull();
});
