import { CoaSave } from '../services/coa-save.ts';
import {
  coverageSummary,
  coverageInventory,
} from '../services/coa-coverage.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CoaUploadSchema } from '@ruostack/shared';
import { getClients } from '../clients.ts';
import { requireAdmin } from '../middleware/guards.ts';
import { CoaDocuments, coaDto } from '../services/coa-documents.ts';
import { coaStorage } from '../services/coa-storage.ts';
export async function adminCoaRoutes(app: FastifyInstance) {
  const { prisma } = getClients();
  const service = new CoaDocuments(prisma, coaStorage());
  const saves = new CoaSave(prisma, coaStorage());
  app.post(
    '/api/admin/coas/intents',
    { preHandler: requireAdmin('catalog', 'write') },
    async (req) =>
      saves.intent(
        { id: req.admin!.adminUserId, role: req.admin!.role },
        z.object({ productId: z.string().uuid().optional() }).parse(req.body)
          .productId,
      ),
  );
  app.post(
    '/api/admin/coas/intents/:id/uploads',
    { preHandler: requireAdmin('catalog', 'write') },
    async (req) =>
      saves.upload(
        { id: req.admin!.adminUserId, role: req.admin!.role },
        z.object({ id: z.string().uuid() }).parse(req.params).id,
        req.body,
      ),
  );
  app.post(
    '/api/admin/coas/intents/:id/uploads/:uploadId/verify',
    { preHandler: requireAdmin('catalog', 'write') },
    async (req) => {
      const p = z
        .object({ id: z.string().uuid(), uploadId: z.string().uuid() })
        .parse(req.params);
      await saves.prepare(
        { id: req.admin!.adminUserId, role: req.admin!.role },
        p.id,
        p.uploadId,
      );
      return { verified: true };
    },
  );
  app.post(
    '/api/admin/catalog/save-with-coas',
    { preHandler: requireAdmin('catalog', 'write') },
    async (req) =>
      saves.save(
        { id: req.admin!.adminUserId, role: req.admin!.role },
        req.body,
      ),
  );
  app.get(
    '/api/admin/catalog/:id/coverage',
    { preHandler: requireAdmin('catalog', 'view') },
    async (req) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      return prisma.$transaction(
        async (tx) => {
          const product = await tx.catalogProduct.findUniqueOrThrow({
            where: { id },
          });
          const batches = await tx.coaCoverageBatch.findMany({
            where: {
              productId: id,
              state: { in: ['active', 'needs_reconciliation'] },
            },
            include: { revision: true, physicalLot: true },
          });
          const inv = await coverageInventory(tx, id);
          return {
            product,
            editVersion: product.updatedAt.toISOString(),
            sellingUnit: product.sellingUnit,
            inventoryFresh: inv.fresh,
            summary: await coverageSummary(tx, id),
            rows: batches
              .filter(
                (b) => !b.physicalLotId && b.revision.status !== 'withdrawn',
              )
              .map((b) => ({
                id: b.id,
                revisionId: b.revisionId,
                quantity: b.remaining,
                filename:
                  b.revision.title ||
                  b.revision.reportNumber ||
                  b.revision.filename,
                lotCode: b.lotCode ?? undefined,
                expiresAt: b.expiresAt?.toISOString().slice(0, 10),
                state: b.state,
              })),
            physicalQuantity: batches.reduce(
              (n, b) =>
                n +
                (b.physicalLot?.state === 'released'
                  ? b.physicalLot.onHand
                  : 0),
              0,
            ),
          };
        },
        { isolationLevel: 'RepeatableRead' },
      );
    },
  );
  const params = z.object({ id: z.string().uuid() });
  app.get(
    '/api/admin/catalog/:id/coas',
    { preHandler: requireAdmin('catalog', 'view') },
    async (req) => {
      const { id } = params.parse(req.params);
      const rows = await prisma.coaRevision.findMany({
        where: { document: { productId: id } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return { revisions: rows.map(coaDto) };
    },
  );
  app.post(
    '/api/admin/coas/upload',
    { preHandler: requireAdmin('catalog', 'write') },
    async (req) =>
      service.createCoaUpload(
        { id: req.admin!.adminUserId, role: req.admin!.role },
        CoaUploadSchema.parse(req.body),
      ),
  );
  for (const action of [
    'finalize',
    'review',
    'publish',
    'withdraw',
    'download',
  ] as const) {
    app.post(
      `/api/admin/coas/:id/${action}`,
      {
        preHandler: requireAdmin(
          'catalog',
          action === 'download' ? 'view' : 'write',
        ),
      },
      async (req) => {
        const { id } = params.parse(req.params);
        const actor = { id: req.admin!.adminUserId, role: req.admin!.role };
        if (action === 'finalize') return service.finalizeCoaUpload(actor, id);
        if (action === 'review')
          return service.reviewCoaRevision(
            actor,
            id,
            z
              .object({ decision: z.enum(['approved', 'rejected']) })
              .parse(req.body).decision,
          );
        if (action === 'publish') return service.publishCoaRevision(actor, id);
        if (action === 'withdraw')
          return service.withdrawCoaRevision(
            actor,
            id,
            z
              .object({ reason: z.string().trim().min(1).max(1000) })
              .parse(req.body).reason,
          );
        return { url: await service.download(actor, id) };
      },
    );
  }
}
