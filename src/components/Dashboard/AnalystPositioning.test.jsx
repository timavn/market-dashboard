import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AnalystPositioning, { actionText, forgetPositioning } from './AnalystPositioning';
import { analystWorkspaceApi as api } from '../../services/analyst/analystClient';
import { MarketDataService } from '../../services/api/marketDataService';
import usePositionRisk from '../../hooks/usePositionRisk';

jest.mock('../../services/analyst/analystClient', () => ({ analystWorkspaceApi: { request: jest.fn() } }));
jest.mock('../../hooks/useOptionUnderlyings', () => ({ __esModule: true, default: () => ({ ready: true, underlyings: {} }) }));
jest.mock('../../hooks/useSecurityRisk', () => ({ __esModule: true, default: () => null }));
jest.mock('./SecurityRangeChart', () => ({ __esModule: true, default: ({ symbol }) => <div data-testid="range-chart">{symbol}</div> }));
jest.mock('../../services/api/marketDataService', () => ({ MarketDataService: { getSecurityRecords: jest.fn() } }));
jest.mock('../../hooks/usePositionRisk', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../hooks/useEarningsDates', () => ({ __esModule: true, default: () => ({ NFLX: { date: '2027-01-19', session: 'after', estimated: false } }) }));

const row = (ticker, extra = {}) => ({ ticker, security: `${ticker} Inc`, side: 'long', option: null, weightPct: 3, minPct: 1, maxPct: 4, status: 'backed',
  backing: [{ product: 'ETF Pro', detail: 'Long', date: '2026-10-01', isNew: false }], added: [], cameOff: [], against: [], riskRange: null, action: null, changed: false, ...extra });
const VIEW = { version: 1, asOf: '2026-12-30T15:00:00Z', day: '2026-12-30', nlv: 100000, weightsAtClose: null, rangesRead: true, notes: [],
  headline: { positions: 3, remove: 1, reduce: 1, add: 0, changed: 2, unbacked: 1 }, uncovered: ['ODD'],
  rows: [
    row('GONE', { status: 'none', backing: [], cameOff: [{ product: 'ETF Pro', detail: 'Removed Long', date: '2026-12-29', recent: true }], action: { kind: 'remove' }, changed: true }),
    row('HALF', { cameOff: [{ product: 'Real-Time Alert', detail: 'Sell', date: '2026-12-28', recent: true }], action: { kind: 'reduce', toPct: 1 }, changed: true,
      riskRange: { low: 90, high: 110, asOf: '2026-12-30', cadence: 'daily' } }),
    row('KEEP'),
  ],
  roth: { account: 'Roth IRA', asOf: '2026-12-29', product: 'Go-Anywhere Portfolio', publishedDate: '2026-12-29',
    rows: [{ ticker: 'XLE', side: 'long', weightPct: 10, status: 'none', dateAdded: null, action: { kind: 'remove' } },
      { ticker: 'UUP', side: 'long', weightPct: null, status: 'not-held', dateAdded: '2026-12-28', action: { kind: 'add', toPct: null } }] } };
const BOARD = { version: 1, asOf: '2026-12-30', minSessions: 60, rows: [
  { symbol: 'NFLX', asOf: '2026-12-30', sessions: 250, ivPct: 50.5, ivRank: 97, ivPercentile: 99, realizedPct: 31.1, premiumPts: 19.4, premiumZ: 1.61 },
  { symbol: 'HALF', asOf: '2026-12-30', sessions: 250, ivPct: 20, ivRank: 10, ivPercentile: 12, realizedPct: 22, premiumPts: -2, premiumZ: -0.4 },
  { symbol: 'NEW', asOf: '2026-12-30', sessions: 28, ivPct: 67.9, ivRank: null, ivPercentile: null, realizedPct: null, premiumPts: null, premiumZ: null }] };
const PORTFOLIO = { holdings: [{ symbol: 'HALF', quantity: 10, currentPrice: 100, marketValue: 1000, dayChangePercent: -1.25 },
  { symbol: 'KEEP', quantity: 10, currentPrice: 109, marketValue: 1090, dayChangePercent: 0.5 }], accountSummary: { netLiquidation: 100000 } };
const field = (value, extra = {}) => ({ status: 'available', value, source: 'Risk Ranges', asOf: '2026-12-30', ...extra });
const RECORDS = { rows: { KEEP: { research: { trade: field('BULLISH'), trend: field('BULLISH') }, risk: { atrPct: field(1.8), sizing: field({ stopDistancePct: 3.6 }) } } } };
const RISK = { status: 'ready', data: { asOf: '2026-12-29', window: 126, portfolio: { volPct: 12.3, beta: 0.49 }, rows: [
  { symbol: 'KEEP', assetClass: 'Equity', beta: 1.1, volPct: 22, riskSharePct: 40, bookCorrelation: 0.82, peers: { most: [{ symbol: 'HALF', correlation: 0.6 }], least: [{ symbol: 'GONE', correlation: -0.2 }] } },
  { symbol: 'HALF', assetClass: 'Commodity', beta: 0.2, volPct: 15, riskSharePct: 10, bookCorrelation: 0.31, peers: { most: [], least: [] } }] } };

beforeEach(() => { forgetPositioning(); api.request.mockReset(); MarketDataService.getSecurityRecords.mockResolvedValue(RECORDS); usePositionRisk.mockReturnValue(RISK); api.request.mockImplementation(async path => (path.startsWith('/positioning/opportunities') ? BOARD : VIEW)); });
const open = async () => { const view = render(<AnalystPositioning onBack={() => {}} portfolioData={PORTFOLIO} />); await screen.findByRole('table', { name: 'Equity positions' });
  await screen.findAllByText('Bull'); return view; };
const line = name => screen.getByRole('button', { name: `${name} detail` }).closest('tr');
const cells = name => within(line(name)).getAllByRole('cell').map(cell => cell.textContent);

test('the action reads in shares of NLV, never share counts', () => {
  expect([actionText({ kind: 'remove' }), actionText({ kind: 'reduce', toPct: 1.25 }), actionText({ kind: 'reduce', toPct: null }), actionText({ kind: 'add', toPct: 4 }), actionText(null)])
    .toEqual(['Remove', 'Reduce to MIN 1.25%', 'Reduce', 'Room to MAX 4%', null]);
});

test('the sheet groups holdings by asset class with every column filled from its own source', async () => {
  await open();
  expect(api.request).toHaveBeenCalledWith('/positioning');
  expect(MarketDataService.getSecurityRecords).toHaveBeenCalledWith(['GONE', 'HALF', 'KEEP'], expect.objectContaining({ fields: 'research,risk' }));
  expect(usePositionRisk).toHaveBeenLastCalledWith([{ symbol: 'GONE', weightPct: 3 }, { symbol: 'HALF', weightPct: 3 }, { symbol: 'KEEP', weightPct: 3 }]);
  expect(screen.getAllByRole('table').map(table => table.getAttribute('aria-label')))
    .toEqual(['Action queue', 'Equity positions', 'Commodity positions', 'Not labelled positions', 'Roth IRA positions']);
  // Ticker, Pos, Price, Day, Risk Range, Trade, Trend, Products, ATR, IV rank, Corr, NLV, Min – Max, Action
  expect(cells('HALF')).toEqual(['HALF', 'Long', '100.00', '−1.25%', '50%', '—', '—', 'ETFPRTA', '—', '10', '0.31', '3.0%', '', 'Reduce to MIN 1%']);
  expect(cells('GONE')).toEqual(['GONE', 'Long', '—', '—', '—', '—', '—', 'NoneETFP', '—', '—', '—', '3.0%', '', 'Sell']);
  expect(screen.getByText(/Not covered by the products: ODD/)).toBeInTheDocument();
  const roth = within(screen.getByRole('table', { name: 'Roth IRA positions' }));
  expect(roth.getAllByRole('row').slice(1).map(line => line.lastChild.textContent)).toEqual(['Remove', 'Add']);
});

test('the row is the notification: red for what came off, blue for the range rule', async () => {
  VIEW.rows[2].riskRange = { low: 90, high: 110, asOf: '2026-12-30', cadence: 'daily' };
  await open();
  VIEW.rows[2].riskRange = null;
  expect(line('GONE')).toHaveClass('is-red');
  expect(line('HALF')).toHaveClass('is-red');
  expect(line('KEEP')).toHaveClass('is-blue');
  expect(cells('KEEP').slice(5, 7).concat(cells('KEEP').at(-1))).toEqual(['Bull', 'Bull', 'Trim to MIN 1%']);
  const queue = within(screen.getByRole('table', { name: 'Action queue' })).getAllByRole('row').slice(1).map(item => item.textContent);
  expect(queue).toEqual(['GONESellCame off, nothing backs it3.0%1 – 4%', 'HALFReduce to MIN 1%A product came off, others still back it3.0%1 – 4%',
    'KEEPTrim to MIN 1%High end of Risk Range, bullish Trade and Trend3.0%1 – 4%']);
  const tiles = screen.getByRole('region', { name: 'Summary' }).querySelector('.positioning__tiles');
  expect([...tiles.querySelectorAll('div')].map(tile => tile.textContent)).toEqual(['Positions3', 'Sell1', 'Reduce1', 'Trim1', 'Add0', 'Unbacked1', 'Book volatility12.3%', 'Book beta0.49']);
});

test('clicking a row opens its detail on the right, and Escape or Close shuts it', async () => {
  await open();
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'HALF detail' }));
  const detail = within(screen.getByRole('complementary', { name: 'HALF detail' }));
  expect(detail.getByText('Reduce to MIN 1%')).toBeInTheDocument();
  expect(detail.getByTestId('range-chart')).toHaveTextContent('HALF');
  const figures = Object.fromEntries([...screen.getByRole('complementary').querySelectorAll('.positioning__figures div')].map(item => [item.firstChild.textContent, item.lastChild.textContent]));
  expect(figures).toMatchObject({ Price: '100.00', Day: '−1.25%', NLV: '3.0%', 'Min – Max': '1 – 4%', 'Risk Range': '90 – 110', 'In range': '50%', Volatility: '15.0%', Beta: '0.20',
    'Corr to book': '0.31', 'Risk share': '10.0%', 'IV 30d': '20.0%', 'IV rank': '10', 'IV − realized z': '−0.40' });
  expect(within(detail.getByRole('table', { name: 'Product references' })).getAllByRole('row').map(item => item.textContent))
    .toEqual(['ETF ProLongOct 1Backing', 'Real-Time AlertSellDec 28Came off']);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  fireEvent.click(line('KEEP'));
  const keep = within(screen.getByRole('complementary', { name: 'KEEP detail' }));
  expect(within(keep.getByRole('table', { name: 'Moves with' })).getAllByRole('row').map(item => item.textContent)).toEqual(['HALFMost0.60', 'GONELeast−0.20']);
  fireEvent.click(keep.getByRole('button', { name: 'Close detail' }));
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
});

