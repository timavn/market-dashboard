import React from 'react';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AnalystPortfolioAudit, { parsePortfolioAudit } from './AnalystPortfolioAudit';

const row = (ticker, status, changes = {}) => ({ ticker, security: `${ticker} Inc`, side: 'short', weightPct: 2.7, assetClass: 'Equity',
  group: 'Communication Services', region: 'US', beta: 0.07, volPct: 61.4, status, backing: [], signals: [], against: [], closed: [],
  lastCall: null, lastUpdate: null, lastUpdateBy: null, sizing: { minPct: 2.5, maxPct: 4.5, asOf: '2026-11-27' }, ...changes });

const sheet = (changes = {}) => ({
  version: 1, asOf: '2026-11-27T18:05:00Z', nlv: 191659, accounts: ['U1'],
  headline: { positions: 5, none: { count: 1, pct: 2.7, sharePct: 17.8, long: { count: 0, pct: 0, sharePct: 0 }, short: { count: 1, pct: 2.7, sharePct: 17.8 } },
    backed: { count: 2, pct: 12.5, sharePct: 82.2, long: { count: 2, pct: 12.5, sharePct: 82.2 }, short: { count: 0, pct: 0, sharePct: 0 } },
    cash: { count: 1, pct: 18.2 }, notCovered: { count: 1, pct: 0.2 }, against: 1, unlabelled: 1 },
  rows: [
    row('CHTR', 'none', { lastCall: { product: 'Real-Time Alert', detail: 'Cover', date: '2026-11-09' }, lastUpdate: '2026-11-09',
      lastUpdateBy: { product: 'Real-Time Alert', detail: 'Cover', date: '2026-11-09' },
      against: [{ product: 'The Call', detail: 'Bullish Trade', date: '2026-11-05' }] }),
    row('ILS', 'backed', { side: 'long', weightPct: 10.1, assetClass: 'Alternative', group: 'Insurance', region: 'Global', lastUpdate: '2026-11-27', lastUpdateBy: { product: 'Portfolio Solutions', detail: '', date: '2026-11-27' },
      backing: [{ product: 'ETF Pro', detail: 'Long', date: '2026-10-22', confirmed: '2026-11-22' }, { product: 'Portfolio Solutions', detail: '#4', date: '2026-11-27' }] }),
    row('XLV', 'backed', { side: 'long', weightPct: 2.4, sizing: null, assetClass: null, group: null, region: null, lastUpdate: '2026-11-27',
      backing: [{ product: 'ETF Pro', detail: 'Long', date: '2025-10-14', confirmed: '2026-11-22' }],
      closed: [{ product: 'Real-Time Alert', detail: 'Sell', date: '2026-11-23' }] }),
    row('TBIL', 'backed', { side: 'long', weightPct: 18.2, backing: [{ product: 'Cash', detail: '', date: null }] }),
    row('KXCPIYOY', 'not-covered', { side: 'long', weightPct: 0.2, assetClass: null, beta: null, volPct: null }),
  ],
  rollup: [{ label: 'Equity', count: 1, longPct: 0, shortPct: 2.7 }, { label: 'Unlabelled', count: 1, longPct: 2.4, shortPct: 0 }],
  roth: { account: 'Roth IRA', asOf: '2026-11-26', product: 'Go-Anywhere Portfolio', publishedDate: '2026-11-23',
    rows: [{ ticker: 'GII', side: 'long', weightPct: 20, status: 'none', dateAdded: null },
      { ticker: 'CLOX', side: 'long', weightPct: 50, status: 'backed', dateAdded: '2026-10-02' },
      { ticker: 'TBIL', side: 'long', weightPct: 30, status: 'cash', dateAdded: null }],
    notHeld: [{ ticker: 'UUP', side: 'long', dateAdded: '2026-10-30' }] },
  notes: [], ...changes,
});

const report = value => `## Portfolio Audit\n\n\`\`\`analyst-portfolio-audit\n${JSON.stringify(value)}\n\`\`\`\n`;

