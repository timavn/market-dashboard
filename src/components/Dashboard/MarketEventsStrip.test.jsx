import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useMarketEvents } from '../../hooks/useMarketEvents';
import MarketEventsQuickReference, { stripEvents } from './MarketEventsQuickReference';

jest.mock('../../services/api/marketEventsService', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../hooks/useMarketEvents', () => ({
  ...jest.requireActual('../../hooks/useMarketEvents'),
  useMarketEvents: jest.fn(),
}));

const NOW = new Date('2026-08-10T16:00:00.000Z');
const now = () => NOW;
const event = (id, name, startAt, overrides = {}) => ({
  id, name, category: 'inflation', country: 'United States', countryCode: 'US', currency: 'USD', startAt,
  importance: 3, forecast: '2.8%', previous: '2.7%', actual: null, unit: null, source: 'Forex Factory',
  sourceUrl: 'https://www.forexfactory.com/calendar/rss', lastUpdatedAt: '2026-08-10T15:30:00.000Z',
  provider: 'Forex Factory', verification: 'provider-export', ...overrides,
});
const resource = (events, overrides = {}) => ({
  data: {
    status: 'verified', provider: 'Forex Factory', providerMode: 'weekly-export', timezone: 'America/New_York',
    coverage: { from: '2026-08-09', to: '2026-08-15' }, fetchedAt: NOW.toISOString(),
    sourceUpdatedAt: '2026-08-10T15:30:00.000Z', sourceUrl: 'https://www.forexfactory.com/calendar/rss',
    code: null, reason: null, events,
  },
  availability: 'live', initialLoading: false, refreshing: false, error: null, refresh: jest.fn(), ...overrides,
});
const week = [
  event('ff-000000000000000000000001', 'CPI y/y', '2026-08-10T12:30:00.000Z'),
  event('ff-000000000000000000000002', 'Fed Chair speaks', '2026-08-10T15:30:00.000Z'),
  event('ff-000000000000000000000003', 'Retail Sales', '2026-08-11T12:30:00.000Z'),
  event('ff-000000000000000000000004', 'PPI m/m', '2026-08-12T12:30:00.000Z'),
  event('ff-000000000000000000000005', 'Jobless Claims', '2026-08-13T12:30:00.000Z'),
  event('ff-000000000000000000000006', 'Consumer Sentiment', '2026-08-14T14:00:00.000Z'),
];

beforeEach(() => { useMarketEvents.mockReset(); localStorage.clear(); });

test('lists the next four events, dropping releases more than an hour old', () => {
  expect(stripEvents(week, NOW.getTime(), '2026-08-10').map(row => row.name))
    .toEqual(['Fed Chair speaks', 'Retail Sales', 'PPI m/m', 'Jobless Claims']);
});

test('draws a strip card: four rows, today without a weekday, later days with one', () => {
  useMarketEvents.mockReturnValue(resource(week));
  render(<MarketEventsQuickReference strip now={now} />);
  const card = screen.getByRole('region', { name: 'Market events' });
  expect(card).toHaveClass('market-daily-strip__panel');
  const rows = within(within(card).getByRole('table', { name: 'Upcoming market events' })).getAllByRole('row');
  expect(rows.map(row => row.textContent)).toEqual([
    '08:30USFed Chair speaks', 'Tue 05:30USRetail Sales', 'Wed 05:30USPPI m/m', 'Thu 05:30USJobless Claims',
  ]);
});

test('the heading opens the full week below the card', () => {
  useMarketEvents.mockReturnValue(resource(week));
  render(<MarketEventsQuickReference strip now={now} />);
  const trigger = screen.getByRole('button', { name: 'Market Events' });
  expect(trigger).toHaveClass('market-daily-strip__expand');
  expect(trigger).not.toHaveClass('dashboard-top-navigation__item');
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Market Events' });
  expect(dialog).toHaveTextContent('Consumer Sentiment');
  expect(dialog.style.top).not.toBe('');
  expect(dialog.style.bottom).toBe('');
});

test('keeps four rows and says so when the calendar is unavailable', () => {
  useMarketEvents.mockReturnValue(resource([], { data: null, availability: 'unavailable', error: new Error('down') }));
  render(<MarketEventsQuickReference strip now={now} />);
  const rows = within(screen.getByRole('table', { name: 'Upcoming market events' })).getAllByRole('row');
  expect(rows).toHaveLength(4);
  expect(rows[0]).toHaveTextContent('Unavailable');
});
