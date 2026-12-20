// How much of its underlying a held option stands in for: contracts x 100 x price x delta. The delta is an estimate
// (Black-Scholes with the spot as the forward, so no rate or dividend input), good for reading a book, never for pricing.

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const CONTRACT_SIZE = 100;
const positive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Standard normal distribution function (Abramowitz & Stegun 26.2.17, error below 1e-7). */
function normal(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)
    * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

function model({ right, strike, spot, years, vol }) {
  const width = vol * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / width + width / 2;
  const call = spot * normal(d1) - strike * normal(d1 - width);
  return right === 'call' ? { price: call, delta: normal(d1) } : { price: call - spot + strike, delta: normal(d1) - 1 };
}

/** The volatility at which the model gives the option's own price, or null when no volatility does. */
export function impliedVolatility({ price, ...option }) {
  const at = (vol) => model({ ...option, vol }).price;
  let low = 0.01;
  let high = 5;
  if (!positive(price) || price <= at(low) || price >= at(high)) return null;
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (at(middle) < price) low = middle; else high = middle;
  }
  return (low + high) / 2;
}

/**
 * The option's delta and the dollars of underlying it stands in for, signed by the side it leans.
 * `fallbackVol` (the underlying's 30-day implied volatility) is used only where the option has no usable price.
 * Null when there is no underlying price or volatility, or the contract has expired.
 */
export function optionExposure({ right, strike, expiry, contracts, price, spot, fallbackVol, now = Date.now() }) {
  // Listed options stop trading at 16:00 New York: 20:00 or 21:00 UTC.
  const years = (Date.parse(`${expiry}T21:00:00Z`) - now) / YEAR_MS;
  if (!['call', 'put'].includes(right) || !positive(strike) || !positive(spot) || !positive(years) || !Number.isFinite(contracts)) return null;
  const option = { right, strike, spot, years };
  const vol = impliedVolatility({ ...option, price }) ?? (positive(fallbackVol) ? fallbackVol : null);
  if (vol === null) return null;
  const { delta } = model({ ...option, vol });
  return { delta, value: contracts * CONTRACT_SIZE * spot * delta };
}
