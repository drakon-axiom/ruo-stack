import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, it, expect } from 'vitest';
import { InventoryLabel } from '../src/screens/inventory/InventoryLabel.js';
afterEach(cleanup);
it('shows orderable stock in the product selling unit', () => {
  render(
    <InventoryLabel
      unit="kit"
      inventory={{ availableToOrder: 12, state: 'current', observedAt: null }}
    />,
  );
  expect(screen.getByText(/Available to order: 12 kit/)).toBeTruthy();
});
it('does not call unknown inventory zero', () => {
  render(
    <InventoryLabel
      unit="bottle"
      inventory={{ availableToOrder: null, state: 'stale', observedAt: null }}
    />,
  );
  expect(screen.getByText('Inventory temporarily unavailable')).toBeTruthy();
  expect(screen.queryByText(/Available to order: 0/)).toBeNull();
});
