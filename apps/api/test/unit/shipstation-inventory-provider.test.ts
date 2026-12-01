import { describe, it, expect, vi } from 'vitest';
import {
  ShipStationInventoryClient,
  InventoryProviderError,
} from '../../src/services/inventory/provider.ts';
const page = (
  key: string,
  rows: unknown[],
  n = 1,
  pages = 1,
  total = rows.length,
) =>
  new Response(JSON.stringify({ [key]: rows, page: n, pages, total }), {
    status: 200,
  });
const product = {
  product_id: 12,
  sku: 'Kit-A',
  name: 'Kit A',
  active: true,
  is_bundle: false,
  internal_notes: 'private',
  price: 99,
};
const row = {
  sku: 'Kit-A',
  on_hand: 500,
  available: 450,
  inventory_location_id: 'se-1',
};
const client = (fetcher: typeof fetch) =>
  new ShipStationInventoryClient('secret', fetcher, async () => {});
describe('ShipStation inventory read boundary', () => {
  it('returns only whitelisted catalog fields and preserves exact SKU', async () => {
    const c = client(
      vi.fn(async () => page('products', [product])) as typeof fetch,
    );
    expect((await c.products({})).products[0]).toEqual({
      id: '12',
      sku: 'Kit-A',
      name: 'Kit A',
      active: true,
      bundle: false,
    });
  });
  it('reads all inventory pages scoped to warehouse and does not fabricate allocated', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(page('inventory', [row], 1, 2, 2))
      .mockResolvedValueOnce(
        page(
          'inventory',
          [{ ...row, inventory_location_id: 'se-2', on_hand: 5, available: 3 }],
          2,
          2,
          2,
        ),
      );
    const result = await client(f as typeof fetch).inventory('se-249391');
    expect(result).toHaveLength(2);
    expect(String(f.mock.calls[1]![0])).toContain('page=2');
    expect(String(f.mock.calls[0]![0])).toContain(
      'inventory_warehouse_id=se-249391',
    );
    expect(result[0]).not.toHaveProperty('allocated');
  });
  it('rejects duplicate location rows rather than double counts', async () => {
    await expect(
      client(
        vi.fn(async () => page('inventory', [row, row])) as typeof fetch,
      ).inventory('se-1'),
    ).rejects.toThrow();
  });
  it.each([
    { ...row, available: -1 },
    { ...row, on_hand: 1.5 },
    { ...row, available: 501 },
    { ...row, sku: ' Kit-A' },
  ])('rejects malformed balances %j', async (r) => {
    await expect(
      client(
        vi.fn(async () => page('inventory', [r])) as typeof fetch,
      ).inventory('se-1'),
    ).rejects.toThrow();
  });
  it('does not convert provider errors into zero', async () => {
    await expect(
      client(
        vi.fn(
          async () => new Response('private-provider-error', { status: 403 }),
        ) as typeof fetch,
      ).inventory('se-1'),
    ).rejects.toMatchObject({
      code: 'provider_auth',
      message: 'ShipStation denied inventory access',
    });
  });
  it('retains retry timing without leaking provider response', async () => {
    await expect(
      client(
        vi.fn(
          async () =>
            new Response('secret', {
              status: 429,
              headers: { 'Retry-After': '45' },
            }),
        ) as typeof fetch,
      ).inventory('se-1'),
    ).rejects.toMatchObject({
      code: 'provider_rate_limit',
      retryAfterSeconds: 45,
    });
  });
  it('rejects truncated pagination', async () => {
    await expect(
      client(
        vi.fn(async () => page('inventory', [row], 1, 1, 2)) as typeof fetch,
      ).inventory('se-1'),
    ).rejects.toThrow();
  });
  it('rejects foreign pagination destinations', async () => {
    const f = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            inventory: [row],
            page: 1,
            pages: 2,
            total: 2,
            links: { next: { href: 'https://evil.test/steal' } },
          }),
        ),
    );
    await expect(client(f as typeof fetch).inventory('se-1')).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('limits body reads even without content length', async () => {
    await expect(
      client(
        vi.fn(
          async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
        ) as typeof fetch,
      ).inventory('se-1'),
    ).rejects.toThrow();
  });
  it('rejects invalid warehouse identifiers without network access', async () => {
    const f = vi.fn();
    await expect(
      client(f as typeof fetch).inventory('../bad'),
    ).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });
  it('keeps absent inventory empty rather than assuming tracked zero', async () => {
    expect(
      await client(
        vi.fn(async () => page('inventory', [])) as typeof fetch,
      ).inventory('se-1'),
    ).toEqual([]);
  });
  it.each([null, undefined])(
    'accepts the provider terminal next link %s',
    async (href) => {
      const c = client(
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                inventory_warehouses: [
                  {
                    inventory_warehouse_id: 'se-249391',
                    name: 'Fulfillment Center',
                  },
                ],
                page: 1,
                pages: 1,
                total: 1,
                links: { next: { href } },
              }),
            ),
        ) as typeof fetch,
      );
      expect(await c.warehouses()).toHaveLength(1);
    },
  );

  it('accepts legacy null bundle flags but detects component bundles', async () => {
    const c = client(
      vi.fn(async () =>
        page('products', [
          { ...product, is_bundle: null, bundle_components: [] },
          {
            ...product,
            product_id: 13,
            is_bundle: null,
            bundle_components: [{ sku: 'component' }],
          },
        ]),
      ) as typeof fetch,
    );
    expect((await c.products({})).products.map((p) => p.bundle)).toEqual([
      false,
      true,
    ]);
  });

  it('lists missing-SKU products as needing review without hiding valid products', async () => {
    const c = client(
      vi.fn(async () =>
        page('products', [product, { ...product, product_id: 13, sku: null }]),
      ) as typeof fetch,
    );
    const rows = (await c.products({})).products;
    expect(rows).toHaveLength(2);
    expect(rows[1]?.issue).toBe('invalid_catalog_fields');
  });

  it('rejects mixed aggregate and location balances for one SKU', async () => {
    const c = client(
      vi.fn(async () =>
        page('inventory', [row, { ...row, inventory_location_id: null }]),
      ) as typeof fetch,
    );
    await expect(c.inventory('se-1')).rejects.toThrow();
  });
  it('rejects balances explicitly returned from a different warehouse', async () => {
    const c = client(
      vi.fn(async () =>
        page('inventory', [{ ...row, inventory_warehouse_id: 'se-other' }]),
      ) as typeof fetch,
    );
    await expect(c.inventory('se-1')).rejects.toThrow();
  });
  it('rejects duplicate shipment identities as ambiguous evidence', async () => {
    const shipment = {
      shipment_id: 'se-1',
      shipment_number: '00000000-0000-4000-8000-000000000001',
      store_id: 'se-2',
      shipment_status: 'label_purchased',
      modified_at: new Date().toISOString(),
      items: [{ sku: 'Kit-A', quantity: 1 }],
    };
    const c = client(
      vi.fn(async () =>
        page('shipments', [shipment, shipment]),
      ) as typeof fetch,
    );
    await expect(c.shipments(shipment.shipment_number)).rejects.toThrow();
  });
});
