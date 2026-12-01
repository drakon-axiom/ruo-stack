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
    it('does not subtract historical shipments from an activated opening balance', async () => {
      const f = await fixture();
      const old = new Date(Date.now() - 86400000);
      const o = await f.order(1);
      await db.order.update({
        where: { id: o.id },
        data: {
          createdAt: old,
          status: 'shipped',
          shippedAt: old,
          exportedAt: old,
        },
      });
      await db.inventoryMapping.update({
        where: { productId: f.p.id },
        data: { activatedAt: new Date() },
      });
      await prepareShipstationExport(db, o.id);
      expect(
        await db.inventoryReservation.count({ where: { orderId: o.id } }),
      ).toBe(0);
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBe(1);
    });
    it('preserves export window timestamps across bookkeeping and repeat pulls', async () => {
      const f = await fixture();
      const o = await f.order(1);
      const before = new Date(Date.now() - 60000);
      await db.order.update({
        where: { id: o.id },
        data: { updatedAt: before },
      });
      expect(await prepareShipstationExport(db, o.id)).not.toBeNull();
      expect(
        (await db.order.findUniqueOrThrow({ where: { id: o.id } })).updatedAt,
      ).toEqual(before);
      await prepareShipstationExport(db, o.id);
      expect(
        (await db.order.findUniqueOrThrow({ where: { id: o.id } })).updatedAt,
      ).toEqual(before);
    });

    it.each([1, 2])(
      'permits concurrent order inserts with %i available units without lock upgrades',
      async (availableUnits) => {
        const f = await fixture();
        await db.inventoryMapping.update({
          where: { productId: f.p.id },
          data: { available: availableUnits, onHand: availableUnits },
        });
        let arrivals = 0,
          release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const create = () =>
          db.$transaction(
            async (tx) => {
              const o = await tx.order.create({
                data: {
                  brandId: f.b.id,
                  recipientName: 'Test',
                  address1: '1 Main',
                  city: 'Austin',
                  state: 'TX',
                  zip: '78701',
                  wholesaleTotalCents: 0,
                  shippingTotalCents: 0,
                  walletChargeCents: 0,
                  items: {
                    create: {
                      productId: f.p.id,
                      qty: 1,
                      unitWholesaleCents: 1,
                    },
                  },
                },
              });
              if (++arrivals === 2) release();
              await gate;
              return syncOrderInventory(tx, o.id, 'reject');
            },
            { timeout: 10000 },
          );
        const results = await Promise.allSettled([create(), create()]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(
          availableUnits,
        );
        for (const r of results)
          if (r.status === 'rejected')
            expect(r.reason).toMatchObject({ statusCode: 409 });
      },
    );
    it('counts reflected reservations again when their snapshot evidence is obsolete', async () => {
      const f = await fixture();
      const o = await f.order(1);
      const oldSnapshot = randomUUID(),
        newSnapshot = randomUUID();
      await db.inventoryReservation.create({
        data: {
          orderId: o.id,
          productId: f.p.id,
          qty: 1,
          state: 'reflected',
          snapshotId: oldSnapshot,
          evidence: { snapshotId: oldSnapshot },
        },
      });
      await db.inventoryMapping.update({
        where: { productId: f.p.id },
        data: { snapshotId: newSnapshot },
      });
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBe(0);
    });
    it('resolves obsolete awaiting-stock incidents on cancellation', async () => {
      const f = await fixture();
      const o = await f.order(2);
      await db.$transaction((tx) => syncOrderInventory(tx, o.id));
      await db.order.update({
        where: { id: o.id },
        data: { status: 'cancelled' },
      });
      await db.$transaction((tx) => syncOrderInventory(tx, o.id));
      expect(
        await db.inventoryException.count({
          where: { key: 'order:' + o.id, status: 'open' },
        }),
      ).toBe(0);
    });

    it('caps customer and submission availability by eligible lots', async () => {
      const f = await fixture();
      await db.catalogProduct.update({
        where: { id: f.p.id },
        data: { lotTracking: true },
      });
      await db.productLot.update({
        where: { id: f.lot.id },
        data: { state: 'quarantined' },
      });
      expect(
        (await inventoryAvailability(db, [f.p.id])).get(f.p.id)
          ?.availableToOrder,
      ).toBe(0);
      const o = await f.order(1);
      await expect(
        db.$transaction((tx) => syncOrderInventory(tx, o.id, 'reject')),
      ).rejects.toMatchObject({ statusCode: 409 });
    });
  },
);
