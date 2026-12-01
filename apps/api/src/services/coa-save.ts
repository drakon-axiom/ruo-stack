import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PrismaClient, Prisma } from '@ruostack/db';
import {
  AUDIT_ACTIONS,
  canWrite,
  CoaSaveSchema,
  CatalogCreateSchema,
  COA_MAX_BYTES,
} from '@ruostack/shared';
import { BadRequest, Conflict, Forbidden, NotFound } from '../errors.ts';
import { writeAudit } from '../audit.ts';
import type { CoaActor, CoaStorage } from './coa-documents.ts';
import { lockProducts } from './lot-inventory.ts';
import {
  coverageInventory,
  coverageSummary,
  resolveInventoryException,
} from './coa-coverage.ts';
import { enqueueCoaWriteback } from './coa-outbox.ts';
const fileSchema = z.object({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/\.pdf$/i),
  sizeBytes: z.number().int().positive().max(COA_MAX_BYTES),
});
const hash = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex');
const authorize = (a: CoaActor) => {
  if (!canWrite(a.role, 'catalog')) throw Forbidden();
};
const fieldsMap: Record<string, string> = {
  canonical_sku: 'canonicalSku',
  compound: 'compound',
  dose: 'dose',
  unit: 'unit',
  name: 'name',
  description_template: 'descriptionTemplate',
  wholesale_starter: 'wholesaleStarter',
  wholesale_pro: 'wholesalePro',
  wholesale_volume: 'wholesaleVolume',
  suggested_retail: 'suggestedRetail',
  status: 'status',
  weight: 'weight',
  length: 'length',
  width: 'width',
  height: 'height',
  packaging_rule: 'packagingRule',
  coa_id: 'coaId',
  images: 'images',
};
export class CoaSave {
  readonly db: PrismaClient;
  readonly storage: CoaStorage;
  constructor(db: PrismaClient, storage: CoaStorage) {
    this.db = db;
    this.storage = storage;
  }
  async intent(actor: CoaActor, productId?: string) {
    authorize(actor);
    if (
      productId &&
      !(await this.db.catalogProduct.count({ where: { id: productId } }))
    )
      throw NotFound();
    return this.db.coaSaveIntent.create({
      data: {
        actorId: actor.id,
        productId,
        expiresAt: new Date(Date.now() + 86400000),
      },
    });
  }
  async owned(
    actor: CoaActor,
    id: string,
    db: Prisma.TransactionClient = this.db,
  ) {
    const i = await db.coaSaveIntent.findUnique({ where: { id } });
    if (!i || i.actorId !== actor.id) throw Forbidden();
    if (i.status !== 'open' || i.expiresAt <= new Date())
      throw Conflict(
        'upload_expired',
        'Upload session expired; reopen the product',
      );
    return i;
  }
  async upload(actor: CoaActor, intentId: string, raw: unknown) {
    authorize(actor);
    const f = fileSchema.parse(raw);
    const u = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM coa_save_intent WHERE id=${intentId}::uuid FOR UPDATE`;
      await this.owned(actor, intentId, tx);
      if ((await tx.coaSaveUpload.count({ where: { intentId } })) >= 100)
        throw BadRequest('upload_limit', 'Maximum 100 PDFs per save session');
      return tx.coaSaveUpload.create({
        data: {
          intentId,
          ...f,
          uploadKey: `uploads/${randomUUID()}.pdf`,
          finalKey: `final/${randomUUID()}.pdf`,
        },
      });
    });
    return { id: u.id, uploadUrl: await this.storage.signUpload(u.uploadKey) };
  }
  async prepare(actor: CoaActor, intentId: string, id: string) {
    authorize(actor);
    // A separate staging transaction serializes expiry cleanup and ambiguous
    // immutable object writes. No object I/O runs in the aggregate product commit.
    await this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM coa_save_intent WHERE id=${intentId}::uuid FOR UPDATE`;
        await this.owned(actor, intentId, tx);
        const u = await tx.coaSaveUpload.findUnique({ where: { id } });
        if (!u || u.intentId !== intentId) throw Forbidden();
        if (u.status === 'verified') return;
        const { bytes, type } = await this.storage.read(u.uploadKey);
        if (
          type.split(';')[0] !== 'application/pdf' ||
          bytes.length !== u.sizeBytes ||
          bytes.length > COA_MAX_BYTES ||
          !/^%PDF-(1\.[0-9]|2\.0)/.test(bytes.subarray(0, 8).toString()) ||
          !bytes.subarray(-1024).toString().includes('%%EOF')
        )
          throw BadRequest(
            'invalid_pdf',
            `${u.filename}: PDF type, size or signature is invalid`,
          );
        const sha256 = hash(bytes);
        try {
          await this.storage.write(u.finalKey, bytes);
        } catch (error) {
          const existing = await this.storage
            .read(u.finalKey)
            .catch(() => null);
          if (!existing || hash(existing.bytes) !== sha256) throw error;
        }
        await tx.coaSaveUpload.update({
          where: { id },
          data: { status: 'verified', sha256 },
        });
      },
      { timeout: 30000 },
    );
  }
  async save(actor: CoaActor, raw: unknown) {
    authorize(actor);
    const input = CoaSaveSchema.parse(raw),
      fingerprint = hash(JSON.stringify(input));
    const replay = async (db: Prisma.TransactionClient) => {
      const op = await db.coaSaveOperation.findUnique({
        where: { key: input.key },
      });
      if (op && (op.actorId !== actor.id || op.fingerprint !== fingerprint))
        throw Conflict(
          'save_key',
          'This save key was already used for different content',
        );
      return op?.result as any;
    };
    const prior = await replay(this.db);
    if (prior) return prior;
    try {
      const intent = await this.owned(actor, input.intentId);
      if (intent.productId !== (input.productId ?? null)) throw Forbidden();
      for (const row of input.rows)
        if (row.uploadId)
          await this.prepare(actor, input.intentId, row.uploadId);
    } catch (error) {
      const committed = await replay(this.db);
      if (committed) return committed;
      throw error;
    }
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.key},0))`;
        const prior = await replay(tx);
        if (prior) return prior;
        await tx.$queryRaw`SELECT id FROM coa_save_intent WHERE id=${input.intentId}::uuid FOR UPDATE`;
        await this.owned(actor, input.intentId, tx);
        const data: Record<string, unknown> = { updatedBy: actor.id };
        for (const [k, v] of Object.entries(input.fields))
          if (v !== undefined && fieldsMap[k]) data[fieldsMap[k]] = v;
        let product;
        if (input.productId) {
          await lockProducts(tx, [input.productId]);
          product = await tx.catalogProduct.findUniqueOrThrow({
            where: { id: input.productId },
          });
          if (product.archived)
            throw Conflict('archived', 'Restore this product before editing');
          if (input.editVersion !== product.updatedAt.toISOString())
            throw Conflict(
              'edit_conflict',
              'Product changed. Refresh inventory and review your retained inputs before retrying.',
            );
          if (data.canonicalSku && data.canonicalSku !== product.canonicalSku) {
            const used =
              product.isPublished ||
              (await tx.orderItem.count({
                where: { productId: product.id },
              })) ||
              (await tx.productProvisioning.count({
                where: { catalogProductId: product.id },
              })) ||
              (await tx.inventoryMapping.count({
                where: { productId: product.id },
              }));
            if (used)
              throw Conflict(
                'sku_immutable',
                'Mapped or previously used SKU cannot be renamed',
              );
          }
        } else {
          CatalogCreateSchema.parse(input.fields);
          product = await tx.catalogProduct.create({
            data: data as Prisma.CatalogProductCreateInput,
          });
        }
        const beforeProduct = product;
        const old = await tx.coaCoverageBatch.findMany({
          where: { productId: product.id },
          include: { physicalLot: true },
        });
        const { mapping: m, fresh } = await coverageInventory(tx, product.id);
        const existing = old.filter(
          (b) =>
            !b.physicalLotId &&
            ['active', 'needs_reconciliation'].includes(b.state),
        );
        const ids = input.rows.flatMap((r) => (r.id ? [r.id] : []));
        if (new Set(ids).size !== ids.length)
          throw BadRequest('duplicate_batch', 'A batch may appear only once');
        if (existing.some((b) => !ids.includes(b.id)))
          throw Conflict(
            'coverage_missing',
            'Keep existing rows or set their remaining quantity to zero',
          );
        const physical = (
          await tx.productLot.findMany({
            where: { productId: product.id, state: 'released' },
          })
        ).reduce((n, b) => n + b.onHand, 0);
        const total = input.rows.reduce((n, r) => n + r.quantity, physical);
        const unchanged = (row: (typeof input.rows)[number]) => {
          const b = old.find((b) => b.id === row.id);
          return (
            !!b &&
            !row.uploadId &&
            (!row.revisionId || row.revisionId === b.revisionId) &&
            row.quantity === b.remaining &&
            (row.lotCode || null) === b.lotCode &&
            (row.expiresAt || null) ===
              (b.expiresAt?.toISOString().slice(0, 10) ?? null)
          );
        };
        const quantityChange =
          input.reconcile || input.rows.some((row) => !unchanged(row));
        if (
          quantityChange &&
          input.rows.length &&
          ((product.isPublished && !fresh) ||
            (fresh &&
              (input.snapshotId !== m!.snapshotId || total > m!.onHand!)))
        )
          throw Conflict(
            'coverage_inventory',
            'Refresh inventory; covered quantity cannot exceed fresh on-hand stock',
          );
        for (const row of input.rows) {
          const previous = row.id
            ? old.find((b) => b.id === row.id)
            : undefined;
          if (
            row.id &&
            (!previous ||
              previous.physicalLotId ||
              !['active', 'needs_reconciliation'].includes(previous.state))
          )
            throw Conflict(
              'coverage_batch',
              'This batch requires advanced physical-lot controls or is historical',
            );
          if (previous && unchanged(row) && !input.reconcile) continue;
          if (
            previous?.state === 'needs_reconciliation' &&
            !input.reconcile &&
            row.quantity > 0
          )
            throw Conflict(
              'reconcile_required',
              'Explicitly reconcile uncertain quantities with an evidence reason',
            );
          if (previous && row.quantity === 0) {
            await tx.coaCoverageBatch.update({
              where: { id: previous.id },
              data: {
                remaining: 0,
                state: 'exhausted',
                version: { increment: 1 },
              },
            });
            await tx.coaCoverageMovement.create({
              data: {
                batchId: previous.id,
                operationKey: input.key,
                kind: 'exhausted',
                before: previous.remaining,
                after: 0,
                actorId: actor.id,
                reason: input.reason,
              },
            });
            continue;
          }
          let revisionId = previous?.revisionId ?? row.revisionId;
          if (row.uploadId) {
            const u = await tx.coaSaveUpload.findUniqueOrThrow({
              where: { id: row.uploadId },
            });
            if (u.intentId !== input.intentId || u.status !== 'verified')
              throw Forbidden();
            const duplicate = await tx.coaRevision.findFirst({
              where: {
                document: { productId: product.id },
                sha256: u.sha256,
                objectKey: { not: null },
                status: { in: ['awaiting_review', 'reviewed', 'published'] },
              },
            });
            if (duplicate) revisionId = duplicate.id;
            else {
              const doc = await tx.coaDocument.create({
                data: { productId: product.id },
              });
              const rev = await tx.coaRevision.create({
                data: {
                  documentId: doc.id,
                  uploadKey: u.uploadKey,
                  objectKey: u.finalKey,
                  filename: u.filename,
                  sizeBytes: u.sizeBytes,
                  sha256: u.sha256,
                  title: row.title || null,
                  lab: row.lab || null,
                  reportNumber: row.reportNumber || null,
                  testDate: row.testDate ? new Date(row.testDate) : null,
                  status: product.isPublished ? 'published' : 'awaiting_review',
                  publishedAt: product.isPublished ? new Date() : null,
                  uploadedBy: actor.id,
                },
              });
              revisionId = rev.id;
            }
          }
          if (!revisionId) throw BadRequest('pdf_required', 'Attach a PDF');
          const revision = await tx.coaRevision.findUnique({
            where: { id: revisionId },
            include: { document: true },
          });
          if (
            !revision ||
            revision.document.productId !== product.id ||
            !revision.objectKey ||
            !['awaiting_review', 'reviewed', 'published'].includes(
              revision.status,
            )
          )
            throw Conflict(
              'coa_product',
              'Select a validated, current report belonging to this product',
            );
          if (product.isPublished && revision.status !== 'published')
            await tx.coaRevision.update({
              where: { id: revision.id },
              data: { status: 'published', publishedAt: new Date() },
            });
          const state =
            row.quantity === 0
              ? 'exhausted'
              : fresh
                ? 'active'
                : 'needs_reconciliation';
          const values = {
            revisionId,
            remaining: row.quantity,
            state,
            lotCode: row.lotCode || null,
            expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
            snapshotId: m?.snapshotId,
            baseline: fresh ? m!.onHand : null,
            mappingVersion: m?.version,
          };
          const batch = previous
            ? await tx.coaCoverageBatch.update({
                where: { id: previous.id },
                data: { ...values, version: { increment: 1 } },
              })
            : await tx.coaCoverageBatch.create({
                data: {
                  ...values,
                  productId: product.id,
                  covered: row.quantity,
                  createdBy: actor.id,
                },
              });
          await tx.coaCoverageMovement.create({
            data: {
              batchId: batch.id,
              operationKey: input.key,
              kind: previous ? 'reconciliation' : 'attachment',
              before: previous?.remaining,
              after: row.quantity,
              actorId: actor.id,
              reason: input.reason,
            },
          });
        }
        product = await tx.catalogProduct.update({
          where: { id: product.id },
          data,
        });
        await tx.coaSaveIntent.update({
          where: { id: input.intentId },
          data: { status: 'committed', productId: product.id },
        });
        if (
          fresh &&
          !(await tx.coaCoverageBatch.count({
            where: { productId: product.id, state: 'needs_reconciliation' },
          }))
        )
          await resolveInventoryException(tx, `coa:${product.id}`);
        await enqueueCoaWriteback(tx, 'product', product.id);
        const catalogSnapshot = (p: typeof product) =>
          Object.fromEntries(
            Object.entries(fieldsMap).map(([api, key]) => [
              api,
              (p as unknown as Record<string, unknown>)[key] ?? null,
            ]),
          );
        await writeAudit(tx, {
          actorType: 'admin',
          actorId: actor.id,
          action: input.productId
            ? AUDIT_ACTIONS.catalogUpdated
            : AUDIT_ACTIONS.catalogCreated,
          targetType: 'catalog_product',
          targetId: product.id,
          ...(input.productId
            ? { before: catalogSnapshot(beforeProduct) }
            : {}),
          after: catalogSnapshot(product),
        });
        await writeAudit(tx, {
          actorType: 'admin',
          actorId: actor.id,
          action: 'coa.product_saved',
          targetType: 'catalog_product',
          targetId: product.id,
          reason: input.reason,
          after: {
            published: product.isPublished,
            rows: input.rows.length,
            total,
            snapshotId: m?.snapshotId ?? null,
          },
        });
        const result = JSON.parse(
          JSON.stringify({
            product,
            coverage: await coverageSummary(tx, product.id),
            delivery: 'pending',
          }),
        );
        await tx.coaSaveOperation.create({
          data: { key: input.key, actorId: actor.id, fingerprint, result },
        });
        return result;
      },
      { timeout: 15000 },
    );
  }
  async cleanup() {
    const intents = await this.db.coaSaveIntent.findMany({
      where: {
        expiresAt: { lt: new Date() },
        uploads: {
          some: {
            cleanedAt: null,
            OR: [
              { nextCleanupAt: null },
              { nextCleanupAt: { lte: new Date() } },
            ],
          },
        },
      },
      take: 100,
      orderBy: { expiresAt: 'asc' },
    });
    for (const i of intents) {
      await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM coa_save_intent WHERE id=${i.id}::uuid FOR UPDATE`;
        await tx.coaSaveIntent.update({
          where: { id: i.id },
          data: { status: 'abandoned' },
        });
      });
      const uploads = await this.db.coaSaveUpload.findMany({
        where: {
          intentId: i.id,
          cleanedAt: null,
          OR: [{ nextCleanupAt: null }, { nextCleanupAt: { lte: new Date() } }],
        },
      });
      for (const u of uploads) {
        try {
          if (
            !(await this.db.coaRevision.count({
              where: { objectKey: u.finalKey },
            }))
          )
            await this.storage.remove(u.finalKey);
          await this.storage.remove(u.uploadKey);
          await this.db.coaSaveUpload.update({
            where: { id: u.id },
            data: { cleanedAt: new Date(), nextCleanupAt: null },
          });
        } catch {
          await this.db.coaSaveUpload.update({
            where: { id: u.id },
            data: {
              cleanupAttempts: { increment: 1 },
              nextCleanupAt: new Date(
                Date.now() +
                  Math.min(
                    86400000,
                    60000 * 2 ** Math.min(u.cleanupAttempts, 10),
                  ),
              ),
            },
          });
        }
      }
    }
    return { processed: intents.length };
  }
}
