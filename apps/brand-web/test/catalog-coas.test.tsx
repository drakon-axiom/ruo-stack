import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Catalog } from '../src/screens/Catalog.js';
const f = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../src/lib/api.js', () => ({ api: f.api }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});
const product = {
  id: 'p',
  name: 'Peptide X',
  status: 'in_stock',
  wholesale_cents: 100,
  suggested_retail_cents: 200,
  retail_cents: 200,
  retail_is_custom: false,
};
it('shows both available reports with per-lot units and view/download links on the product row', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
  f.api.mockResolvedValue({
    plan: 'starter',
    products: [
      {
        ...product,
        lotCoas: [
          {
            publicId: 'a',
            reportNumber: 'Report A',
            lab: 'Lab A',
            testDate: '2026-11-20',
            availableUnits: 200,
            lots: [{ lotCode: 'Lot A', availableUnits: 200 }],
          },
          {
            publicId: 'b',
            reportNumber: 'Report B',
            lab: 'Lab B',
            testDate: '2026-11-21',
            availableUnits: 300,
            lots: [
              { lotCode: 'Lot B', availableUnits: 100 },
              { lotCode: 'Lot C', availableUnits: 200 },
            ],
          },
        ],
      },
    ],
  });
  render(<Catalog />);
  const details = (await screen.findAllByText('COAs (2)'))[0]!.closest(
    'details',
  )!;
  expect(details).toBeTruthy();
  details.open = true;
  const row = within(details);
  expect(row.getByText('Report A')).toBeTruthy();
  expect(row.getByText('Report B')).toBeTruthy();
  expect(row.getByText('200 units available')).toBeTruthy();
  expect(row.getByText('300 units available')).toBeTruthy();
  expect(row.getByText('Lot B: 100 units')).toBeTruthy();
  expect(
    row.getByRole('link', { name: 'View COA Report A' }).getAttribute('href'),
  ).toBe('https://api.example.test/coa/a/view');
  expect(
    row
      .getByRole('link', { name: 'Download PDF Report B' })
      .getAttribute('href'),
  ).toBe('https://api.example.test/coa/b/download');
});
it('makes missing inventory certificates explicit without inventing a legacy lot assignment', async () => {
  f.api.mockResolvedValue({
    plan: 'starter',
    products: [
      { ...product, coaId: 'https://legacy.example/report.pdf', lotCoas: [] },
    ],
  });
  render(<Catalog />);
  expect(
    (await screen.findAllByText('COA not yet available.')).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByRole('link', { name: /Download/ })).toBeNull();
});

it('shows coverage separately from available stock and keeps uncertain PDF links', async () => {
  f.api.mockResolvedValue({
    plan: 'starter',
    products: [
      {
        ...product,
        sellingUnit: 'kits',
        coverage: {
          state: 'reconciling',
          covered: null,
          uncovered: null,
          onHand: 450,
          reports: [
            {
              publicId: 'a',
              title: '<img onerror=alert(1)>.pdf',
              quantity: null,
              lab: null,
              testDate: null,
              lots: [],
            },
            {
              publicId: 'b',
              title: 'B.pdf',
              quantity: null,
              lab: null,
              testDate: null,
              lots: [],
            },
          ],
        },
      },
    ],
  });
  render(<Catalog />);
  const details = (await screen.findAllByText('COAs (2)'))[0]!.closest(
    'details',
  )!;
  details.open = true;
  const row = within(details);
  expect(row.getByText('COA quantities are being reconciled')).toBeTruthy();
  expect(row.getByText('<img onerror=alert(1)>.pdf')).toBeTruthy();
  expect(details.querySelector('img')).toBeNull();
  expect(row.getAllByRole('link')).toHaveLength(4);
  expect(row.queryByText(/Covers \d/)).toBeNull();
});
