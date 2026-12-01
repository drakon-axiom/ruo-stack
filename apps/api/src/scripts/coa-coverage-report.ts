import { getClients } from '../clients.ts';
import { classifyLegacyCoa } from '@ruostack/shared';
import { coverageSummaries } from '../services/coa-coverage.ts';
const { prisma } = getClients();
try {
  const products = await prisma.catalogProduct.findMany({
    select: {
      id: true,
      canonicalSku: true,
      coaId: true,
      coaDocuments: {
        select: {
          revisions: { select: { id: true, status: true, objectKey: true } },
        },
      },
      lots: {
        select: { id: true, coaRevisionId: true, onHand: true, reserved: true },
      },
    },
  });
  const summaries = await coverageSummaries(
    prisma,
    products.map((p) => p.id),
  );
  console.log(
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        products: products.map((p) => ({
          productId: p.id,
          sku: p.canonicalSku,
          legacy: classifyLegacyCoa(p.coaId).kind,
          coverage: summaries.get(p.id)?.state,
          missingPdf: p.coaDocuments
            .flatMap((d) => d.revisions)
            .filter(
              (r) =>
                !r.objectKey && ['reviewed', 'published'].includes(r.status),
            )
            .map((r) => r.id),
          invalidLotBalances: p.lots
            .filter((l) => l.reserved > l.onHand)
            .map((l) => l.id),
        })),
      },
      null,
      2,
    ),
  );
} finally {
  await prisma.$disconnect();
}
