import React from 'react';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AnalystOptionsReview, { parseOptionsReview } from './AnalystOptionsReview';

const leg = (right, bid, ask, breakEven, breakEvenPct) => ({ right, bid, ask, impliedVol: 0.1095, breakEven, breakEvenPct,
  premium: ask * 100, dataType: 'live', asOf: '2026-12-10T18:54:00Z' });
const term = (id, label, horizon, changes = {}) => ({ id, label, horizon, status: 'no-options', reason: 'No listed expiry in reach',
  expiry: null, daysToExpiry: null, monthly: false, strike: null, call: null, put: null, ...changes });
// Three expiries a row: a quoted 3-week line, an in-between the exchange does not list, and a 3-month line with a one-sided put.
const terms = (strike, call, put) => ({ status: 'partial', reason: 'IBKR sent no two-sided quote', terms: [
  term('short', '3 weeks', 'Trade', { status: 'ready', reason: null, expiry: '2026-12-31', daysToExpiry: 21, strike, call, put,
    impliedVol: 0.1095, realizedVol: 0.129, realizedDays: 14, premiumPct: -15.1, read: 'cheap' }),
  term('mid', 'In between', null),
  term('long', '3 months', 'Trend', { status: 'partial', reason: 'IBKR sent no two-sided quote', expiry: '2027-03-19', daysToExpiry: 99,
    monthly: true, strike, call: { ...call, impliedVol: null }, put: { ...put, bid: null, impliedVol: 0.12 },
    impliedVol: 0.12, realizedVol: 0.1, realizedDays: 68, premiumPct: 20, read: 'expensive' })] });
const row = (symbol, section, changes = {}) => ({ symbol, section, inverse: false,
  tradable: { symbol, price: 30.19, basis: 'last', asOf: '2026-12-10T18:53:00Z' },
  benchmark: { label: 'US Dollar Index', code: 'DXY', decimals: 2, unit: '', price: 105.08, priceSymbol: 'DX-Y.NYB' },
  range: { low: 104.09, high: 105.2, date: '2026-12-10', product: 'risk-ranges', ticker: 'DXY' }, position: 0.8919,
  tick: { direction: 'BEARISH', date: '2026-11-25', ticker: symbol }, trade: { direction: 'BULLISH', date: '2026-12-07', source: 'Early Look' },
  trend: { direction: 'BULLISH', date: '2026-12-10', product: 'risk-ranges' }, proxy: { trade: 'BULLISH', trend: 'BULLISH' },
  volatility: { asOf: '2026-12-10', impliedVol: 0.105, realizedVol: 0.131, windowDays: 21, premiumPct: -19.8, read: 'cheap',
    weekAgoPct: -6.2, monthAgoPct: 12.4, zScore: -1.83, observations: 230 },
  option: terms(30, leg('call', 0.15, 0.25, 30.25, 0.2), leg('put', 0.5, 1, 29, -3.94)), ...changes });

const board = (changes = {}) => ({ version: 2, premium: { cheapAtOrBelow: -10, expensiveAtOrAbove: 10 }, asOf: '2026-12-10T18:55:00Z', optionsAsOf: '2026-12-10T18:54:30Z',
  sections: [{ id: 'currencies', label: 'Currencies' }, { id: 'fixed-income', label: 'Fixed Income' }, { id: 'crypto', label: 'Crypto' }],
  rows: [
    row('UUP', 'currencies'),
    row('TLT', 'fixed-income', { inverse: true, tradable: { symbol: 'TLT', price: 81.45, basis: 'last' },
      benchmark: { label: 'UST 30Y Yield', code: 'UST30Y', decimals: 2, unit: '%', price: 5.3 },
      range: { low: 5.26, high: 5.46, date: '2026-12-10', product: 'risk-ranges', ticker: 'UST30Y' }, position: 0.2,
      tick: { direction: 'BULLISH', published: 'BEARISH', inverse: true, date: '2026-12-09', ticker: 'PFIX' }, trade: { direction: 'BULLISH', date: '2026-11-16', source: 'Macro Show' },
      trend: { direction: 'BEARISH', date: '2026-12-10', product: 'risk-ranges' }, proxy: { trade: 'BEARISH', trend: 'BULLISH' },
      option: terms(81, leg('call', 1.38, 1.4, 82.4, 1.17), leg('put', 0.89, 0.91, 80.09, -1.67)) }),
    row('BSOL', 'crypto', { volatility: null, tick: null, trade: null, range: null, trend: null, position: null, proxy: { trade: null, trend: null },
      benchmark: { label: 'Solana', code: 'SOL', decimals: 2, unit: '', price: null },
      option: { status: 'no-options', reason: 'No IBKR option chain', terms: [term('short', '3 weeks', 'Trade', { reason: 'No IBKR option chain' }),
        term('mid', 'In between', null, { reason: 'No IBKR option chain' }), term('long', '3 months', 'Trend', { reason: 'No IBKR option chain' })] } }),
  ],
  example: { symbol: 'TLT', right: 'call', term: 'short', termLabel: '3 weeks', expiry: '2026-12-31', daysToExpiry: 21, strike: 81, spot: 81.45, ask: 1.4, impliedVol: 0.1095,
    impliedMove: 2.801, impliedMovePct: 3.44,
    shares: { count: 100, dollars: 8145, breakEven: 81.45, maxLoss: 8145, short: false },
    options: { contracts: 58, dollars: 8120, sharesControlled: 5800, breakEven: 82.4, breakEvenPct: 1.17, maxLoss: 8120 },
    scenarios: [
      { label: '1 implied move against', price: 78.65, movePct: -3.44, shares: -280.1, sharesPct: -3.4, options: -8120, optionsPct: -100, oneContract: -140 },
      { label: 'Flat', price: 81.45, movePct: 0, shares: 0, sharesPct: 0, options: -5510, optionsPct: -67.9, oneContract: -95 },
      { label: 'Break-even', price: 82.4, movePct: 1.17, shares: 95, sharesPct: 1.2, options: 0, optionsPct: 0, oneContract: 0 },
      { label: '1 implied move for', price: 84.25, movePct: 3.44, shares: 280.1, sharesPct: 3.4, options: 10735.68, optionsPct: 132.2, oneContract: 185.1 },
      { label: '2 implied moves for', price: 87.05, movePct: 6.88, shares: 560.2, sharesPct: 6.9, options: 26981.37, optionsPct: 332.3, oneContract: 465.2 }] },
  ...changes });
