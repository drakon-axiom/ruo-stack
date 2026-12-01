import { randomUUID } from 'node:crypto';
import { it, expect, describe, afterAll } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { lotFixture } from '../helpers/lot-fixture.ts';
import { reviewShipmentNotification } from '../../src/services/inventory/shipment-review.ts';
const db = getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS !== '1')(
  'managed shipment confirmation',
  () => {
    afterAll(() => db.$disconnect());
    it('retains a partial shipment for review before whole-order effects', async () => {
      const f = await lotFixture();
      await db.catalogProduct.update({
        where: { id: f.p.id },
        data: { lotTracking: false },
      });
      const o = await f.order(2);
      await db.inventoryConnection.upsert({
        where: { id: 'shipstation' },
        create: { enabled: true, remoteStoreId: 'se-store' },
        update: { enabled: true, remoteStoreId: 'se-store' },
      });
      await db.inventoryMapping.create({
        data: {
          productId: f.p.id,
          externalProductId: randomUUID(),
          externalSku: f.p.canonicalSku,
          enabled: true,
          unitConfirmed: true,
          onHand: 10,
          available: 10,
          observedAt: new Date(),
        },
      });
      const shipment = {
        id: 'se-1',
        externalId: null,
        number: o.id,
        storeId: 'se-store',
        status: 'label_purchased',
        modifiedAt: new Date().toISOString(),
        items: [{ sku: f.p.canonicalSku, quantity: 1, allocationStatus: null }],
      };
      expect(
        await reviewShipmentNotification(db, o.id, {
          shipments: async () => [shipment],
        }),
      ).toBe(false);
      expect(
        await db.order.findUniqueOrThrow({ where: { id: o.id } }),
      ).toMatchObject({
        status: 'ready_for_fulfillment',
        inventoryState: 'shipment_review',
      });
      expect(
        await db.inventoryReservation.findFirst({ where: { orderId: o.id } }),
      ).toMatchObject({ qty: 2, state: 'settlement_pending' });
      expect(
        await reviewShipmentNotification(db, o.id, {
          shipments: async () => [
            { ...shipment, items: [{ ...shipment.items[0]!, quantity: 2 }] },
          ],
        }),
      ).toBe(true);
      expect(
        await db.inventoryException.count({
          where: { key: 'shipment-review:' + o.id, status: 'open' },
        }),
      ).toBe(0);
    });
  },
);
