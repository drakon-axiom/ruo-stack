import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { lotFixture } from '../helpers/lot-fixture.ts';
import {
  syncOrderInventory,
  inventoryAvailability,
} from '../../src/services/inventory/availability.ts';
import { prepareShipstationExport } from '../../src/services/shipstation-export.ts';
const db = getPrisma();
async function fixture() {
  const f = await lotFixture();
  await db.catalogProduct.update({
    where: { id: f.p.id },
    data: { lotTracking: false },
  });
  await db.inventoryConnection.upsert({
    where: { id: 'shipstation' },
    create: { enabled: true, warehouseIds: ['se-249391'] },
    update: { enabled: true },
  });
  await db.inventoryMapping.create({
    data: {
      productId: f.p.id,
      externalSku: f.p.canonicalSku,
      externalProductId: randomUUID(),
      enabled: true,
      unitConfirmed: true,
      onHand: 1,
      available: 1,
      observedAt: new Date(),
    },
  });
  return f;
}
describe.skipIf(process.env.RUN_DB_TESTS !== '1')(
  'inventory commitments',
  () => {
    afterAll(() => db.$disconnect());
    it('does not export an order lacking enough managed inventory', async () => {
      const f = await fixture();
      const o = await f.order(2);
      expect(await prepareShipstationExport(db, o.id)).toBeNull();
      expect(
        (await db.order.findUniqueOrThrow({ where: { id: o.id } })).exportedAt,
      ).toBeNull();
    });
    it('serializes the last unit across two brands/orders', async () => {
      const f = await fixture();
      const orders = await Promise.all([f.order(1), f.order(1)]);
      const result = await Promise.allSettled(
        orders.map((o) =>
          db.$transaction((tx) => syncOrderInventory(tx, o.id, 'reject')),
        ),
      );
      expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBe(0);
    });
    it('rechecks an existing reservation without subtracting itself twice', async () => {
      const f = await fixture();
      const o = await f.order(1);
      await db.$transaction((tx) => syncOrderInventory(tx, o.id, 'reject'));
      await db.$transaction((tx) => syncOrderInventory(tx, o.id, 'reject'));
      expect(
        await db.inventoryReservation.count({
          where: { orderId: o.id, state: 'held' },
        }),
      ).toBe(1);
    });
    it('releases only unexported cancellations and keeps shipped stock pending settlement', async () => {
      const f = await fixture();
      const o = await f.order(1);
      await db.$transaction((tx) => syncOrderInventory(tx, o.id));
      await db.order.update({
        where: { id: o.id },
        data: { status: 'cancelled' },
      });
      await db.$transaction((tx) => syncOrderInventory(tx, o.id));
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBe(1);
      const next = await f.order(1);
      await db.$transaction((tx) => syncOrderInventory(tx, next.id));
      await db.order.update({
        where: { id: next.id },
        data: { status: 'shipped', exportedAt: new Date() },
      });
      await db.$transaction((tx) => syncOrderInventory(tx, next.id));
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBe(0);
    });
    it('holds external over-stock orders and blocks stale direct orders', async () => {
      const f = await fixture();
      const o = await f.order(2);
      expect(await db.$transaction((tx) => syncOrderInventory(tx, o.id))).toBe(
        'awaiting_stock',
      );
      await db.inventoryMapping.update({
        where: { productId: f.p.id },
        data: { observedAt: new Date(0) },
      });
      await expect(
        db.$transaction((tx) => syncOrderInventory(tx, o.id, 'reject')),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBeNull();
    });
    it('does not reserve while awaiting funds, then rechecks when funded', async () => {
      const f = await fixture();
      const o = await f.order(1);
      await db.order.update({
        where: { id: o.id },
        data: { blocker: 'awaiting_funds' },
      });
      expect(await db.$transaction((tx) => syncOrderInventory(tx, o.id))).toBe(
        'blocked',
      );
      expect(
        await db.inventoryReservation.count({ where: { orderId: o.id } }),
      ).toBe(0);
      await db.order.update({ where: { id: o.id }, data: { blocker: 'none' } });
      expect(await db.$transaction((tx) => syncOrderInventory(tx, o.id))).toBe(
        'ready',
      );
    });
    it('does not reopen a reconciled shipment on duplicate callbacks', async () => {
      const f = await fixture();
      const o = await f.order(1);
      await db.$transaction((tx) => syncOrderInventory(tx, o.id));
      await db.order.update({
        where: { id: o.id },
        data: { status: 'shipped', exportedAt: new Date() },
      });
      await db.$transaction((tx) => syncOrderInventory(tx, o.id));
      await db.inventoryReservation.updateMany({
        where: { orderId: o.id },
        data: { state: 'released', evidence: { confirmedBy: 'operator' } },
      });
      await db.inventoryException.updateMany({
        where: { orderId: o.id },
        data: { status: 'resolved' },
      });
      expect(await db.$transaction((tx) => syncOrderInventory(tx, o.id))).toBe(
        'released',
      );
      expect(
        await db.inventoryException.count({
          where: { orderId: o.id, status: 'open' },
        }),
      ).toBe(0);
    });
  },
);
