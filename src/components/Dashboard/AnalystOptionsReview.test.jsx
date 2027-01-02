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
  link: { correlation: 0.988, sensitivity: 1.041, step: '1%', observations: 63, asOf: '2026-12-09', weak: false, etfRange: { low: 29.9, high: 30.22, estimated: true } },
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
      link: { correlation: -0.82, sensitivity: -1.46, step: '0.10 in yield', observations: 63, asOf: '2026-12-09', weak: true, etfRange: { low: 79.55, high: 81.93, estimated: true } },
      tick: { direction: 'BULLISH', published: 'BEARISH', inverse: true, date: '2026-12-09', ticker: 'PFIX' }, trade: { direction: 'BULLISH', date: '2026-11-16', source: 'Macro Show' },
      trend: { direction: 'BEARISH', date: '2026-12-10', product: 'risk-ranges' }, proxy: { trade: 'BEARISH', trend: 'BULLISH' },
      option: terms(81, leg('call', 1.38, 1.4, 82.4, 1.17), leg('put', 0.89, 0.91, 80.09, -1.67)) }),
    row('BSOL', 'crypto', { volatility: null, tick: null, trade: null, range: null, link: null, trend: null, position: null, proxy: { trade: null, trend: null },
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
  expect(parseOptionsReview(report({ version: 4, rows: [], sections: [] }))).toBeNull();
  // A review saved before the three expiries still draws, as one line.
  const saved = parseOptionsReview(report({ version: 1, sections: [], rows: [{ symbol: 'UUP', option: { status: 'ready', expiry: '2027-01-15', strike: 30,
    call: leg('call', 0.15, 0.25, 30.25, 0.2), put: null } }] }));
  expect(saved.rows[0].option.terms).toHaveLength(1);
  expect(saved.rows[0].option.terms[0]).toMatchObject({ expiry: '2027-01-15', strike: 30 });
  expect(parseOptionsReview('```analyst-options-review\n{not json}\n```')).toBeNull();
});

const card = name => screen.getByRole('region', { name });

const research = name => within(within(card(name)).getByRole('table', { name: `${name} research` })).getAllByRole('row');

test('a proxy card sets the underlying beside the instrument, each with its biases and Risk Range', () => {
  render(<AnalystOptionsReview board={board()} messageId="m1" />);
  expect(screen.getAllByRole('heading', { level: 2 }).map(node => node.textContent)).toEqual(['Currencies', 'Fixed Income', 'Crypto']);
  const uup = card('UUP');
  expect(within(screen.getByRole('region', { name: 'Currencies' })).getByRole('region', { name: 'UUP' })).toBe(uup);
  expect(uup).toHaveTextContent(/^UUPUS Dollar/);
  // The top bar is the centered ticker alone; Trade and Trend shade it, whatever the Tick or the option prices say.
  expect(within(uup).getByTitle(/^Options cheap/)).toHaveClass('is-bullish');
  expect(within(uup).getByTitle(/^Options cheap/)).toHaveTextContent(/^UUP$/);
  const [head, tick, trade, trend, range] = research('UUP');
  expect(head).toHaveTextContent(/^US Dollar IndexUnderlyingUUPInstrument$/);
  // HedgAI's Tick is on UUP itself; Trade and Trend are published on the dollar and only implied for UUP.
  expect(tick).toHaveTextContent(/^TickBearishvia UUPBearishNov 25$/);
  expect(trade).toHaveTextContent(/^TradeBullishDec 07Bullishimplied$/);
  expect(trend).toHaveTextContent(/^TrendBullishDec 10Bullishimplied$/);
  expect(range).toHaveTextContent(/Published Dec 10.*Estimated$/);
  expect(within(range).getAllByRole('img').map(bar => bar.getAttribute('aria-label'))).toEqual([
    'Price 105.08 · Risk Range 104.09–105.20 · 89%', 'Price 30.19 · Risk Range 29.90–30.22 · 91%']);
  expect(uup).toHaveTextContent('Moves togetherCorrelation 0.99');
  expect(within(uup).getByTitle(/1% in US Dollar Index has moved UUP 1.04% on average/)).toBeInTheDocument();
  expect(uup).not.toHaveTextContent('Weak');
  // The figures take their sign's color and print no sign.
  expect(uup).toHaveTextContent('Now1W1M3MIVOL Premium20%6%12%N/A');
  expect(within(uup).getByText('6%')).toHaveClass('is-negative');
  expect(within(uup).getByText('12%')).toHaveClass('is-positive');
  const [, , short, between, long] = within(within(uup).getByRole('table', { name: 'UUP options' })).getAllByRole('row');
  expect(short).toHaveTextContent(/^Dec 31 21d3015%0\.2530\.251\.0029\.00$/);
  // What the card leaves out is on hover.
  expect(within(short).getAllByRole('cell')[3]).toHaveAttribute('title', 'Bid 0.15 · break-even 0.2% above the price · $25 at risk per contract');
  expect(within(short).getAllByRole('cell')[2]).toHaveAttribute('title', 'Implied 10.9% against 12.9% realized over the last 14 trading days');
  expect(between).toHaveTextContent(/^In betweenN\/AN\/AN\/AN\/AN\/AN\/A$/);
  expect(within(between).getAllByRole('cell')[0]).toHaveAttribute('title', 'In between: No listed expiry in reach');
  expect(within(long).getAllByRole('cell')[5]).toHaveAttribute('title', expect.stringContaining('Bid N/A'));
});