describe('Portfolio Audit', () => {
  test('reads the sheet from the saved report and ignores anything else', () => {
    expect(parsePortfolioAudit(report(sheet())).headline.none.count).toBe(1);
    expect(parsePortfolioAudit('## Portfolio Audit\n\nIB Gateway is unavailable.')).toBeNull();
    expect(parsePortfolioAudit(report({ version: 2 }))).toBeNull();
  });

  test('leads with the positions no product backs, with their last call', () => {
    render(<AnalystPortfolioAudit sheet={sheet()} messageId="m1" />);
    const table = screen.getByRole('table', { name: 'Unsupported positions' });
    const cells = within(within(table).getByText('CHTR').closest('tr')).getAllByRole('cell').map(cell => cell.textContent);
    expect(cells).toEqual(['CHTR', 'Short', '2.7%', 'Equity / Communication Services / US', '2.5 – 4.5%', 'RTA Cover', 'Nov 9']);
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(
      ['Ticker', 'Position', 'NLV', 'Class / Group / Region', 'Min – Max', 'Product', 'Last update']);
    // Shares are of gross exposure, so a levered book still adds to 100%.
    const headline = within(screen.getByLabelText('Headline'));
    // Statuses down the side, Long and Short across.
    expect(headline.getAllByRole('row').map(line => [...line.cells].map(cell => cell.textContent).filter(Boolean))).toEqual(
      [['Long', 'Short'], ['Unsupported', '0 (0.0%)', '1 (17.8%)'], ['Supported', '2 (82.2%)', '0 (0.0%)'], ['NLV', '$191,659']]);
    expect(headline.getByText('1 (17.8%)')).toHaveClass('is-negative');
    expect(headline.queryByText('Signal only')).not.toBeInTheDocument();
    expect(headline.queryByText('Called against')).not.toBeInTheDocument();
    expect(headline.queryByText('Unlabelled')).not.toBeInTheDocument();
    expect(screen.queryByText(/positions · as of/)).not.toBeInTheDocument();
  });

  test('names what backs each listed position, and what else has been said', () => {
    render(<AnalystPortfolioAudit sheet={sheet()} messageId="m1" />);
    const table = screen.getByRole('table', { name: 'Supported positions' });
    const cells = ticker => within(within(table).getByText(ticker).closest('tr')).getAllByRole('cell').map(cell => cell.textContent);
    expect(cells('ILS').slice(4)).toEqual(['2.5 – 4.5%', 'ETFP / PS #4', 'Nov 27']);
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent).slice(4)).toEqual(['Min – Max', 'Supported by', 'Last update']);
    // An unlabelled security says so; the backing product reads alone, with no date.
    expect(cells('XLV').slice(3)).toEqual(['Unlabelled', '—', 'ETFP', 'Nov 27']);
    // Cash is always supported, as cash.
    expect(cells('TBIL').slice(5)).toEqual(['Cash', '—']);
    expect(screen.getByText('No research coverage: KXCPIYOY 0.2%')).toBeInTheDocument();
    expect(screen.queryByText(/Not audited/)).not.toBeInTheDocument();
  });

  test('an option is listed by name, not as its underlying', () => {
    const value = sheet();
    value.rows.push(row('QQQ', 'not-covered', { weightPct: 5.6, sizing: null, option: 'Long puts' }));
    render(<AnalystPortfolioAudit sheet={value} messageId="m1" />);
    expect(screen.getByText('No research coverage: KXCPIYOY 0.2%, QQQ long puts 5.6%')).toBeInTheDocument();
  });

  test('shows gross, long, short and net against the previous close', () => {
    const exposure = { comparison: { status: 'available', baselineSessionDate: '2026-11-25' }, rows: [
      { key: 'grossExposure', label: 'Gross', value: 316000, pct: 165.2, previousPct: 160.1 },
      { key: 'shortMarketValue', label: 'Short', value: -210000, pct: -109.4, previousPct: -105.2 },
      { key: 'netExposure', label: 'Net', value: -104000, pct: -53.6, previousPct: null }] };
    render(<AnalystPortfolioAudit sheet={sheet({ exposure, weightsAtClose: '2026-11-27' })} messageId="m1" />);
    const table = screen.getByRole('table', { name: 'Portfolio exposure' });
    expect([...table.tBodies[0].rows].map(line => [...line.cells].map(cell => cell.textContent))).toEqual(
      [['Gross', '160%', '+510 bp', '165%'], ['Short', '105%', '+420 bp', '109%'], ['Net', '—', '—', '54%']]);
    expect(within(table).getByText('109%')).toHaveClass('is-negative');
    // Each side is headed by its date; no note, and no count beside the two position cards.
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Exposure', '11/25', 'Δ', '11/27']);
    expect(screen.queryByText(/Previous/)).not.toBeInTheDocument();
    expect(screen.queryByText(/of gross exposure/)).not.toBeInTheDocument();
  });

  test('shows the Roth against the list it follows', () => {
    render(<AnalystPortfolioAudit sheet={sheet()} messageId="m1" />);
    const table = screen.getByRole('table', { name: 'Roth IRA holdings' });
    expect(within(within(table).getByText('GII').closest('tr')).getByText('Not on the list')).toHaveClass('is-negative');
    expect(within(table).getByText('Listed since Oct 2')).toBeInTheDocument();
    expect(screen.getByText('On the list, not held: UUP')).toBeInTheDocument();
    expect(screen.getByText('Statement of Nov 26')).toHaveClass('analyst-audit__below');
    expect(screen.queryByText(/Go-Anywhere Portfolio of/)).not.toBeInTheDocument();
  });

  test('a clean book and missing inputs read plainly', () => {
    render(<AnalystPortfolioAudit messageId="m1" sheet={sheet({ rows: [], roth: null, rollup: [], notes: ['The Roth IRA statement was unavailable.'],
      headline: { ...sheet().headline, none: { count: 0, pct: 0 }, backed: { count: 0, pct: 0 } } })} />);
    expect(screen.getByText('Every position is supported by a product.')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Data gaps')).getByText('The Roth IRA statement was unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Roth IRA holdings' })).not.toBeInTheDocument();
  });
});
