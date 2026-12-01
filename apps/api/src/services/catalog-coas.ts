import type { Prisma } from '@ruostack/db';
import type { CatalogLotCoa } from '@ruostack/shared';

type CatalogProduct = { id: string; status: string; lotTracking: boolean };

/** One batch for all visible products; never expose private document metadata. */
export async function catalogLotCoas(
  db: Pick<Prisma.TransactionClient, 'productLot' | 'order'>,
  products: CatalogProduct[],
): Promise<Map<string, CatalogLotCoa[]>> {
  const ids = products
    .filter((p) => p.lotTracking && p.status === 'in_stock')
    .map((p) => p.id);
  const result = new Map<string, CatalogLotCoa[]>();
  if (!ids.length) return result;
  const [lots, exceptions] = await Promise.all([
    db.productLot.findMany({
      where: {
        productId: { in: ids },
        state: 'released',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        coaRevision: {
          status: 'published',
          publishedAt: { not: null },
          objectKey: { not: null },
        },
      },
      select: {
        productId: true,
        lotCode: true,
        onHand: true,
        reserved: true,
        coaRevision: {
          select: {
            publicId: true,
            reportNumber: true,
            lab: true,
            testDate: true,
          },
        },
      },
      orderBy: [{ lotCode: 'asc' }, { id: 'asc' }],
    }),
    db.order.findMany({
      where: {
        traceabilityStatus: 'exception',
        traceabilityItems: { some: { productId: { in: ids } } },
      },
      select: { traceabilityItems: { select: { productId: true } } },
    }),
  ]);
  const blocked = new Set(
    exceptions.flatMap((o) => o.traceabilityItems.map((i) => i.productId)),
  );
  for (const lot of lots) {
    const availableUnits = lot.onHand - lot.reserved;
    if (availableUnits <= 0 || blocked.has(lot.productId)) continue;
    const reports = result.get(lot.productId) ?? [];
    const revision = lot.coaRevision;
    let report = reports.find((r) => r.publicId === revision.publicId);
    if (!report) {
      report = {
        ...revision,
        testDate: revision.testDate?.toISOString().slice(0, 10) ?? null,
        availableUnits: 0,
        lots: [],
      };
      reports.push(report);
      result.set(lot.productId, reports);
    }
    report.availableUnits += availableUnits;
    report.lots.push({ lotCode: lot.lotCode, availableUnits });
  }
  return result;
}
