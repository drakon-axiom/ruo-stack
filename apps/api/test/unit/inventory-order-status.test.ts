import { it, expect } from 'vitest';
import { fulfillmentState } from '@ruostack/shared';
it('shows a stock hold before export status but preserves terminal status', () => {
  expect(
    fulfillmentState({
      status: 'ready_for_fulfillment',
      blocker: 'none',
      exported_at: 'today',
      inventory_state: 'awaiting_stock',
    }),
  ).toBe('awaiting_stock');
  expect(
    fulfillmentState({
      status: 'shipped',
      blocker: 'none',
      inventory_state: 'settlement_pending',
    }),
  ).toBe('shipped');
});
