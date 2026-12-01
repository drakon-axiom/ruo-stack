import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { Inventory } from '../src/screens/Inventory.js';
const f = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../src/lib/api.js', () => ({ api: f.api }));
vi.mock('../src/lib/auth.js', () => ({
  useAuth: () => ({ claims: { role: 'operations' } }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('shows scoped stock and queues manual sync without editing quantities', async () => {
  f.api.mockImplementation(async (path: string) =>
    path === '/api/admin/inventory'
      ? {
          configured: true,
          connection: {
            enabled: true,
            warehouseIds: ['se-249391'],
            pollSeconds: 900,
            staleSeconds: 2700,
            version: 1,
          },
          mappings: [
            {
              productId: 'p1',
              externalSku: 'KIT-1',
              enabled: true,
              unitConfirmed: true,
              version: 0,
              product: {
                name: 'Test kit',
                canonicalSku: 'KIT-1',
                sellingUnit: 'kit',
              },
              availability: {
                onHand: 500,
                providerAvailable: 450,
                pendingCommitments: 5,
                availableToOrder: 445,
                state: 'current',
              },
            },
          ],
          runs: [],
        }
      : path.includes('exceptions')
        ? { total: 0, rows: [] }
        : path.endsWith('/sync')
          ? { jobId: 'job1' }
          : {},
  );
  render(
    <MemoryRouter>
      <Inventory />
    </MemoryRouter>,
  );
  await screen.findByText(/KIT-1/);
  expect(screen.getByText('445')).toBeTruthy();
  expect(screen.queryByRole('spinbutton')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sync inventory' }));
  await waitFor(() =>
    expect(f.api).toHaveBeenCalledWith(
      '/api/admin/inventory/sync',
      expect.objectContaining({ method: 'POST', body: { productIds: [] } }),
    ),
  );
  expect(await screen.findByText(/Sync queued/)).toBeTruthy();
});
it('shows inventory load failure and permits retry', async () => {
  f.api.mockRejectedValue(Error('Offline'));
  render(
    <MemoryRouter>
      <Inventory />
    </MemoryRouter>,
  );
  expect((await screen.findByRole('alert')).textContent).toContain('Offline');
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  await waitFor(() => expect(f.api.mock.calls.length).toBeGreaterThan(2));
});
