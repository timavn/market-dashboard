import { rangeWidthRun, rangeWidthSentence } from './rangeWidthRun';

const bp = (value) => `${value} bp`;

test('a run counts same-direction sessions ending today and measures the change from where it began', () => {
  const widths = [23, 28, 24, 22, 19, 18, 19, 21, 20, 24];
  const reading = rangeWidthRun(widths);
  expect(reading).toMatchObject({ steps: '+----++-+', direction: 1, run: 1 });
  expect(reading.changePct).toBeCloseTo(20);
  expect(rangeWidthSentence(reading, widths, bp)).toBe('Wider 1 session running, from 20 bp to 24 bp');
});

test('an unchanged session neither adds to nor ends a run', () => {
  const widths = [20, 16, 16, 18, 18, 21];
  const reading = rangeWidthRun(widths);
  expect(reading).toMatchObject({ steps: '-=+=+', direction: 1, run: 2 });
  expect(reading.changePct).toBeCloseTo(31.25);
  expect(rangeWidthSentence(reading, widths, bp)).toBe('Wider 2 sessions running, from 16 bp to 21 bp');
  expect(rangeWidthRun([10, 8, 6]).changePct).toBeCloseTo(-40);
});

test('no change at all, or a single session, is no run', () => {
  expect(rangeWidthRun([5, 5, 5])).toEqual({ steps: '==', direction: 0, run: 0, changePct: null });
  expect(rangeWidthRun([5])).toEqual({ steps: '', direction: 0, run: 0, changePct: null });
  expect(rangeWidthSentence(rangeWidthRun([5, 5]), [5, 5], bp)).toBe('Width unchanged');
});
