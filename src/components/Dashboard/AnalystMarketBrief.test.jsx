import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AnalystMarketBrief, { forgetMarketBrief, mergeBrief } from './AnalystMarketBrief';
import { stagger } from './AnalystMarketBriefReport';
import { analystWorkspaceApi as api } from '../../services/analyst/analystClient';
import CATALOG from '../../constants/marketBriefCatalog.json';

jest.mock('../../services/analyst/analystClient', () => ({ analystWorkspaceApi: { request: jest.fn() } }));
jest.mock('./AnalystSourceEmail', () => ({ __esModule: true, default: ({ messageId, quote }) => <div data-testid="email">{messageId}: {quote}</div> }));

const NONE = { d1: null, d15: null, m1: null, m3: null, ytd: null };
const row = (id, name, extra = {}) => ({ id, name, sub: null, unit: 'pct', digits: null, price: null, changes: NONE, tick: null, trade: null, trend: null, range: null, fund: null, cftc: null, ...extra });
const line = (product, label, text, extra = {}) => ({ product, label, time: '2026-12-29T13:30:00.000Z', messageId: `m-${product}`, markets: ['WTI crude'], text, quote: text, ...extra });
const section = (id, extra = {}) => ({ id, label: CATALOG.sections.find((item) => item.id === id).label, generatedAt: '2026-12-29T14:00:00.000Z', groups: [], excerpts: [], ...extra });
const PRODUCTS = [{ id: 'top-3-things', label: 'Top 3 Things', status: 'out', time: '2026-12-29T13:30:00.000Z' }, { id: 'the-call', label: 'The Call', status: 'missing', time: null }];
const oil = row('CL', 'WTI crude', { digits: 2, price: { value: 78.4, asOf: '2026-12-29T14:00:00Z' }, changes: { ...NONE, d1: -1.2 }, range: { low: 77.08, high: 84.08, date: '2026-12-29', position: 0.19 },
  trend: { direction: 'BEARISH', date: '2026-12-29', source: 'Risk Ranges' }, fund: { ticker: 'USO', side: 'Short', low: 90, high: 110, added: '2026-12-21' }, cftc: { z: -1.42, net: 90000, reportDate: '2026-12-22', contract: 'WTI Crude Oil', cohort: 'Managed money' } });
const full = () => ({ marketDate: '2026-12-29', generatedAt: '2026-12-29T14:00:00.000Z', products: PRODUCTS, failed: [], sections: {
  usd: section('usd', { groups: [{ label: 'Currencies', rows: [row('USD', 'US Dollar Index', { digits: 2, price: { value: 106.2 }, changes: { ...NONE, d1: 0.14 } })] }],
    correlations: { asOf: '2026-12-28', rows: [{ key: 'SPX', label: 'SPX', d15: -0.81, d30: -0.55, d90: 0.1, d180: null }] } }),
  vol: section('vol', { gauges: [{ key: 'VIX', name: 'VIX', market: 'S&P 500', unit: '%', level: 15.55, changes: { d1: 0.78, w1: -3, d15: null, m1: null, m3: null, ytd: null }, percentile: 19, dayMove: 0.98, realized: 24.3, premium: -36, range: { low: 14.32, high: 25.92, position: 0.106, trend: 'BULLISH', date: '2026-12-29' } }] }),
  rates: section('rates', { groups: [{ label: 'Treasuries', rows: [row('UST10Y', '10-year yield', { unit: 'yield', digits: 3, price: { value: 5.066 }, changes: { ...NONE, d1: 3 } })] }, { label: 'Credit', rows: [row('HYG', 'High yield')] }],
    nowcast: { rows: [{ month: 'December 2026', low: 3.27, base: 3.38, high: 3.49, consensus: null, releaseAt: '2027-01-13T13:30:00Z' }] } }),
  eq: section('eq', { breadth: { advancing: 260, declining: 240, above50: 55.4, above200: 61, highs: 12, lows: 4, median: 0.05, leading: { name: 'Energy', change: 1.1 }, lagging: null } }),
  msr: section('msr', { report: { date: '2026-12-28', signals: [{ id: 'spxGammaExposure', label: 'SPX Gamma Exposure', value: 'Neutral', tone: 'neutral' }], zeroGamma: 7428, lowerPvBand: 7279, upperPvBand: 7483, gammaThrottle: -0.75,
    gammaThrottleRank: { percentile: 63, since: '2026-09-14' }, gexRank: { percentile: 40.2, window: '1Y' }, realizedVolatility: 18.58, realizedVolatilityRank: null, strikes: [7300, 7425, 7450], price: 7396.5, paragraphs: ['Neutral territory.'], charts: [{ id: 'c1', url: '/chart.png' }] } }),
  cmd: section('cmd', { groups: [{ label: 'Energy', rows: [oil] }], excerpts: [line('top-3-things', 'Top 3 Things', 'Oil remains Bearish TRADE and TREND')] }),
  cry: section('cry') } });

