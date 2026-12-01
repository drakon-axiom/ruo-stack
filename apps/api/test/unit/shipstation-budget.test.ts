import { it, expect, vi } from 'vitest';
import { providerPace } from '../../src/services/shipstation-budget.ts';
it('spaces concurrent inventory and rate requests using one budget', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01'));
  let completed = 0;
  const a = providerPace().then(() => completed++),
    b = providerPace().then(() => completed++);
  await vi.advanceTimersByTimeAsync(0);
  expect(completed).toBe(1);
  await vi.advanceTimersByTimeAsync(1000);
  await Promise.all([a, b]);
  expect(completed).toBe(2);
  vi.useRealTimers();
});
