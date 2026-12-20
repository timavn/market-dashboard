import React from 'react';
import { act, render } from '@testing-library/react';
import MarketDailyDetailModal, { getMarketDailyExpansionPosition } from './MarketDailyDetailModal';
import { buildMarketDailyDetail } from '../../utils/marketDailyNarrative';

jest.mock('../../utils/marketDailyNarrative', () => {
  const actual = jest.requireActual('../../utils/marketDailyNarrative');
  return { ...actual, buildMarketDailyDetail: jest.fn(actual.buildMarketDailyDetail) };
});
jest.mock('../../hooks/useMarketCardNote', () => ({ __esModule: true, default: () => ({ note: null, loading: false }) }));

const rectangle = (left, width, bottom = 120) => ({
  left, right: left + width, width, top: 40, bottom, height: bottom - 40,
});

afterEach(() => {
  document.body.replaceChildren();
  jest.restoreAllMocks();
});

test('includes the next card shared divider at the dashboard scale without moving the left edge', () => {
  const card = document.createElement('section');
  const next = document.createElement('section');
  next.className = 'market-daily-strip__panel';
  next.style.width = '300px';
  next.style.borderLeft = '1px solid black';
  document.body.append(card, next);
  jest.spyOn(card, 'getBoundingClientRect').mockReturnValue(rectangle(200, 225));
  jest.spyOn(next, 'getBoundingClientRect').mockReturnValue(rectangle(425, 225));

  expect(getMarketDailyExpansionPosition(card)).toMatchObject({
    left: 200, top: 120, width: 225.75,
  });
});

test('includes the enclosing right frame rule for the final ribbon card', () => {
  const frame = document.createElement('div');
  const card = document.createElement('section');
  frame.className = 'efr-topbar';
  frame.style.width = '1000px';
  frame.style.borderRight = '1px solid black';
  frame.append(card);
  document.body.append(frame);
  jest.spyOn(card, 'getBoundingClientRect').mockReturnValue(rectangle(625, 125));
  jest.spyOn(frame, 'getBoundingClientRect').mockReturnValue(rectangle(0, 750));

  expect(getMarketDailyExpansionPosition(card)).toMatchObject({
    left: 625, top: 120, width: 125.75,
  });
});

test('keeps a wide card expansion at its original left edge and width without centering or combined-view limits', () => {
  const card = document.createElement('section');
  document.body.append(card);
  jest.spyOn(card, 'getBoundingClientRect').mockReturnValue(rectangle(40, 900));

  expect(getMarketDailyExpansionPosition(card)).toMatchObject({
    left: 40, top: 120, width: 900,
  });
});

test('opens directly under the card header band, over the compact rows, and uses the height down to the dock', () => {
  const card = document.createElement('section');
  const heading = document.createElement('h2');
  heading.className = 'market-daily-strip__heading';
  card.append(heading);
  const dock = document.createElement('nav');
  dock.className = 'dashboard-bottom-navigation';
  document.body.append(card, dock);
  jest.spyOn(card, 'getBoundingClientRect').mockReturnValue(rectangle(40, 300, 120));
  jest.spyOn(heading, 'getBoundingClientRect').mockReturnValue({ left: 40, right: 340, width: 300, top: 40, bottom: 58, height: 18 });
  jest.spyOn(dock, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 1000, width: 1000, top: 700, bottom: 760, height: 60 });

  expect(getMarketDailyExpansionPosition(card)).toMatchObject({ left: 40, top: 58, width: 300, height: 640, maxHeight: 640 });
});

test('scrolling a list that does not hold the card, or one that moves nothing, rebuilds nothing', () => {
  const strip = document.createElement('div');
  const anchor = document.createElement('article');
  const list = document.createElement('div');
  strip.append(anchor);
  document.body.append(strip, list);
  let left = 20;
  anchor.getBoundingClientRect = () => rectangle(left, 200);
  render(<MarketDailyDetailModal id="detail" section="rates" snapshot={null} rotationSnapshot={null} macroSnapshot={null} anchor={anchor} />);
  const built = buildMarketDailyDetail.mock.calls.length;
  const dialog = document.getElementById('detail');
  // Another window's own list scrolls: this card cannot have moved.
  act(() => { list.dispatchEvent(new Event('scroll')); });
  // The page scrolls but the card is where it was.
  act(() => { document.dispatchEvent(new Event('scroll')); });
  expect(buildMarketDailyDetail).toHaveBeenCalledTimes(built);
  // A scroller that holds the card moves it, and the window follows without rebuilding its readings.
  left = 60;
  act(() => { strip.dispatchEvent(new Event('scroll')); });
  expect(dialog.style.left).toBe('60px');
  expect(buildMarketDailyDetail).toHaveBeenCalledTimes(built);
});
