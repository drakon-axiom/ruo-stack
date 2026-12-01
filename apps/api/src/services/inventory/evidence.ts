import { createHash } from 'node:crypto';
import type { Prisma } from '@ruostack/db';
import type { ProviderShipment } from './provider.ts';
import { Conflict } from '../../errors.ts';
export function validateShipmentEvidence(shipments: ProviderShipment[]) {
  const ids = new Set<string>(),
    skus = new Set<string>();
  for (const shipment of shipments) {
    if (ids.has(shipment.id))
      throw Conflict(
        'ambiguous_evidence',
        'Duplicate shipment evidence; inspect source records',
      );
    ids.add(shipment.id);
    for (const item of shipment.items) {
      if (skus.has(item.sku))
        throw Conflict(
          'ambiguous_evidence',
          'Repeated SKU across shipment lines requires warehouse reconciliation before settlement',
        );
      skus.add(item.sku);
    }
  }
}
export function evidenceFingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export async function inventoryEvidence(
  tx: Prisma.TransactionClient,
  orderId: string,
  shipments: ProviderShipment[],
) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { orderBy: { id: 'asc' } } },
  });
  const mappings = await tx.inventoryMapping.findMany({
    where: { productId: { in: order.items.map((i) => i.productId) } },
    orderBy: { productId: 'asc' },
    select: { productId: true, snapshotId: true, version: true },
  });
  const cfg = await tx.inventoryConnection.findUnique({
    where: { id: 'shipstation' },
  });
  const ordered = [...shipments].sort((a, b) => a.id.localeCompare(b.id));
  const snapshotIds = [
    ...new Set(
      mappings.map((m) => m.snapshotId).filter((s): s is string => !!s),
    ),
  ];
  return {
    shipments: ordered,
    snapshotIds,
    evidenceHash: evidenceFingerprint({
      shipments: ordered,
      mappings,
      configurationVersion: cfg?.version,
      order: {
        id: order.id,
        status: order.status,
        items: order.items.map((i) => ({
          id: i.id,
          productId: i.productId,
          sku: i.fulfillmentSku,
          qty: i.qty,
        })),
      },
    }),
  };
}