beforeEach(() => { forgetMarketBrief(); api.request.mockReset(); api.request.mockResolvedValue(full()); });
const open = async () => { const view = render(<AnalystMarketBrief onBack={() => {}} />); await screen.findByText('Products today'); return view; };
const module = (name) => screen.getByRole('region', { name });

test('opening generates every section, in the order asked for, with the day and its products', async () => {
  await open();
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(api.request).toHaveBeenCalledWith('/brief?sections=usd,vol,rates,eq,msr,cmd,cry');
  expect(screen.getAllByRole('region').map((node) => node.getAttribute('aria-label'))).toEqual(CATALOG.sections.map((item) => item.label));
  expect(screen.getByText('Tuesday, December 29')).toBeInTheDocument();
  const contents = within(screen.getByRole('navigation', { name: 'Contents' }));
  expect(contents.getByRole('button', { name: /Commodities/ })).toHaveTextContent('WTI 78.40 -1.20%');
  expect(contents.getByRole('button', { name: /Rates/ })).toHaveTextContent('10Y 5.066% +3.0 bp');
  expect(contents.getByRole('button', { name: /Market Situation/ })).toHaveTextContent('Gamma Neutral');
  expect(contents.getByText('The Call').parentElement).toHaveTextContent('Not out');
  expect(contents.getByText('Top 3 Things').parentElement).toHaveTextContent('05:30');
});

test('a row reads its price, range, signals, listing and positioning, and what is missing reads N/A', async () => {
  await open();
  const cells = [...within(module('Commodities')).getByRole('row', { name: /^WTI crude/ }).children].map((cell) => cell.textContent);
  expect(cells).toEqual(['WTI crude', '78.40', '-1.20', 'N/A', 'N/A', 'N/A', 'N/A', 'N/A', 'N/A', 'Bearish', '77.08', '', '84.08', 'USO Short', '-1.4']);
  expect(within(module('Rates & Fixed Income')).getByRole('row', { name: /10-year yield/ })).toHaveTextContent('5.066%+3.0');
  expect(within(module('Rates & Fixed Income')).getByRole('row', { name: /December 2026/ })).toHaveTextContent('3.27%3.38%3.49%N/AJan 13 05:30 PT');
  expect(document.body.textContent).not.toContain('—');
});

test('volatility shows its regime and the VIX in its Risk Range', async () => {
  await open();
  const vol = within(module('Volatility'));
  expect(vol.getByRole('row', { name: /S&P 500/ })).toHaveTextContent('15.55+0.78%-3.00%');
  expect(vol.getByRole('row', { name: /S&P 500/ })).toHaveTextContent('19Low±1.0%24.3%-36%');
  expect(within(vol.getByRole('table', { name: 'VIX Risk Range' })).getByRole('row', { name: /VIX/ })).toHaveTextContent('Bullish14.3225.92');
});

