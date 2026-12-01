import { writeAudit } from '../../audit.ts';
import type { Prisma } from '@ruostack/db';
import type { InventoryAvailability } from '@ruostack/shared';
import { Conflict } from '../../errors.ts';
import { lockOrder, lockProducts } from '../lot-inventory.ts';
import { inventoryException, resolveInventoryException } from './exceptions.ts';
import { enqueueCoaWriteback } from '../coa-outbox.ts';
type Tx = Prisma.TransactionClient;
type Reader = Pick<
  Tx,
  'inventoryConnection' | 'inventoryMapping' | 'inventoryReservation'
>;
export async function inventoryAvailability(
  db: Reader,
  ids: string[],
  excludeOrderId?: string,
): Promise<Map<string, InventoryAvailability>> {
  const result = new Map<string, InventoryAvailability>();
  if (!ids.length) return result;
  const [cfg, mappings, reservations] = await Promise.all([
    db.inventoryConnection.findUnique({ where: { id: 'shipstation' } }),
    db.inventoryMapping.findMany({ where: { productId: { in: ids } } }),
    db.inventoryReservation.groupBy({
      by: ['productId'],
      where: {
        productId: { in: ids },
        state: { in: ['held', 'settlement_pending'] },
        ...(excludeOrderId ? { orderId: { not: excludeOrderId } } : {}),
      },
      _sum: { qty: true },
    }),
  ]);
  const held = new Map(reservations.map((r) => [r.productId, r._sum.qty ?? 0]));
  for (const m of mappings) {
    const pending = held.get(m.productId) ?? 0;
    let state: InventoryAvailability['state'] = 'current',
      reason: string | null = null;
    if (!m.enabled) state = 'shadow';
    else if (m.paused || !cfg?.enabled) {
      state = 'paused';
      reason = 'Inventory sales are paused';
    } else if (m.issue || m.available === null || !m.observedAt) {
      state = 'unknown';
      reason = 'Inventory has not been verified';
    } else if (
      Date.now() - m.observedAt.getTime() >
      (cfg?.staleSeconds ?? 2700) * 1000
    ) {
      state = 'stale';
      reason = 'Inventory verification is overdue';
    }
    result.set(m.productId, {
      managed: m.enabled,
      onHand: m.onHand,
      providerAvailable: m.available,
      pendingCommitments: pending,
      availableToOrder:
        state === 'current' && m.available !== null
          ? Math.max(0, m.available - pending)
          : null,
      observedAt: m.observedAt?.toISOString() ?? null,
      state,
      reason,
    });
  }
  return result;
}
/** Lock order first, then products in stable order. Call inside the existing
 * wallet/order transaction; never acquire a wallet lock after product locks. */