test('an inverse ETF reads opposite to its underlying on every horizon, and a weak link is marked', () => {
  render(<AnalystOptionsReview board={board()} />);
  const tlt = card('TLT');
  const [, tick, trade, trend] = research('TLT');
  expect(tick).toHaveTextContent(/^TickBearishvia PFIXBullishvia PFIX$/);
  expect(trade).toHaveTextContent(/^TradeBullishNov 16Bearishimplied$/);
  expect(trend).toHaveTextContent(/^TrendBearishDec 10Bullishimplied$/);
  expect(within(tlt).getAllByTitle('HedgAI: PFIX Bearish · Dec 09')).toHaveLength(2);
  expect(within(tlt).getAllByTitle('Macro Show: UST 30Y Yield Bullish · Nov 16')).toHaveLength(2);
  expect(tlt).toHaveTextContent('Moves oppositeCorrelation 0.82 opposite Weak');
  expect(within(tlt).getByText('Weak')).toHaveClass('is-negative');
});

test('a saved review of an ETF that is its own underlying takes one column', () => {
  const same = board();
  same.rows[0].link = { sameInstrument: true, etfRange: { low: 29.7, high: 30.29 } };
  render(<AnalystOptionsReview board={same} />);
  const [head, , trade, trend, range] = research('UUP');
  expect(head).toHaveTextContent(/^UUPUnderlying and instrument$/);
  expect(trade).toHaveTextContent(/^TradeBullishDec 07$/);
  expect(trend).toHaveTextContent(/^TrendBullishDec 10$/);
  expect(range).toHaveTextContent(/Published Dec 10$/);
});

test('a Trade published on the ETF is the instrument\'s own, not implied', () => {
  const value = board();
  value.rows[0].trade = { direction: 'BULLISH', date: '2026-12-07', source: 'Macro Show', ticker: 'UUP', proxy: true };
  render(<AnalystOptionsReview board={value} />);
  expect(research('UUP')[2]).toHaveTextContent(/^TradeBullishvia UUPBullishDec 07$/);
});