test('the Market Situation Report shows its matrix, ranks and levels, and says when it is an earlier day\'s', async () => {
  await open();
  const report = within(module('Market Situation Report'));
  expect(report.getByText('Report of Dec 28')).toBeInTheDocument();
  expect(report.getByRole('row', { name: /SPX Gamma Exposure/ }).querySelector('[aria-current]')).toHaveTextContent('Neutral');
  expect(report.getByRole('row', { name: /Gamma throttle/ })).toHaveTextContent('-0.7563rd since Sep 14, GEX 40th over 1Y');
  expect(report.getByRole('figure')).toHaveAccessibleName('S&P 500 levels: PV band low 7,279, Zero gamma 7,428, PV band high 7,483, S&P 500 7,397');
  fireEvent.click(report.getByTitle('Enlarge'));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Close chart' })).toBeNull();
});

test('Refresh reads its own section again and marks what is new', async () => {
  await open();
  const next = full();
  api.request.mockResolvedValue({ ...next, products: PRODUCTS.map((product) => ({ ...product, status: 'out', time: '2026-12-29T14:29:00Z' })), sections: { cmd: section('cmd', {
    generatedAt: '2026-12-29T14:31:00.000Z', groups: next.sections.cmd.groups, excerpts: [...next.sections.cmd.excerpts, line('the-call', 'The Call', 'Oil has not moved to a bullish trade signal')] }) } });
  expect(within(module('Commodities')).getByText('Not out at 06:00').parentElement).toHaveTextContent('The Call');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh Commodities' }));
  await screen.findByText('06:31 PT');
  expect(api.request).toHaveBeenLastCalledWith('/brief?sections=cmd');
  expect(screen.getAllByText('New')).toHaveLength(1);
  expect(within(module('Commodities')).getByRole('row', { name: /The Call/ })).toHaveTextContent('NewOil has not moved');
  expect(within(module('Commodities')).queryByText(/Not out at/)).toBeNull();
  expect(within(module('Crypto')).getByText('Not out at 06:00')).toBeInTheDocument();
});

test('a failed refresh keeps the section and says so', async () => {
  await open();
  api.request.mockRejectedValue(new Error('down'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh Crypto' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed, as of 06:00 PT');
});

test('a first load that fails leaves each section with its own Refresh', async () => {
  api.request.mockRejectedValue(new Error('down'));
  render(<AnalystMarketBrief onBack={() => {}} />);
  await waitFor(() => expect(screen.getAllByText('Unavailable')).toHaveLength(7));
  expect(screen.getAllByRole('button', { name: /^Refresh / })).toHaveLength(8);
});

test('reopening shows the last brief at once while a new one is generated', async () => {
  const view = await open();
  view.unmount();
  let finish;
  api.request.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(<AnalystMarketBrief onBack={() => {}} />);
  expect(screen.getByRole('row', { name: /WTI crude 78.40/ })).toBeInTheDocument();
  expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  await act(async () => finish(full()));
  expect(screen.queryAllByRole('status')).toHaveLength(0);
});

test('Source opens the product\'s own email at the quoted line, and closes again', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(screen.getByTestId('email')).toHaveTextContent('m-top-3-things: Oil remains Bearish TRADE and TREND');
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(screen.queryByTestId('email')).toBeNull();
});

test('a new day starts clean, with nothing carried over or marked new', () => {
  const merged = mergeBrief(mergeBrief(null, full()), { marketDate: '2026-12-30', products: [], sections: { cmd: section('cmd', { excerpts: [line('the-call', 'The Call', 'x')] }) } });
  expect(Object.keys(merged.sections)).toEqual(['cmd']);
  expect(merged.sections.cmd.excerpts[0].isNew).toBe(false);
});

test('level labels too close to share a row take the next one', () => {
  expect(stagger([{ at: 60 }, { at: 57 }, { at: 90 }], 9).map((item) => [item.at, item.row])).toEqual([[57, 0], [60, 1], [90, 0]]);
});

test('opened from the dock it closes its own window, with no way back to the Analyst', async () => {
  const onClose = jest.fn();
  render(<AnalystMarketBrief onClose={onClose} />);
  await screen.findByText('Products today');
  expect(screen.queryByRole('button', { name: 'Back to The Analyst' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close The Brief' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