const report = value => `## Options Review\n\n\`\`\`analyst-options-review\n${JSON.stringify(value)}\n\`\`\`\n`;

test('parses the one board block and rejects anything else', () => {
  expect(parseOptionsReview(report(board())).rows).toHaveLength(3);
  expect(parseOptionsReview('## Options Review\n\nOptions Review unavailable.')).toBeNull();
  expect(parseOptionsReview(report({ version: 3, rows: [], sections: [] }))).toBeNull();
  // A review saved before the three expiries still draws, as one line.
  const saved = parseOptionsReview(report({ version: 1, sections: [], rows: [{ symbol: 'UUP', option: { status: 'ready', expiry: '2027-01-15', strike: 30,
    call: leg('call', 0.15, 0.25, 30.25, 0.2), put: null } }] }));
  expect(saved.rows[0].option.terms).toHaveLength(1);
  expect(saved.rows[0].option.terms[0]).toMatchObject({ expiry: '2027-01-15', strike: 30 });
  expect(parseOptionsReview('```analyst-options-review\n{not json}\n```')).toBeNull();
});

test('sections keep their order and each ETF has one line an expiry, call and put side by side', () => {
  render(<AnalystOptionsReview board={board()} messageId="m1" />);
  expect(screen.getAllByRole('heading', { level: 2 }).map(node => node.textContent.replace(/3 weeks.*/, '')))
    .toEqual(['Currencies', 'Fixed Income', 'Crypto']);
  const table = screen.getByRole('table', { name: 'Currencies options' });
  expect(within(table).getAllByRole('columnheader').map(node => node.textContent)).toEqual(['Tradable', 'Research benchmark', 'Tick',
    'Trade', 'Trend', 'Benchmark price and Risk Range', 'IVOL premium', 'IBKR option', 'Call', 'Put', 'Status',
    'Expiry', 'Strike', 'IV', 'vs RVOL', 'Bid / Ask', 'Break-even', 'Premium at risk', 'Bid / Ask', 'Break-even', 'Premium at risk']);
  expect(screen.getByRole('heading', { level: 2, name: /Currencies/ })).toHaveTextContent('3 weeks · in between · 3 months · nearest strike · IVOL premium: cheap ≤ -10%, expensive ≥ +10%');
  const [, , call, between, long] = within(table).getAllByRole('row');
  expect(call).toHaveTextContent('UUP30.19');
  expect(call).toHaveTextContent('US Dollar IndexDXY');
  expect(call).toHaveTextContent('Dec 31 21d3010.9%−15%0.15 / 0.2530.25 +0.2%$250.50 / 1.0029.00 −3.9%$100');
  expect(within(call).getAllByRole('cell')[7]).toHaveAttribute('title', '3 weeks (Trade)');
  // The 30-day reading: the word, then now, a week ago, a month ago and the one-year z-score; cheap is green, expensive red.
  const vol = within(call).getAllByRole('cell')[6];
  expect(vol).toHaveTextContent(/^CheapNow−20%1W ago−6%1M ago\+12%Z 1Y−1\.8$/);
  expect(vol).toHaveAttribute('title', '30-day implied 10.5% against realized 13.1% over 21 trading days · IBKR daily history to Dec 10');
  expect(within(vol).getByText('Cheap')).toHaveClass('is-positive');
  expect(within(vol).getByText('−6%')).toHaveClass('is-neutral');
  expect(within(vol).getByText('+12%')).toHaveClass('is-negative');
  expect(within(call).getAllByRole('cell')[10]).toHaveAttribute('title', "This expiry's implied volatility against 12.9% realized over the last 14 trading days");
  // An expiry the exchange does not list keeps its line, named, with the reason on hover.
  expect(between).toHaveTextContent(/^In betweenN\/AN\/AN\/AN\/AN\/AN\/AN\/AN\/AN\/A$/);
  expect(within(between).getAllByRole('cell')[0]).toHaveAttribute('title', 'In between: No listed expiry in reach');
  // A one-sided quote shows the side it has; IV falls back to the put's.
  expect(long).toHaveTextContent('Mar 19 99d3012.0%+20%0.15 / 0.2530.25 +0.2%$25N/A / 1.0029.00 −3.9%$100');
  expect(within(long).getAllByRole('cell')[0]).toHaveAttribute('title', '3 months (Trend) · monthly expiry');
  expect(call).toHaveTextContent('89% of range');
  expect(within(call).getByRole('img')).toHaveAccessibleName('Price 105.08 · Risk Range 104.09–105.20 · 89%');
  expect(call).not.toHaveTextContent('AC :');
  // Each reading keeps its own source and date.
  expect(call).toHaveTextContent('TiHedgAI UUPNov 25');
  expect(call).toHaveTextContent('TaEarly LookDec 07');
  expect(call).toHaveTextContent('RRRisk RangesDec 10');
  expect(call).toHaveTextContent('Dec 10 10:54');
});