test('missing readings read N/A', () => {
  render(<AnalystOptionsReview board={board()} />);
  const bsol = card('BSOL');
  expect(bsol).toHaveTextContent(/^BSOLSolana/);
  expect(research('BSOL').slice(1).map(line => line.textContent)).toEqual(['TickN/AN/A', 'TradeN/AN/A', 'TrendN/AN/A', 'Risk RangeN/AN/A']);
  expect(bsol).toHaveTextContent('Correlation N/ANow1W1M3MIVOL PremiumN/AN/AN/AN/A');
  expect(within(within(bsol).getByRole('table', { name: 'BSOL options' })).getAllByRole('row')[2]).toHaveTextContent(/^3 weeksN\/AN\/AN\/AN\/AN\/AN\/A$/);
  expect(bsol).not.toHaveTextContent('—');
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
  expect(screen.getAllByRole('table')).toHaveLength(9);
});

// Version 3: every name carries Hedgeye's own range, and the account's options come with the board.
const current = () => {
  const value = board({ version: 3, marketDate: '2026-12-15', book: { asOf: '2026-12-15T23:40:09Z', netLiquidation: 200000, availableFunds: 107560, unread: 0,
    lines: [{ symbol: 'QQQ', expiry: '2027-01-29', right: 'put', strike: 655, contracts: 3, direction: 'SHORT', avg: 31.47, mark: 33.4, cost: 9439.97, value: 10020, pnl: 580.03, pct: 4.72 }],
    total: { cost: 9439.97, value: 10020, pnl: 580.03, pct: 4.72 } } });
  const [uup, tlt, bsol] = value.rows;
  Object.assign(uup, { trade: { ...uup.trade, ticker: 'USD' }, own: { low: 29.75, high: 30.45, trend: 'BULLISH', date: '2026-12-13', product: 'etf-pro', ticker: 'UUP', position: 'Long' } });
  Object.assign(tlt, { own: { low: 79.8, high: 82.28, trend: 'BULLISH', date: '2026-12-13', product: 'etf-pro', ticker: 'TLT', position: 'Long' } });
  Object.assign(uup, { underlying: { ticker: 'DXY', label: 'US Dollar Index', low: 105, high: 106, trend: 'BULLISH', date: '2026-12-15', product: 'risk-ranges',
    price: 105.5, decimals: 2, unit: '', inverse: false } });
  Object.assign(tlt, { underlying: { ticker: 'UST30Y', label: 'UST 30Y Yield', low: 5.18, high: 5.34, trend: 'BEARISH', date: '2026-12-15', product: 'risk-ranges',
    price: 5.24, decimals: 2, unit: '%', inverse: true } });
  Object.assign(bsol, { own: null });
  return value;
};

test('a current card has one column: Hedgeye\'s own range and Trend, with Tick and Trade naming their instrument', () => {
  render(<AnalystOptionsReview board={current()} />);
  const [tick, trade, trend, range] = research('UUP');
  expect(tick).toHaveTextContent(/^TickBearishNov 25$/);
  expect(trade).toHaveTextContent(/^TradeBullishvia US Dollar Index · Dec 07$/);
  expect(trend).toHaveTextContent(/^TrendBullishETF Pro · Dec 13$/);
  expect(within(trend).getByTitle('ETF Pro: UUP Long · Dec 13')).toBeInTheDocument();
  // Sunday's range is not Tuesday's: the bar is today's range on the dollar, and the old one is only on hover.
  expect(within(range).getByRole('img')).toHaveAccessibleName('Price 105.50 · Risk Range 105.00–106.00 · 50%');
  expect(range).toHaveTextContent(/US Dollar Index · Dec 15$/);
  expect(within(card('UUP')).getByTitle(/No range on UUP itself today; old: 29\.75–30\.45 · ETF Pro · Dec 13$/)).toBeInTheDocument();
  const [tltTick, tltTrade] = research('TLT');
  expect(tltTick).toHaveTextContent(/^TickBullishvia PFIX · Dec 09$/);
  expect(tltTrade).toHaveTextContent(/^TradeBearishvia UST 30Y Yield · Nov 16$/);
  expect(screen.queryByRole('region', { name: 'BSOL' })).toBeNull();
  expect(screen.getByRole('article')).not.toHaveTextContent(/implied$|Estimated|Correlation/);
});

