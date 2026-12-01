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
  | 'inventoryConnection'
  | 'inventoryMapping'
  | 'inventoryReservation'
  | 'catalogProduct'
  | 'productLot'
  | 'orderLotAllocation'
  | 'order'
>;
export async function inventoryAvailability(
  db: Reader,
  ids: string[],
  excludeOrderId?: string,
): Promise<Map<string, InventoryAvailability>> {
  const result = new Map<string, InventoryAvailability>();
  if (!ids.length) return result;
  const [cfg, mappings, reservations, products, lots, exceptions] =
    await Promise.all([
      db.inventoryConnection.findUnique({ where: { id: 'shipstation' } }),
      db.inventoryMapping.findMany({ where: { productId: { in: ids } } }),
      db.inventoryReservation.findMany({
        where: {
          productId: { in: ids },
          state: { in: ['held', 'settlement_pending', 'reflected'] },
        },
      }),
      db.catalogProduct.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          status: true,
          isPublished: true,
          archived: true,
          lotTracking: true,
        },
      }),
      db.productLot.findMany({
        where: {
          productId: { in: ids },
          state: 'released',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          coaRevision: { status: { in: ['reviewed', 'published'] } },
        },
      }),
      db.order.findMany({
        where: {
          traceabilityStatus: 'exception',
          traceabilityItems: { some: { productId: { in: ids } } },
        },
        select: { traceabilityItems: { select: { productId: true } } },
      }),
    ]);
  const allocations = await db.orderLotAllocation.findMany({
    where: { lotId: { in: lots.map((l) => l.id) }, state: 'reserved' },
    select: { lotId: true, orderId: true, qty: true },
  });
  const blocked = new Set(
    exceptions.flatMap((o) => o.traceabilityItems.map((i) => i.productId)),
  );
  for (const m of mappings) {
    const own = reservations.filter(
      (r) => r.productId === m.productId && r.orderId === excludeOrderId,
    );
    const pendingRows = reservations.filter(
      (r) =>
        r.productId === m.productId &&
        r.orderId !== excludeOrderId &&
        !(
          r.state === 'reflected' &&
          r.snapshotId &&
          r.snapshotId === m.snapshotId
        ),
    );
    const pending = pendingRows.reduce((sum, r) => sum + r.qty, 0);
    const ownReflected = own
      .filter(
        (r) =>
          r.state === 'reflected' &&
          r.snapshotId &&
          r.snapshotId === m.snapshotId,
      )
      .reduce((sum, r) => sum + r.qty, 0);
    let state: InventoryAvailability['state'] = 'current',
      reason: string | null = null;
    if (!m.enabled) state = 'shadow';
    else if (m.paused || !cfg?.enabled) {
      state = 'paused';
      reason = 'Inventory sales are paused';
    } else if (
      m.issue ||
      !m.unitConfirmed ||
      m.available === null ||
      !m.observedAt
    ) {
      state = 'unknown';
      reason = 'Inventory has not been verified';
    } else if (
      Date.now() - m.observedAt.getTime() >
      (cfg?.staleSeconds ?? 2700) * 1000
    ) {
      state = 'stale';
      reason = 'Inventory verification is overdue';
    }
    let available =
      state === 'current' && m.available !== null
        ? Math.max(0, m.available - pending + ownReflected)
        : null;
    const product = products.find((p) => p.id === m.productId);
    if (available !== null) {
      if (
        !product ||
        product.status !== 'in_stock' ||
        !product.isPublished ||
        product.archived
      ) {
        available = 0;
        reason = 'Product is not currently available for sale';
      } else if (product.lotTracking) {
        const productLots = lots.filter((l) => l.productId === m.productId);
        const lotIds = new Set(productLots.map((l) => l.id));
        const assigned = allocations.filter((a) => lotIds.has(a.lotId));
        const ownAllocated = assigned
          .filter((a) => a.orderId === excludeOrderId)
          .reduce((sum, a) => sum + a.qty, 0);
        const pendingUnallocated = pendingRows.reduce(
          (sum, r) =>
            sum +
            Math.max(
              0,
              r.qty -
                assigned
                  .filter((a) => a.orderId === r.orderId)
                  .reduce((n, a) => n + a.qty, 0),
            ),
          0,
        );
        const lotAvailable = blocked.has(m.productId)
          ? 0
          : Math.max(
              0,
              productLots.reduce((sum, l) => sum + l.onHand - l.reserved, 0) +
                ownAllocated -
                pendingUnallocated,
            );
        available = Math.min(available, lotAvailable);
        if (!available) reason = 'No eligible lot quantity is available';
      }
    }
    result.set(m.productId, {
      managed: m.enabled,
      onHand: m.onHand,
      providerAvailable: m.available,
      pendingCommitments: pending,
      availableToOrder: available,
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
  let order = await lockOrder(tx, orderId);
  let old = await tx.inventoryReservation.findMany({ where: { orderId } });
  const ids = [
    ...new Set([
      ...order.items.map((i) => i.productId),
      ...old.map((r) => r.productId),
    ]),
  ];
  await lockProducts(tx, ids);
  order = await lockOrder(tx, orderId);
  old = await tx.inventoryReservation.findMany({ where: { orderId } });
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
    await resolveInventoryException(tx, 'order:' + orderId);
    let unsettled = false;
    for (const [productId, qty] of totals) {
      const previous = old.find((r) => r.productId === productId);
      const activatedAt = mapped.get(productId)?.activatedAt;
      if (!previous && activatedAt && order.createdAt < activatedAt) continue;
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
  } else if (
    (
      await tx.inventoryException.findUnique({
        where: { key: 'shipment-review:' + orderId },
      })
    )?.status === 'open'
  ) {
    state = 'shipment_review';
    for (const [productId, qty] of totals)
      await tx.inventoryReservation.upsert({
        where: { orderId_productId: { orderId, productId } },
        create: { orderId, productId, qty, state: 'settlement_pending' },
        update: { state: 'settlement_pending' },
      });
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
        a.availableToOrder < qty ||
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
                r.state === 'reflected' &&
                !!r.snapshotId &&
                r.snapshotId === m.snapshotId,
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
  if (order.inventoryState !== state)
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
