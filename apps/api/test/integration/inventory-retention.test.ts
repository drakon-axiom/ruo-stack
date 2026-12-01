import { randomUUID } from 'node:crypto';
import { it, expect, afterAll, describe } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { cleanupInventoryHistory } from '../../src/services/inventory/retention.ts';
const db = getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS !== '1')('inventory retention', () => {
  afterAll(() => db.$disconnect());
  it('removes aged unreferenced snapshots but preserves mapping evidence', async () => {
    const old = new Date(Date.now() - 100 * 86400000);
    const data = {
      trigger: 'test',
      configVersion: 0,
      status: 'complete',
      createdAt: old,
      completedAt: old,
    };
    const obsolete = await db.inventorySyncRun.create({ data });
    const kept = await db.inventorySyncRun.create({ data });
    const p = await db.catalogProduct.create({
      data: {
        canonicalSku: randomUUID(),
        compound: 'x',
        name: 'Retention',
        wholesaleStarter: 1,
        wholesalePro: 1,
        wholesaleVolume: 1,
        suggestedRetail: 1,
      },
    });
    await db.inventoryMapping.create({
      data: {
        productId: p.id,
        externalProductId: randomUUID(),
        externalSku: p.canonicalSku,
        snapshotId: kept.id,
      },
    });
    await db.inventoryBalance.createMany({
      data: [obsolete, kept].map((r) => ({
        runId: r.id,
        productId: p.id,
        warehouseId: 'se-1',
        locationId: 'se-1',
        onHand: 1,
        available: 1,
      })),
    });
    await cleanupInventoryHistory(db);
    expect(
      await db.inventorySyncRun.findUnique({ where: { id: obsolete.id } }),
    ).toBeNull();
    expect(await db.inventoryBalance.count({ where: { runId: kept.id } })).toBe(
      1,
    );
  });
});
