import React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import SecurityRangeMeter from './SecurityRangeMeter';

const range = { low: 35.12, high: 46.65, source: 'ETF Pro', asOf: '2026-11-08', cadence: 'weekly' };
const meter = () => screen.getByRole('img');

test('shows % of range and names a weekly edition', () => {
  render(<SecurityRangeMeter range={{ ...range, price: 41.97 }} />);
  expect(meter()).toHaveTextContent('59%');
  expect(meter()).toHaveAttribute('title', 'Price 41.97 · Risk Range 35.12–46.65 · 59% of range · ETF Pro Nov 8, weekly');
});

test.each([[36, 'is-bottom'], [44, 'is-top']])('price %s reads %s', (price, tone) => {
  render(<SecurityRangeMeter range={{ ...range, price }} />);
  expect(meter()).toHaveClass(tone);
});

test('outside the range it names the broken end', () => {
  render(<SecurityRangeMeter range={{ ...range, price: 33 }} />);
  expect(meter()).toHaveClass('is-below');
  expect(meter()).toHaveTextContent('▾ 35.12');
});

test('a compact meter names the side it left, in the caller’s number format', () => {
  render(<SecurityRangeMeter compact format={(value) => value.toFixed(3)} range={{ low: 1.07, high: 1.088, price: 1.0679 }} />);
  expect(meter()).toHaveTextContent('Below');
  expect(meter()).toHaveAttribute('title', 'Price 1.068 · Risk Range 1.070–1.088 · below the low');
});

test('no price, no meter', () => {
  const { container } = render(<SecurityRangeMeter range={{ ...range, price: null }} />);
  expect(container).toBeEmptyDOMElement();
});