test('Refresh asks for a new read', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByRole('button', { name: 'Refresh' });
  expect(api.request).toHaveBeenLastCalledWith('/positioning?refresh=1');
});

test('a failed read says so and keeps nothing invented on screen', async () => {
  api.request.mockRejectedValue(new Error('Verified IBKR holdings were unavailable.'));
  render(<AnalystPositioning onBack={() => {}} portfolioData={null} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Verified IBKR holdings were unavailable.');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

test('Opportunities ranks implied volatility and sorts on a column', async () => {
  await open();
  fireEvent.click(screen.getByRole('tab', { name: 'Opportunities' }));
  const table = await screen.findByRole('table', { name: 'Option opportunities' });
  const tickers = () => within(table).getAllByRole('row').slice(1).map(line => line.firstChild.textContent);
  expect(tickers()).toEqual(['NFLX', 'HALF', 'NEW']);
  expect(within(table).getAllByRole('row')[2]).toHaveTextContent('Held');
  expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Jan 19');
  fireEvent.click(within(table).getByRole('button', { name: 'IV rank' }));
  expect(tickers()).toEqual(['HALF', 'NFLX', 'NEW']);
});

test('opened from the dock it is titled Portfolio and closes its own window, with no way back to the Analyst', async () => {
  const onClose = jest.fn();
  render(<AnalystPositioning onClose={onClose} portfolioData={PORTFOLIO} />);
  await screen.findByRole('table', { name: 'Equity positions' });
  expect(screen.getByText('Portfolio')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Back to The Analyst' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close Portfolio' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
