import { act, renderHook } from '@testing-library/react';
import { useExpiryRepaint } from './useExpiryRepaint';

const NOW = Date.parse('2026-12-15T17:00:00.000Z');
const observed = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); });
afterEach(() => jest.useRealTimers());

const start = (evidence, options) => {
  let renders = 0;
  const view = renderHook(({ active }) => { renders += 1; useExpiryRepaint(evidence, { active }); },
    { initialProps: { active: true, ...options } });
  return { ...view, renders: () => renders };
};
const advance = (ms) => act(() => { jest.advanceTimersByTime(ms); });

test('repaints again for each mark that expires later, not only the first', () => {
  const view = start([[observed(50), 60_000], [observed(30), 60_000], [observed(10), 60_000]]);
  expect(view.renders()).toBe(1);
  advance(10_100);
  expect(view.renders()).toBe(2);
  advance(20_000);
  expect(view.renders()).toBe(3);
  advance(20_000);
  expect(view.renders()).toBe(4);
  advance(600_000);
  expect(view.renders()).toBe(4);
});

test('an already expired or missing time never blocks the ones still to come', () => {
  const view = start([[observed(500), 60_000], [null, 60_000], ['bad', 60_000], [observed(50), 60_000]]);
  advance(10_100);
  expect(view.renders()).toBe(2);
});

test('marks expiring together repaint at most every five seconds', () => {
  const view = start(Array.from({ length: 40 }, (_, index) => [observed(50 - index * 0.25), 60_000]));
  advance(25_000);
  expect(view.renders()).toBeLessThanOrEqual(4);
});

test('a hidden table sets no timer', () => {
  start([[observed(50), 60_000]], { active: false });
  expect(jest.getTimerCount()).toBe(0);
});
