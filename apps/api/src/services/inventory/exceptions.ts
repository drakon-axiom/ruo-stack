import type { InventoryTx } from './catalog.ts';
import { writeAudit } from '../../audit.ts';
export async function inventoryException(
  tx: InventoryTx,
  key: string,
  kind: string,
  detail: string,
  productId?: string,
  orderId?: string,
) {
  const old = await tx.inventoryException.findUnique({ where: { key } });
  const row = await tx.inventoryException.upsert({
    where: { key },
    create: { key, kind, detail, productId, orderId },
    update: { status: 'open', detail, resolvedAt: null },
  });
  if (!old || old.status === 'resolved')
    await writeAudit(tx, {
      actorType: 'system',
      actorId: null,
      action:
        kind === 'awaiting_stock'
          ? 'inventory.order_waiting'
          : 'inventory.attention',
      targetType: orderId ? 'order' : 'inventory_exception',
      targetId: orderId ?? row.id,
      after: { detail, kind },
    });
  return row;
}
export async function resolveInventoryException(tx: InventoryTx, key: string) {
  const old = await tx.inventoryException.findUnique({ where: { key } });
  if (old?.status === 'open') {
    await tx.inventoryException.update({
      where: { key },
      data: {
        status: 'resolved',
        resolvedAt: new Date(),
        reason: 'Verified by inventory synchronization',
      },
    });
    await writeAudit(tx, {
      actorType: 'system',
      actorId: null,
      action: 'inventory.recovered',
      targetType: 'inventory_exception',
      targetId: old.id,
      after: { detail: old.detail },
    });
  }
}
