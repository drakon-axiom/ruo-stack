import type { Prisma } from '@ruostack/db';
import type { CoaCoverageSummary } from '@ruostack/shared';
import { Conflict } from '../errors.ts';
import {
  inventoryException,
  resolveInventoryException,
} from './inventory/exceptions.ts';
import { enqueueCoaWriteback } from './coa-outbox.ts';
type Tx = Prisma.TransactionClient;
export async function coverageInventory(db: Tx, productId: string) {
  const [m, c] = await Promise.all([
    db.inventoryMapping.findUnique({ where: { productId } }),
    db.inventoryConnection.findUnique({ where: { id: 'shipstation' } }),
  ]);
  const fresh = !!(
    m?.unitConfirmed &&
    !m.paused &&
    !m.issue &&
    m.onHand != null &&
    m.snapshotId &&
    m.observedAt &&
    c?.enabled &&
    !c.authFailed &&
    Date.now() - m.observedAt.getTime() <= c.staleSeconds * 1000
  );
  return { mapping: m, fresh };
}
/** Called under the same product lock as inventory promotion. Never guess depletion. */
export async function reconcileCoverage(
  tx: Tx,
  productId: string,
  onHand: number,
  snapshotId: string,
  mappingVersion: number,
) {
  const batches = await tx.coaCoverageBatch.findMany({
    where: {
      productId,
      physicalLotId: null,
      state: { in: ['active', 'needs_reconciliation'] },
    },
  });
  let uncertain = false;
  for (const b of batches) {
    const drift =
      b.baseline == null ||
      b.mappingVersion !== mappingVersion ||
      onHand < b.baseline;
    uncertain ||= drift || b.state === 'needs_reconciliation';
    await tx.coaCoverageBatch.update({
      where: { id: b.id },
      data: {
        baseline: onHand,
        snapshotId,
        mappingVersion,
        ...(drift
          ? { state: 'needs_reconciliation', version: { increment: 1 } }
          : {}),
      },
    });
    if (drift)
      await tx.coaCoverageMovement.upsert({
        where: {
          batchId_operationKey: {
            batchId: b.id,
            operationKey: `snapshot:${snapshotId}`,
          },
        },
        create: {
          batchId: b.id,
          operationKey: `snapshot:${snapshotId}`,
          kind: 'source_drift',
          before: b.remaining,
          after: null,
          reason:
            'Aggregate inventory changed; batch identity requires verification',
        },
        update: {},
      });
  }
  if (uncertain)
    await inventoryException(
      tx,
      `coa:${productId}`,
      'coa_coverage',
      'COA quantities require reconciliation. Open the product and correct remaining coverage with a reason.',
      productId,
    );
  if (batches.length)
    await enqueueCoaWriteback(
      tx,
      'product',
      productId,
      `coverage:${productId}:${snapshotId}`,
    );
}
export async function coverageSummary(
  db: Tx,
  productId: string,
): Promise<CoaCoverageSummary> {
  return (await coverageSummaries(db, [productId])).get(productId)!;
}
/** Bound query count independently of catalog size. */
export async function coverageSummaries(
  db: Tx,
  productIds: string[],
): Promise<Map<string, CoaCoverageSummary>> {
  const result = new Map<string, CoaCoverageSummary>();
  if (!productIds.length) return result;
  const [mappings, connection, allBatches] = await Promise.all([
    db.inventoryMapping.findMany({ where: { productId: { in: productIds } } }),
    db.inventoryConnection.findUnique({ where: { id: 'shipstation' } }),
    db.coaCoverageBatch.findMany({
      where: {
        productId: { in: productIds },
        state: { in: ['active', 'needs_reconciliation'] },
      },
      include: { revision: true, physicalLot: true },
    }),
  ]);
  const byProduct = new Map(mappings.map((m) => [m.productId, m]));
  const grouped = new Map<string, typeof allBatches>();
  for (const b of allBatches) {
    const list = grouped.get(b.productId) ?? [];
    list.push(b);
    grouped.set(b.productId, list);
  }
  for (const productId of productIds) {
    const m = byProduct.get(productId),
      batches = grouped.get(productId) ?? [];
    const fresh = !!(
      m?.unitConfirmed &&
      !m.paused &&
      !m.issue &&
      m.onHand != null &&
      m.snapshotId &&
      m.observedAt &&
      connection?.enabled &&
      !connection.authFailed &&
      Date.now() - m.observedAt.getTime() <= connection.staleSeconds * 1000
    );
    const now = new Date();
    const usable = batches.filter(
      (b) =>
        b.revision.status === 'published' &&
        !!b.revision.objectKey &&
        !!b.revision.publishedAt &&
        (!b.expiresAt || b.expiresAt > now) &&
        (!b.physicalLot ||
          (b.physicalLot.state === 'released' &&
            (!b.physicalLot.expiresAt || b.physicalLot.expiresAt > now) &&
            b.physicalLot.onHand > 0)),
    );
    const uncertain =
      usable.length > 0 &&
      (!fresh ||
        usable.some(
          (b) =>
            !b.physicalLot &&
            (b.state === 'needs_reconciliation' ||
              b.mappingVersion !== m?.version ||
              b.baseline == null ||
              (m?.onHand ?? 0) < b.baseline),
        ));
    const reports: CoaCoverageSummary['reports'] = [];
    let covered = 0;
    for (const b of usable) {
      const r = b.revision;
      const qty = b.physicalLot?.onHand ?? b.remaining;
      covered += qty;
      let item = reports.find((i) => i.publicId === r.publicId);
      if (!item) {
        item = {
          publicId: r.publicId,
          title: r.title || r.reportNumber || r.filename,
          lab: r.lab,
          reportNumber: r.reportNumber,
          testDate: r.testDate?.toISOString().slice(0, 10) ?? null,
          quantity: uncertain ? null : 0,
          lots: [],
        };
        reports.push(item);
      }
      if (!uncertain) {
        item.quantity! += qty;
        const lotCode = b.physicalLot?.lotCode ?? b.lotCode;
        if (lotCode) item.lots.push({ lotCode, quantity: qty });
      }
    }
    const over = fresh && covered > (m?.onHand ?? 0);
    if (over)
      for (const r of reports) {
        r.quantity = null;
        r.lots = [];
      }
    const unknown = uncertain || over;
    result.set(productId, {
      state: unknown
        ? 'reconciling'
        : !reports.length
          ? 'none'
          : covered < (m?.onHand ?? 0)
            ? 'partial'
            : 'covered',
      covered: unknown ? null : covered,
      uncovered: fresh && !unknown ? Math.max(0, m!.onHand! - covered) : null,
      onHand: fresh ? m!.onHand : null,
      snapshotId: m?.snapshotId ?? null,
      reports,
    });
  }
  return result;
}
export async function publishCoverage(
  tx: Tx,
  productId: string,
  actorId: string,
) {
  const rows = await tx.coaCoverageBatch.findMany({
    where: {
      productId,
      physicalLotId: null,
      state: { in: ['active', 'needs_reconciliation'] },
    },
    include: { revision: true },
  });
  if (!rows.length) return;
  const { mapping: m, fresh } = await coverageInventory(tx, productId);
  if (
    !fresh ||
    rows.some(
      (b) =>
        b.state === 'needs_reconciliation' ||
        b.mappingVersion !== m?.version ||
        b.baseline == null ||
        b.baseline > m!.onHand! ||
        !['awaiting_review', 'reviewed', 'published'].includes(
          b.revision.status,
        ),
    ) ||
    rows.reduce((n, b) => n + b.remaining, 0) +
      (
        await tx.productLot.aggregate({
          where: { productId, state: 'released' },
          _sum: { onHand: true },
        })
      )._sum.onHand! >
      m!.onHand!
  )
    throw Conflict(
      'coa_reconcile',
      'Verify fresh inventory and reconcile COA quantities before publication',
    );
  await tx.coaRevision.updateMany({
    where: {
      id: { in: rows.map((b) => b.revisionId) },
      status: { in: ['awaiting_review', 'reviewed'] },
      objectKey: { not: null },
    },
    data: { status: 'published', publishedAt: new Date() },
  });
  await enqueueCoaWriteback(tx, 'product', productId);
}
export { resolveInventoryException };
