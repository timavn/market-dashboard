'use strict';

// Yahoo refuses this server's plain requests for quote details, so earnings dates are read through the Analyst sidecar,
// whose Yahoo client already reads company profiles (scripts/analyst_sidecar/earnings_dates.py).
function createEarningsDatesLoader({ httpClient, baseUrl = () => process.env.ANALYST_SIDECAR_URL || 'http://127.0.0.1:6951',
  token = () => process.env.ANALYST_SERVICE_TOKEN || '' } = {}) {
  return async function loadEarningsDates(symbols) {
    const { data } = await httpClient.get(`${baseUrl().replace(/\/$/, '')}/internal/earnings-dates`, {
      params: { symbols: symbols.join(',') }, headers: { Accept: 'application/json', Authorization: `Bearer ${token()}` }, timeout: 15_000 });
    if (data?.ok !== true || !Array.isArray(data.rows)) throw new Error('earnings dates unavailable');
    return { checkedAt: data.checkedAt || null, rows: data.rows };
  };
}

module.exports = { createEarningsDatesLoader };
