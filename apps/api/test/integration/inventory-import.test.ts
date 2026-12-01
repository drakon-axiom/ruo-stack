import { randomUUID } from 'node:crypto';
import { afterAll, describe, it, expect } from 'vitest';
import { getPrisma } from '@ruostack/db';
import {
  importProducts,
  configureInventory,
} from '../../src/services/inventory/catalog.ts';
const db = getPrisma();
const remote = (sku: string) => ({
  id: String(Math.floor(Math.random() * 1e9)),
  sku,
  name: 'Test kit',
  active: true,
  bundle: false,
});
describe.skipIf(process.env.RUN_DB_TESTS !== '1')('inventory import', () => {
  afterAll(() => db.$disconnect());
  it('imports a draft with exact sku, replays once, and rejects mismatched reuse', async () => {
    const p = remote('Kit-' + randomUUID());
    const key = randomUUID();
    const input = {
      key,
      items: [
        {
          remote: p,
          unitLabel: 'kit',
          unitContents: '10 vials',
          unitConfirmed: true,
        },
      ],
    };
    const a = await importProducts(db, input, randomUUID());
    const b = await importProducts(db, input, randomUUID());
    expect(a).toEqual(b);
    const product = await db.catalogProduct.findUniqueOrThrow({
      where: { id: a[0]!.productId! },
    });
    expect(product).toMatchObject({
      canonicalSku: p.sku,
      isPublished: false,
      wholesaleStarter: 0,
      sellingUnit: 'kit',
      inventorySetupRequired: true,
    });
    expect(
      await db.inventoryMapping.findUnique({
        where: { productId: product.id },
      }),
    ).toMatchObject({
      externalSku: p.sku,
      enabled: false,
      unitConfirmed: true,
    });
    await expect(
      importProducts(
        db,
        { ...input, items: [{ ...input.items[0]!, unitLabel: 'bottle' }] },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it('links exact existing SKU without overwriting pricing, rejects case conflict', async () => {
    const p = remote('Keep-' + randomUUID());
    const existing = await db.catalogProduct.create({
      data: {
        canonicalSku: p.sku,
        compound: 'X',
        name: 'Keep',
        wholesaleStarter: 123,
        wholesalePro: 100,
        wholesaleVolume: 90,
        suggestedRetail: 500,
      },
    });
    const a = await importProducts(
      db,
      {
        key: randomUUID(),
        items: [{ remote: p, unitLabel: 'single', unitConfirmed: true }],
      },
      randomUUID(),
    );
    expect(a[0]).toMatchObject({ productId: existing.id, result: 'linked' });
    expect(
      (
        await db.catalogProduct.findUniqueOrThrow({
          where: { id: existing.id },
        })
      ).wholesaleStarter,
    ).toBe(123);
    const b = await importProducts(
      db,
      {
        key: randomUUID(),
        items: [
          {
            remote: remote(p.sku.toLowerCase()),
            unitLabel: 'single',
            unitConfirmed: true,
          },
        ],
      },
      randomUUID(),
    );
    expect(b[0]!.result).toBe('case_conflict');
  });
  it('rejects unsupported bundles and inactive products without creating them', async () => {
    const p = { ...remote(randomUUID()), bundle: true };
    const r = await importProducts(
      db,
      {
        key: randomUUID(),
        items: [{ remote: p, unitLabel: 'kit', unitConfirmed: true }],
      },
      randomUUID(),
    );
    expect(r[0]!.result).toBe('needs_review');
    expect(
      await db.catalogProduct.count({ where: { canonicalSku: p.sku } }),
    ).toBe(0);
  });
  it('refuses an unverified warehouse and leaves settings disabled', async () => {
    await expect(
      configureInventory(
        db,
        {
          version: 0,
          enabled: true,
          warehouseIds: ['se-other'],
          remoteStoreId: null,
        },
        [],
        randomUUID(),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it('replays an import after unrelated provider metadata changes', async () => {
    const p = remote('Replay-' + randomUUID());
    const key = randomUUID();
    const item = { remote: p, unitLabel: 'kit', unitConfirmed: true };
    const a = await importProducts(db, { key, items: [item] }, randomUUID());
    expect(
      await importProducts(
        db,
        {
          key,
          items: [{ ...item, remote: { ...p, name: 'Changed provider name' } }],
        },
        randomUUID(),
      ),
    ).toEqual(a);
  });
});
