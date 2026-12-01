import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { lotFixture } from '../helpers/lot-fixture.ts';
import { applyOrderEdit } from '../../src/services/order-edit.ts';
import { remapStoreOrder } from '../../src/services/store-remap.ts';
import { appendEntry } from '../../src/services/wallet.ts';
const db = getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS !== '1')(
  'inventory order recovery',
  () => {
    afterAll(() => db.$disconnect());
    async function fixture() {
      const f = await lotFixture();
      await db.catalogProduct.update({
        where: { id: f.p.id },
        data: { lotTracking: false },
      });
      await db.inventoryConnection.upsert({
        where: { id: 'shipstation' },
        create: { enabled: true },
        update: { enabled: true },
      });
      await db.inventoryMapping.create({
        data: {
          productId: f.p.id,
          externalProductId: randomUUID(),
          externalSku: 'EXTERNAL-' + randomUUID(),
          enabled: true,
          unitConfirmed: true,
          onHand: 10,
          available: 10,
          observedAt: new Date(),
        },
      });
      await appendEntry(db, {
        brandId: f.b.id,
        type: 'deposit',
        amount: 100000,
        externalId: randomUUID(),
      });
      return f;
    }
    it('rejects exported quantity changes even when edited into a blocker', async () => {
      const f = await fixture();
      const o = await f.order(1);
      await db.order.update({
        where: { id: o.id },
        data: {
          exportedAt: new Date(),
          unmatchedSkus: ['missing'],
          blocker: 'needs_mapping',
        },
      });
      const order = await db.order.findUniqueOrThrow({
        where: { id: o.id },
        include: { items: true },
      });
      await expect(
        applyOrderEdit(
          db,
          order,
          { items: [{ product_id: f.p.id, qty: 2 }] },
          { type: 'admin', id: randomUUID() },
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(
        (await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } })).qty,
      ).toBe(1);
    });
    it('clears resolved mapping blockers before reserving managed stock', async () => {
      const f = await fixture();
      const o = await f.order(1);
      await db.order.update({
        where: { id: o.id },
        data: {
          source: 'woocommerce',
          blocker: 'needs_mapping',
          unmatchedSkus: [f.p.canonicalSku],
          sourceItems: [{ sku: f.p.canonicalSku, qty: 1 }],
        },
      });
      await remapStoreOrder(db, o.id, randomUUID());
      expect(
        await db.order.findUniqueOrThrow({ where: { id: o.id } }),
      ).toMatchObject({
        blocker: 'none',
        inventoryState: 'ready',
        unmatchedSkus: [],
      });
    });
  },
);