test('the account, the expiration calendar and the open options come with the review', () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-16T18:00:00Z'));
  try {
    render(<AnalystOptionsReview board={current()} />);
    const book = screen.getByRole('region', { name: 'Account' });
    expect([...book.querySelector('.analyst-book__figures').children].map(cell => cell.textContent))
      .toEqual(['Avail$107,560', 'Acct$200,000', 'Options$10,020', 'Cost$9,440', 'Size4.7%', 'P&L$580']);
    const calendar = within(book).getByRole('table', { name: 'Expiration calendar' });
    expect(within(calendar).getAllByRole('row')).toHaveLength(8);
    expect(within(calendar).getByRole('button', { name: 'Show Fri, Jan 29' })).toHaveTextContent('294.7%(4.7%)QQQ4.7655 Put4.7');
    const rows = within(within(book).getByRole('table', { name: 'Open options' })).getAllByRole('row').map(line => line.textContent);
    expect(rows.slice(1)).toEqual(['▾QQQBearish4.7%$580', 'Jan 29 655 PutBearish331.4733.404.7%$58044', 'All options4.7%$580']);
  } finally {
    jest.useRealTimers();
  }
});

test('no options and an unread account say so', () => {
  const { rerender } = render(<AnalystOptionsReview board={{ ...current(), book: { netLiquidation: 200000, availableFunds: 1, lines: [], unread: 0, total: { cost: 0, value: 0, pnl: 0, pct: 0 } } }} />);
  expect(screen.getByText('No open options.')).toBeInTheDocument();
  rerender(<AnalystOptionsReview board={{ ...current(), book: null }} />);
  expect(screen.getByText('IBKR positions unavailable.')).toBeInTheDocument();
});

test('volume sits under IVOL Premium, and closing quotes say so in the headings', () => {
  const value = current();
  value.rows[0].volume = { date: '2026-12-15', volume: 1200000, d1: 12, d15: -8, d30: -21, d90: null };
  Object.assign(value.rows[0].option.terms[0].call, { dataType: 'closing', asOf: null });
  render(<AnalystOptionsReview board={value} />);
  const readings = within(card('UUP')).getByRole('table', { name: 'UUP readings' });
  expect(within(readings).getAllByRole('row').map(line => line.textContent)).toEqual(
    ['Now1W1M3M', 'IVOL Premium20%6%12%N/A', '1D15D30D90D', 'Volume12%8%21%N/A']);
  expect(within(readings).getByText('21%')).toHaveClass('is-negative');
  const options = within(card('UUP')).getByRole('table', { name: 'UUP options' });
  expect(within(options).getAllByRole('row')[0]).toHaveTextContent('Call closePut close');
  expect(within(options).getAllByTitle(/the last session’s closing quote/)).toHaveLength(2);
});

test('Trade and Trend alone shade the top bar', () => {
  const shade = (trade, trend) => {
    const value = current();
    const uup = value.rows[0];
    uup.trade = trade && { ...uup.trade, direction: trade };
    uup.proxy = { trade };
    uup.own = { ...uup.own, trend };
    uup.volatility = { ...uup.volatility, read: 'expensive' };
    const { unmount } = render(<AnalystOptionsReview board={value} />);
    const { className } = within(card('UUP')).getByTitle(/^Options expensive/);
    unmount();
    return className.match(/is-\w+/)?.[0] || 'white';
  };
  expect([shade('BULLISH', 'BULLISH'), shade('BEARISH', 'BEARISH'), shade('BULLISH', 'BEARISH'), shade('NEUTRAL', 'BULLISH'),
    shade(null, 'BEARISH'), shade('BULLISH', null), shade(null, null)]).toEqual(
    ['is-bullish', 'is-bearish', 'white', 'white', 'is-bearish', 'is-bullish', 'white']);
});

