import type { PrismaClient } from '@ruostack/db';
import type { ProviderShipment } from './provider.ts';
import { inventoryClient } from './catalog.ts';
import { validateShipmentEvidence } from './evidence.ts';
import { inventoryException, resolveInventoryException } from './exceptions.ts';
import { syncOrderInventory } from './availability.ts';
import { lockOrder, lockProducts } from '../lot-inventory.ts';
/** A callback must establish complete managed quantities before whole-order effects. */
export async function reviewShipmentNotification(
  db: PrismaClient,
  id: string,
  source?: { shipments(id: string): Promise<ProviderShipment[]> },
) {
  const initial = await db.order.findUniqueOrThrow({
    where: { id },
    include: { items: true },
  });
  if (
    !(await db.inventoryMapping.count({
      where: {
        enabled: true,
        productId: { in: initial.items.map((i) => i.productId) },
      },
    }))
  )
    return true;
  let shipments: ProviderShipment[] = [];
  try {
    shipments = await (source ?? inventoryClient()).shipments(id);
  } catch {
    /* Persist review instead of discarding the callback. */
  }
  return db.$transaction(async (tx) => {
    const order = await lockOrder(tx, id);
    await lockProducts(
      tx,
      order.items.map((i) => i.productId),
    );
    if (['shipped', 'delivered'].includes(order.status)) return true;
    const cfg = await tx.inventoryConnection.findUnique({
      where: { id: 'shipstation' },
    });
    let complete =
      !!cfg?.remoteStoreId &&
      shipments.length > 0 &&
      shipments.every(
        (s) =>
          s.number === id &&
          s.storeId === cfg.remoteStoreId &&
          s.status === 'label_purchased',
      );
    try {
      validateShipmentEvidence(shipments);
    } catch {
      complete = false;
    }
    const expected = new Map<string, number>(),
      actual = new Map<string, number>();
    for (const i of order.items) {
      const sku = i.fulfillmentSku ?? i.product.canonicalSku;
      expected.set(sku, (expected.get(sku) ?? 0) + i.qty);
    }
    for (const s of shipments)
      for (const i of s.items)
        actual.set(i.sku, (actual.get(i.sku) ?? 0) + i.quantity);
    complete =
      complete &&
      expected.size === actual.size &&
      [...expected].every(([sku, qty]) => actual.get(sku) === qty);
    if (complete) {
      await resolveInventoryException(tx, 'shipment-review:' + id);
      return true;
    }
    await inventoryException(
      tx,
      'shipment-review:' + id,
      'shipment_review',
      'A shipment was reported without proof that all order quantities shipped. Inspect source shipments, then confirm all quantities in Fulfillment before marking the whole order shipped.',
      undefined,
      id,
    );
    await syncOrderInventory(tx, id);
    return false;
  });
}
