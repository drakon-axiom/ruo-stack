import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll, vi } from 'vitest';
import { getPrisma } from '@ruostack/db';
import {
  importProducts,
  configureInventory,
} from '../../src/services/inventory/catalog.ts';
import {
  enqueueInventorySync,
  performInventorySync,
} from '../../src/services/inventory/sync.ts';
const db = getPrisma();
async function fixture() {
  const c = await db.inventoryConnection.upsert({
    where: { id: 'shipstation' },
    create: {},
    update: {},
  });
  await configureInventory(
    db,
    {
      version: c.version,
      enabled: true,
      warehouseIds: ['se-249391'],
      remoteStoreId: 'se-1',
    },
    [{ id: 'se-249391', name: 'Fulfillment Center' }],
    randomUUID(),
  );
  const p = {
    id: String(Math.floor(Math.random() * 1e9)),
    sku: randomUUID(),
    name: 'Sync',
    active: true,
    bundle: false,
  };
  const r = await importProducts(
    db,
    {
      key: randomUUID(),
      items: [{ remote: p, unitLabel: 'kit', unitConfirmed: true }],
    },
    randomUUID(),
  );
  const productId = r[0]!.productId!;
  const provider = {
    inventory: vi.fn(async () => [
      { sku: p.sku, onHand: 500, available: 450, locationId: 'se-1' },
    ]),
    product: vi.fn(async () => p),
  };
  return { productId, p, provider };
}
describe.skipIf(process.env.RUN_DB_TESTS !== '1')('inventory snapshots', () => {
  afterAll(() => db.$disconnect());
  it('promotes a complete snapshot without changing catalog stock or lot balances', async () => {
    const f = await fixture();
    const job = await enqueueInventorySync(db, 'manual', [f.productId]);
    await performInventorySync(db, job.id, f.provider);
    expect(
      await db.inventoryMapping.findUnique({
        where: { productId: f.productId },
      }),
    ).toMatchObject({
      onHand: 500,
      available: 450,
      enabled: false,
      issue: null,
    });
    expect(
      (
        await db.catalogProduct.findUniqueOrThrow({
          where: { id: f.productId },
        })
      ).status,
    ).toBe('soon');
    expect(await db.inventoryBalance.count({ where: { runId: job.id } })).toBe(
      1,
    );
  });
  it('preserves last good numbers when provider fails', async () => {
    const f = await fixture();
    await performInventorySync(
      db,
      (await enqueueInventorySync(db, 'manual', [f.productId])).id,
      f.provider,
    );
    const failing = {
      ...f.provider,
      inventory: vi.fn(async () => {
        throw Error('network secret');
      }),
    };
    await performInventorySync(
      db,
      (await enqueueInventorySync(db, 'manual', [f.productId])).id,
      failing,
    );
    expect(
      await db.inventoryMapping.findUnique({
        where: { productId: f.productId },
      }),
    ).toMatchObject({ onHand: 500, available: 450 });
  });
  it('does not turn a missing SKU into zero', async () => {
    const f = await fixture();
    const job = await enqueueInventorySync(db, 'manual', [f.productId]);
    await performInventorySync(db, job.id, {
      ...f.provider,
      inventory: vi.fn(async () => []),
    });
    expect(
      await db.inventoryMapping.findUnique({
        where: { productId: f.productId },
      }),
    ).toMatchObject({ available: null, issue: 'inventory_unknown' });
  });
  it('rejects results when mapping changes during fetch', async () => {
    const f = await fixture();
    f.provider.inventory = vi.fn(async () => {
      await db.inventoryMapping.update({
        where: { productId: f.productId },
        data: { version: { increment: 1 } },
      });
      return [
        { sku: f.p.sku, onHand: 500, available: 450, locationId: 'se-1' },
      ];
    });
    await performInventorySync(
      db,
      (await enqueueInventorySync(db, 'manual', [f.productId])).id,
      f.provider,
    );
    expect(
      (
        await db.inventoryMapping.findUniqueOrThrow({
          where: { productId: f.productId },
        })
      ).available,
    ).toBeNull();
  });
});