test('a range from the review\'s own day is drawn, and a newer Trend names its product and date', () => {
  const value = current();
  Object.assign(value.rows[0].own, { date: '2026-12-15', product: 'risk-ranges' });
  Object.assign(value.rows[1].own, { trendDate: '2026-12-15', trendProduct: 'portfolio-solutions' });
  render(<AnalystOptionsReview board={value} />);
  expect(within(research('UUP')[3]).getByRole('img')).toHaveAccessibleName('Price 30.19 · Risk Range 29.75–30.45 · 63%');
  expect(research('TLT')[2]).toHaveTextContent(/^TrendBullishPortfolio Solutions · Dec 15$/);
});

test('a Trend from what the security follows names it, with the published word on hover', () => {
  const value = current();
  Object.assign(value.rows[1].own, { trendDate: '2026-12-15', trendProduct: 'risk-ranges', trendVia: 'UST 30Y Yield' });
  render(<AnalystOptionsReview board={value} />);
  const [, , trend, range] = research('TLT');
  expect(within(range).getByRole('img')).toHaveAccessibleName('Price 5.24% · Risk Range 5.18%–5.34% · 38%');
  expect(range).toHaveTextContent(/UST 30Y Yield \(moves opposite\) · Dec 15$/);
  expect(trend).toHaveTextContent(/^TrendBullishvia UST 30Y Yield · Dec 15$/);
  expect(within(trend).getByTitle('Risk Ranges: UST 30Y Yield Bearish · Dec 15')).toBeInTheDocument();
});