export async function syncOrderInventory(
  tx: Tx,
  orderId: string,
  mode: 'hold' | 'reject' = 'hold',
): Promise<string> {
  const order = await lockOrder(tx, orderId);
  const old = await tx.inventoryReservation.findMany({ where: { orderId } });
  const ids = [
    ...new Set([
      ...order.items.map((i) => i.productId),
      ...old.map((r) => r.productId),
    ]),
  ];
  await lockProducts(tx, ids);
  const mappings = await tx.inventoryMapping.findMany({
    where: { productId: { in: ids }, enabled: true },
  });
  if (!mappings.length && !old.length) return 'unmanaged';
  const mapped = new Map(mappings.map((m) => [m.productId, m]));
  const totals = new Map<string, number>();
  for (const i of order.items)
    if (mapped.has(i.productId))
      totals.set(i.productId, (totals.get(i.productId) ?? 0) + i.qty);
  const terminal = ['shipped', 'delivered', 'cancelled'].includes(order.status);
  let state = 'ready';
  if (terminal) {
    const pending = order.status !== 'cancelled' || !!order.exportedAt;
    let unsettled = false;
    for (const [productId, qty] of totals) {
      const previous = old.find((r) => r.productId === productId);
      // An operator-settled terminal order stays settled across repeated callbacks.
      if (previous?.state === 'released' && previous.evidence !== null)
        continue;
      const nextState = pending ? 'settlement_pending' : 'released';
      await tx.inventoryReservation.upsert({
        where: { orderId_productId: { orderId, productId } },
        create: { orderId, productId, qty, state: nextState },
        update: { state: nextState },
      });
      if (pending) {
        unsettled = true;
        await inventoryException(
          tx,
          `settlement:${orderId}:${productId}`,
          'settlement_pending',
          'Shipment or cancellation needs inventory evidence before its portal commitment can be cleared.',
          productId,
          orderId,
        );
      }
    }
    state = unsettled ? 'settlement_pending' : 'released';
  } else if (order.blocker !== 'none') {
    if (!order.exportedAt)
      await tx.inventoryReservation.updateMany({
        where: { orderId, state: 'held' },
        data: { state: 'released' },
      });
    state = 'blocked';
  } else {
    const availability = await inventoryAvailability(tx, ids, orderId);
    const unavailable = [...totals].some(([id, qty]) => {
      const a = availability.get(id);
      const p = order.items.find((i) => i.productId === id)!.product;
      return (
        !a ||
        a.availableToOrder === null ||
        a.availableToOrder +
          (old.find((r) => r.productId === id && r.state === 'reflected')
            ?.qty ?? 0) <
          qty ||
        p.status !== 'in_stock' ||
        !p.isPublished ||
        p.archived
      );
    });
    if (unavailable) {
      if (mode === 'reject')
        throw Conflict(
          'insufficient_inventory',
          'Requested stock is unavailable or inventory needs verification',
        );
      state = 'awaiting_stock';
      await inventoryException(
        tx,
        'order:' + orderId,
        'awaiting_stock',
        'This order is waiting for verified inventory.',
        undefined,
        orderId,
      );
    } else {
      // A new edit cannot replace an exported commitment with a smaller one without
      // first reconciling the remote order. Keep the previous hold and flag it.
      if (
        order.exportedAt &&
        old.some(
          (r) =>
            ['held', 'settlement_pending', 'reflected'].includes(r.state) &&
            r.qty !== (totals.get(r.productId) ?? 0),
        )
      )
        throw Conflict(
          'exported_inventory_edit',
          'Reconcile the exported order before changing its stock quantities',
        );
      for (const r of old)
        if (!totals.has(r.productId))
          await tx.inventoryReservation.update({
            where: { id: r.id },
            data: { state: 'released' },
          });
      for (const [productId, qty] of totals) {
        const m = mapped.get(productId)!;
        await tx.inventoryReservation.upsert({
          where: { orderId_productId: { orderId, productId } },
          create: { orderId, productId, qty, snapshotId: m.snapshotId },
          update: {
            qty,
            state: old.find(
              (r) =>
                r.productId === productId &&
                r.qty === qty &&
                r.state === 'reflected',
            )
              ? 'reflected'
              : 'held',
            snapshotId: m.snapshotId,
          },
        });
      }
      await resolveInventoryException(tx, 'order:' + orderId);
    }
  }
  await tx.order.update({
    where: { id: orderId },
    data: { inventoryState: state },
  });
  for (const item of order.items) {
    const m = mapped.get(item.productId);
    if (!order.exportedAt)
      await tx.orderItem.update({
        where: { id: item.id },
        data: {
          fulfillmentSku:
            m?.externalSku ?? item.fulfillmentSku ?? item.product.canonicalSku,
          sellingUnit: item.product.sellingUnit,
        },
      });
  }
  const after = await tx.inventoryReservation.findMany({ where: { orderId } });
  const changed = after.filter(
    (r) =>
      !old.some(
        (o) =>
          o.productId === r.productId && o.qty === r.qty && o.state === r.state,
      ),
  );
  if (changed.length || order.inventoryState !== state)
    await writeAudit(tx, {
      actorType: 'system',
      actorId: null,
      action: 'inventory.reservations_updated',
      targetType: 'order',
      targetId: orderId,
      after: {
        state,
        reservations: changed.map((r) => ({
          productId: r.productId,
          qty: r.qty,
          state: r.state,
        })),
      },
    });
  for (const r of changed)
    await enqueueCoaWriteback(tx, 'product', r.productId);
  return state;
}
export async function applyInventoryAvailability<
  T extends { id: string; status: string },
>(db: Reader, products: T[]) {
  const byId = await inventoryAvailability(
    db,
    products.map((p) => p.id),
  );
  return products.map((p) => {
    const a = byId.get(p.id);
    return {
      ...p,
      ...(a?.managed
        ? {
            inventory: a,
            status:
              p.status === 'in_stock' && (a.availableToOrder ?? 0) <= 0
                ? 'out_of_stock'
                : p.status,
          }
        : {}),
    };
  });
}
