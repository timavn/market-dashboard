import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AnalystMarketBrief from './AnalystMarketBrief';
import { analystWorkspaceApi as api } from '../../services/analyst/analystClient';

jest.mock('../../services/analyst/analystClient', () => ({ analystWorkspaceApi: { request: jest.fn(() => new Promise(() => {})) } }));
jest.mock('./ExposureTree', () => ({ __esModule: true, default: ({ summary }) => <div data-testid="tree">{summary ? 'strip' : 'whole tree'}</div> }));

test('the Tree closes the Brief: the strip at first, the whole tree on request', () => {
  render(<AnalystMarketBrief onBack={() => {}} portfolioData={{ holdings: [] }} />);
  expect(api.request).toHaveBeenCalled();
  const regions = screen.getAllByRole('region').map(node => node.getAttribute('aria-label'));
  expect(regions.at(-1)).toBe('Tree');
  const tree = within(screen.getByRole('region', { name: 'Tree' }));
  expect(tree.getByTestId('tree')).toHaveTextContent('strip');
  fireEvent.click(tree.getByRole('button', { name: 'Show tree' }));
  expect(tree.getByTestId('tree')).toHaveTextContent('whole tree');
  expect(tree.getByRole('button', { name: 'Hide tree' })).toHaveAttribute('aria-expanded', 'true');
  expect(within(screen.getByRole('navigation', { name: 'Contents' })).getByRole('button', { name: /^Tree/ })).toBeInTheDocument();
});

test('without a book there is no Tree section', () => {
  render(<AnalystMarketBrief onBack={() => {}} />);
  expect(screen.queryByRole('region', { name: 'Tree' })).not.toBeInTheDocument();
});