test('an inverse ETF shows the published reading with its own opposite read, and Tick names its HedgAI instrument', () => {
  render(<AnalystOptionsReview board={board()} />);
  const [, , call] = within(screen.getByRole('table', { name: 'Fixed Income options' })).getAllByRole('row');
  const cells = within(call).getAllByRole('cell');
  expect(cells[1]).toHaveTextContent('UST 30Y YieldUST30Yinverse');
  expect(cells[2]).toHaveTextContent(/^BearishTLT Bullish$/);
  expect(call).toHaveTextContent('TiHedgAI PFIXDec 09');
  expect(cells[3]).toHaveTextContent('BullishTLT Bearish');
  expect(cells[4]).toHaveTextContent('BearishTLT Bullish');
  expect(within(cells[4]).getByText('Bearish')).toHaveClass('is-negative');
  expect(within(cells[4]).getByText('Bullish')).toHaveClass('is-positive');
  expect(within(call).getByRole('img')).toHaveAccessibleName('Price 5.30% · Risk Range 5.26%–5.46% · 20%');
  // HedgAI's own reading on the ETF is one word; a same-direction instrument is named under it.
  expect(within(within(screen.getByRole('table', { name: 'Currencies options' })).getAllByRole('row')[2]).getAllByRole('cell')[2]).toHaveTextContent(/^Bearish$/);
  // A direct ETF carries no second read.
  expect(within(screen.getByRole('table', { name: 'Currencies options' })).queryByText('inverse')).toBeNull();
});

test('missing readings and a missing chain read N/A with the reason on hover', () => {
  render(<AnalystOptionsReview board={board()} />);
  const [, , call, put] = within(screen.getByRole('table', { name: 'Crypto options' })).getAllByRole('row');
  expect(call).toHaveTextContent('BSOL30.19SolanaSOLN/AN/AN/AN/AN/A3 weeksN/AN/AN/AN/AN/AN/AN/AN/AN/A');
  expect(within(put).getAllByRole('cell')).toHaveLength(10);
  expect(within(put).getAllByRole('cell')[4]).toHaveAttribute('title', 'No IBKR option chain');
  expect(call).not.toHaveTextContent('—');
});

test('the worked example sits under its own section and compares the same dollars', () => {
  render(<AnalystOptionsReview board={board()} />);
  const example = screen.getByRole('region', { name: 'TLT call against shares' });
  expect(within(screen.getByRole('region', { name: 'Fixed Income' })).getByRole('region', { name: 'TLT call against shares' })).toBe(example);
  expect(example).toHaveTextContent('TLT · Dec 31 81 Call against shares, same dollars');
  const [bought, outcomes] = within(example).getAllByRole('table');
  expect(within(bought).getByRole('row', { name: /Dollars in/ })).toHaveTextContent('$8,145$8,120');
  expect(within(bought).getByRole('row', { name: /Position/ })).toHaveTextContent('100 shares58 contracts');
  expect(within(bought).getByRole('row', { name: /Break-even at expiry/ })).toHaveTextContent('81.4582.40 +1.2%');
  expect(within(bought).getByRole('row', { name: /Implied move by expiry/ })).toHaveTextContent('±2.80 (3.4%)');
  expect(within(outcomes).getByRole('row', { name: /58 calls/ })).toHaveTextContent('−$8,120 −100%−$5,510 −68%$0 0%$10,736 +132%$26,981 +332%');
  expect(within(outcomes).getByRole('row', { name: /100 shares/ })).toHaveTextContent('−$280 −3%$0 0%$95 +1%$280 +3%$560 +7%');
  expect(within(outcomes).getByRole('row', { name: /1 call/ })).toHaveTextContent('−$140−$95$0$185$465');
});

test('a board without an example draws the tables alone', () => {
  render(<AnalystOptionsReview board={board({ example: null })} />);
  expect(screen.queryByRole('region', { name: /against shares/ })).toBeNull();
  expect(screen.getAllByRole('table')).toHaveLength(3);
});