test('a name with no range printed for the session has no card, and a board of them says so', () => {
  const value = current();
  value.rows[0].underlying.date = '2026-12-14';
  const { rerender } = render(<AnalystOptionsReview board={value} />);
  expect(screen.queryByRole('region', { name: 'UUP' })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Currencies' })).toBeNull();
  expect(card('TLT')).toBeInTheDocument();
  rerender(<AnalystOptionsReview board={{ ...value, marketDate: '2026-12-16' }} />);
  expect(screen.getByText('No Risk Ranges for Dec 16 yet.')).toBeInTheDocument();
});

test('a blue border marks agreeing Trade and Trend at the right end of the range on decelerating volume', () => {
  const prime = (trade, trend, price, d30, changes = {}, tick = 'BULLISH') => {
    const value = current();
    const uup = value.rows[0];
    Object.assign(uup, { trade: { ...uup.trade, direction: trade }, proxy: { trade }, tick: { ...uup.tick, direction: tick },
      own: { ...uup.own, trend, date: '2026-12-14' }, underlying: { ...uup.underlying, low: 100, high: 130, price, inverse: false, ...changes },
      volume: { date: '2026-12-15', volume: 1200000, d1: 5, d15: 5, d30, d90: 5 } });
    const { unmount } = render(<AnalystOptionsReview board={value} />);
    const ringed = card('UUP').classList.contains('is-prime');
    unmount();
    return ringed;
  };
  expect(prime('BULLISH', 'BULLISH', 109, -5)).toBe(true);
  expect(prime('BEARISH', 'BEARISH', 121, -5)).toBe(true);
  // Tick never counts.
  expect(prime('BULLISH', 'BULLISH', 109, -5, {}, 'BEARISH')).toBe(true);
  expect([prime('BULLISH', 'BULLISH', 111, -5), prime('BEARISH', 'BEARISH', 119, -5), prime('BULLISH', 'BULLISH', 121, -5),
    prime('BULLISH', 'BULLISH', 99, -5), prime('BULLISH', 'BULLISH', 109, 5), prime('BULLISH', 'BULLISH', 109, null),
    prime('BEARISH', 'BULLISH', 109, -5), prime('NEUTRAL', 'NEUTRAL', 109, -5), prime(null, 'BULLISH', 109, -5),
    prime('BULLISH', 'BULLISH', null, -5)]).toEqual(Array(10).fill(false));
  // A yield's top is the bond fund's low end.
  expect([prime('BULLISH', 'BULLISH', 128, -5, { inverse: true }), prime('BULLISH', 'BULLISH', 102, -5, { inverse: true })]).toEqual([true, false]);
});

test('each expiry shows its skew and the put against a put spread; a saved review without them shows no table', () => {
  const value = current();
  const { rerender } = render(<AnalystOptionsReview board={value} />);
  expect(screen.queryByRole('table', { name: 'UUP skew and put spread' })).toBeNull();
  const [short, between, long] = value.rows[0].option.terms;
  const skew = { points: 7.5, putVol: 0.226, callVol: 0.151, putStrike: 29, callStrike: 31, impliedMove: 1 };
  Object.assign(short, { skew, wingsReason: null, putSpread: { soldStrike: 29, credit: 0.4, cost: 0.6, breakEven: 29.4, breakEvenPct: -2.62, maxGain: 0.4, putBetterBelow: 28.6, savedPct: 40 } });
  Object.assign(between, { skew: { points: null }, putSpread: null, wingsReason: null });
  Object.assign(long, { skew: { ...skew, points: -1.2 }, putSpread: null, wingsReason: null });
  rerender(<AnalystOptionsReview board={value} />);
  const lines = within(screen.getByRole('table', { name: 'UUP skew and put spread' })).getAllByRole('row');
  expect(lines[1]).toHaveTextContent(/^SellCostB\/EMaxPut <$/);
  expect(lines[2]).toHaveTextContent(/^Dec 31Puts 7\.5290\.6029\.400\.4028\.60$/);
  expect(within(lines[2]).getAllByRole('cell')[1]).toHaveAttribute('title', '29 put 22.6% against 31 call 15.1%');
  expect(within(lines[2]).getAllByRole('cell')[3]).toHaveAttribute('title',
    'Put alone 1.00, break-even 29.00 · selling the 29 put pays back 40% of it · spread break-even 2.6% below the price · $60 at risk per spread');
  expect(lines[3]).toHaveTextContent(/^In betweenN\/AN\/AN\/AN\/AN\/AN\/A$/);
  expect(lines[4]).toHaveTextContent(/^Mar 19Calls 1\.2N\/A/);
  expect(within(lines[4]).getAllByRole('cell')[3]).toHaveAttribute('title', 'IBKR sent no two-sided quote');
});

test('a stock\'s earnings sit among its expiries, above every one priced with the report inside', () => {
  const lines = (earnings) => {
    const { unmount } = render(<AnalystOptionsReview board={board({ rows: [row('UUP', 'currencies', { earnings })] })} messageId="m1" />);
    const text = within(screen.getByRole('table', { name: 'UUP options' })).getAllByRole('row').slice(2).map(line => line.cells[0].textContent);
    unmount();
    return text;
  };
  const report = { date: '2027-01-28', endDate: null, session: 'after-close', estimated: true, source: 'Yahoo Finance', asOf: '2026-12-10T18:50:00Z' };
  expect(lines(report)).toEqual(['Dec 31 21d', 'In between', 'Earnings Jan 28 after the close, estimated', 'Mar 19 99d']);
  // On expiry day a report before the open still moves the option; one after the close comes too late.
  expect(lines({ ...report, date: '2026-12-31', session: 'before-open', estimated: false })[0]).toBe('Earnings Dec 31 before the open');
  expect(lines({ ...report, date: '2026-12-31' })).toEqual(['Dec 31 21d', 'In between', 'Earnings Dec 31 after the close, estimated', 'Mar 19 99d']);
  // Past every expiry it closes the list, as does a date nobody has.
  expect(lines({ ...report, date: '2027-04-22', endDate: '2027-04-26', session: null })[3]).toBe('Earnings Apr 22 to Apr 26, estimated');
  expect(lines({ date: null, reason: 'Earnings date unavailable' })[3]).toBe('Earnings N/A');
  // A fund has none, and an earlier review never carried one.
  expect(lines(null)).toHaveLength(3);
  expect(lines(undefined)).toHaveLength(3);
});
