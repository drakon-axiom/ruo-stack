import {
  inventoryEvidence,
  validateShipmentEvidence,
} from '../services/inventory/evidence.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getClients } from '../clients.ts';
import { requireAdmin } from '../middleware/guards.ts';
import { Forbidden, Conflict } from '../errors.ts';
import { writeAudit } from '../audit.ts';
import {
  connection,
  configureInventory,
  inventoryClient,
  importProducts,
  ImportItemSchema,
  lockInventoryConfig,
} from '../services/inventory/catalog.ts';
import {
  enqueueInventorySync,
  resolveInventoryException,
} from '../services/inventory/sync.ts';
import {
  inventoryAvailability,
  syncOrderInventory,
} from '../services/inventory/availability.ts';
import { lockProducts, lockOrder } from '../services/lot-inventory.ts';
import { enqueueCoaWriteback } from '../services/coa-outbox.ts';
export async function adminInventoryRoutes(app: FastifyInstance) {
  const { prisma } = getClients();
  const read = { preHandler: requireAdmin('catalog') };
  const write = {
    preHandler: requireAdmin('catalog', 'write'),
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  };
  const params = z.object({ id: z.string().uuid() });
  app.get('/api/admin/inventory', read, async () => {
    const cfg = await connection(prisma);
    let configured = true;
    try {
      inventoryClient();
    } catch {
      configured = false;
    }
    const mappings = await prisma.inventoryMapping.findMany({
      include: {
        product: {
          select: {
            name: true,
            canonicalSku: true,
            sellingUnit: true,
            unitContents: true,
            isPublished: true,
            status: true,
          },
        },
      },
      orderBy: { externalSku: 'asc' },
    });
    const values = await inventoryAvailability(
      prisma,
      mappings.map((m) => m.productId),
    );
    const runs = await prisma.inventorySyncRun.findMany({
      take: 20,
      orderBy: { createdAt: 'desc' },
    });
    return {
      configured,
      connection: cfg,
      mappings: mappings.map((m) => ({
        ...m,
        availability: values.get(m.productId),
      })),
      runs,
    };
  });
  app.get('/api/admin/inventory/warehouses', read, async () => ({
    warehouses: await inventoryClient().warehouses(),
  }));
  app.post('/api/admin/inventory/settings', write, async (req) => {
    if (req.admin!.role !== 'super_admin') throw Forbidden();
    const input = z
      .object({
        version: z.number().int().nonnegative(),
        enabled: z.boolean(),
        warehouseIds: z.array(z.string()).min(1).max(1),
        remoteStoreId: z
          .string()
          .regex(/^se-[a-z0-9-]+$/)
          .nullable(),
        pollSeconds: z.number().int().optional(),
        staleSeconds: z.number().int().optional(),
      })
      .parse(req.body);
    return configureInventory(
      prisma,
      input,
      input.enabled ? await inventoryClient().warehouses() : [],
      req.admin!.adminUserId,
    );
  });
  app.get('/api/admin/inventory/products', read, async (req) => {
    const q = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        search: z.string().max(200).default(''),
        field: z.enum(['sku', 'name']).default('sku'),
      })
      .parse(req.query);
    const result = await inventoryClient().products(q);
    const known = await prisma.catalogProduct.findMany({
      where: {
        OR: result.products.map((p) => ({
          canonicalSku: { equals: p.sku, mode: 'insensitive' as const },
        })),
      },
      select: { id: true, canonicalSku: true },
    });
    return {
      ...result,
      products: result.products.map((p) => ({
        ...p,
        existing:
          known.find(
            (k) => k.canonicalSku.toLowerCase() === p.sku.toLowerCase(),
          ) ?? null,
      })),
    };
  });
  const importSchema = z.object({
    key: z.string().uuid(),
    items: z.array(ImportItemSchema).min(1).max(50),
  });
  app.post('/api/admin/inventory/import/preview', write, async (req) => {
    const input = importSchema.parse(req.body);
    const client = inventoryClient();
    const rows = [];
    for (const item of input.items) {
      const remote = await client.product(item.externalId);
      const existing = await prisma.catalogProduct.findFirst({
        where: { canonicalSku: { equals: remote.sku, mode: 'insensitive' } },
      });
      const mapping = await prisma.inventoryMapping.findFirst({
        where: {
          OR: [
            { externalProductId: remote.id },
            { externalSku: remote.sku },
            ...(item.productId ? [{ productId: item.productId }] : []),
          ],
        },
      });
      rows.push({
        ...remote,
        productId: item.productId ?? existing?.id ?? null,
        result:
          !remote.active || remote.bundle || remote.issue || !item.unitConfirmed
            ? 'needs_review'
            : mapping
              ? 'already_linked'
              : existing && existing.canonicalSku !== remote.sku
                ? 'case_conflict'
                : existing || item.productId
                  ? 'link'
                  : 'create_draft',
      });
    }
    return { rows };
  });
  app.post('/api/admin/inventory/import', write, async (req) => {
    const input = importSchema.parse(req.body);
    const client = inventoryClient();
    const items = [];
    for (const item of input.items)
      items.push({ ...item, remote: await client.product(item.externalId) });
    return {
      results: await importProducts(
        prisma,
        { key: input.key, items },
        req.admin!.adminUserId,
      ),
    };
  });
  app.post('/api/admin/inventory/sync', write, async (req, reply) => {
    const input = z
      .object({ productIds: z.array(z.string().uuid()).max(50).default([]) })
      .parse(req.body ?? {});
    const job = await enqueueInventorySync(prisma, 'manual', input.productIds);
    return reply.code(202).send({ jobId: job.id, status: job.status });
  });
  app.get('/api/admin/inventory/commitments', read, async (req) => {
    const q = z
      .object({
        productId: z.string().uuid(),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    const where = {
      productId: q.productId,
      state: { in: ['held', 'settlement_pending', 'reflected'] },
    };
    return {
      total: await prisma.inventoryReservation.count({ where }),
      rows: await prisma.inventoryReservation.findMany({
        where,
        skip: q.offset,
        take: 50,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: {
          orderId: true,
          qty: true,
          state: true,
          order: { select: { status: true } },
        },
      }),
    };
  });
  app.get('/api/admin/inventory/exceptions', read, async (req) => {
    const q = z
      .object({
        offset: z.coerce.number().int().min(0).default(0),
        status: z.enum(['open', 'resolved']).default('open'),
      })
      .parse(req.query);
    const where = { status: q.status };
    return {
      total: await prisma.inventoryException.count({ where }),
      rows: await prisma.inventoryException.findMany({
        where,
        skip: q.offset,
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
    };
  });
  app.post('/api/admin/inventory/mappings/:id', write, async (req) => {
    const { id } = params.parse(req.params);
    const b = z
      .object({
        version: z.number().int().nonnegative(),
        paused: z.boolean().optional(),
        activate: z.boolean().optional(),
        externalId: z
          .string()
          .regex(/^(?:se-[a-z0-9-]+|[0-9]+)$/)
          .optional(),
        unitLabel: z.string().trim().min(1).max(40).optional(),
        unitContents: z.string().max(200).optional(),
        unitConfirmed: z.literal(true).optional(),
        reason: z.string().trim().min(5).max(1000),
      })
      .parse(req.body);
    const remote = b.externalId
      ? await inventoryClient().product(b.externalId)
      : null;
    return prisma.$transaction(async (tx) => {
      await lockInventoryConfig(tx);
      await lockProducts(tx, [id]);
      const m = await tx.inventoryMapping.findUniqueOrThrow({
        where: { productId: id },
      });
      if (m.version !== b.version)
        throw Conflict('mapping_version', 'Mapping changed; reload');
      const cfg = await connection(tx);
      const product = await tx.catalogProduct.findUniqueOrThrow({
        where: { id },
      });
      const changesIdentity =
        (!!remote &&
          (remote.id !== m.externalProductId ||
            remote.sku !== m.externalSku)) ||
        (b.unitLabel !== undefined && b.unitLabel !== product.sellingUnit) ||
        (b.unitContents !== undefined &&
          b.unitContents !== (product.unitContents ?? ''));
      if (changesIdentity || b.activate) {
        if (
          (await tx.order.count({
            where: {
              items: { some: { productId: id } },
              status: { in: ['ready_for_fulfillment', 'processing'] },
            },
          })) ||
          (await tx.inventoryReservation.count({
            where: {
              productId: id,
              state: { in: ['held', 'reflected', 'settlement_pending'] },
            },
          }))
        )
          throw Conflict(
            'open_orders',
            'Reconcile open orders and commitments before changing or activating this mapping',
          );
      }
      if (remote && (!remote.active || remote.bundle || remote.issue))
        throw Conflict(
          'invalid_product',
          'The provider product must be active and must not be a component bundle',
        );
      if (b.activate) {
        if (changesIdentity)
          throw Conflict(
            'sync_required',
            'Save mapping changes and synchronize before activation',
          );
        if (
          !cfg.enabled ||
          !cfg.remoteStoreId ||
          !m.unitConfirmed ||
          m.issue ||
          !m.observedAt ||
          Date.now() - m.observedAt.getTime() > cfg.staleSeconds * 1000
        )
          throw Conflict(
            'activation_not_ready',
            'Verify units and obtain a current inventory snapshot before activation',
          );
        const p = await tx.catalogProduct.findUniqueOrThrow({ where: { id } });
        if (p.lotTracking) {
          const lots = await tx.productLot.aggregate({
            where: { productId: id },
            _sum: { onHand: true },
          });
          if (lots._sum.onHand !== m.onHand)
            throw Conflict(
              'lot_drift',
              'Reconcile lot balances with ShipStation before activation',
            );
        }
      }
      if (b.paused === false && !b.activate && (!m.unitConfirmed || m.issue))
        throw Conflict(
          'activation_not_ready',
          'Verify corrected units and synchronize before resuming',
        );
      const result = await tx.inventoryMapping.update({
        where: { productId: id },
        data: {
          version: { increment: 1 },
          ...(b.paused !== undefined ? { paused: b.paused } : {}),
          ...(b.activate
            ? {
                enabled: true,
                paused: false,
                activatedAt: new Date(),
                activationReason: b.reason,
              }
            : {}),
          ...(remote
            ? { externalProductId: remote.id, externalSku: remote.sku }
            : {}),
          ...(b.unitConfirmed ? { unitConfirmed: true } : {}),
          ...(changesIdentity
            ? {
                observedAt: null,
                onHand: null,
                available: null,
                issue: 'mapping_changed',
                paused: m.enabled,
                unitConfirmed: b.unitConfirmed === true,
              }
            : {}),
        },
      });
      if (b.unitLabel !== undefined || b.unitContents !== undefined)
        await tx.catalogProduct.update({
          where: { id },
          data: { sellingUnit: b.unitLabel, unitContents: b.unitContents },
        });
      await writeAudit(tx, {
        actorType: 'admin',
        actorId: req.admin!.adminUserId,
        action: 'inventory.mapping_updated',
        targetType: 'catalog_product',
        targetId: id,
        reason: b.reason,
        after: {
          enabled: result.enabled,
          paused: result.paused,
          externalSku: result.externalSku,
        },
      });
      await enqueueCoaWriteback(tx, 'product', id);
      return result;
    });
  });
  app.post('/api/admin/inventory/orders/:id/recheck', write, async (req) => {
    const { id } = params.parse(req.params);
    return prisma.$transaction(async (tx) => ({
      state: await syncOrderInventory(tx, id),
    }));
  });
  app.get('/api/admin/inventory/orders/:id/evidence', write, async (req) => {
    const { id } = params.parse(req.params);
    const shipments = await inventoryClient().shipments(id);
    return prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      await lockProducts(
        tx,
        order.items.map((i) => i.productId),
      );
      return inventoryEvidence(tx, id, shipments);
    });
  });
  app.post('/api/admin/inventory/orders/:id/reconcile', write, async (req) => {
    const { id } = params.parse(req.params);
    const b = z
      .object({
        snapshotIds: z.array(z.string().uuid()).min(1),
        evidenceHash: z.string().regex(/^[a-f0-9]{64}$/),
        inventoryEffectConfirmed: z.literal(true),
        reason: z.string().trim().min(10).max(1000),
      })
      .parse(req.body);
    const shipments = await inventoryClient().shipments(id);
    return prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      await lockProducts(
        tx,
        order.items.map((i) => i.productId),
      );
      validateShipmentEvidence(shipments);
      const inspected = await inventoryEvidence(tx, id, shipments);
      if (inspected.evidenceHash !== b.evidenceHash)
        throw Conflict(
          'evidence_changed',
          'Source evidence or inventory changed; inspect it again before confirming',
        );
      const cfg = await connection(tx);
      if (
        !cfg.remoteStoreId ||
        !shipments.length ||
        shipments.some(
          (s) => s.number !== id || s.storeId !== cfg.remoteStoreId,
        )
      )
        throw Conflict(
          'identity_unverified',
          'Verify the exact ShipStation store and order before settlement',
        );
      const terminal = ['shipped', 'delivered', 'cancelled'].includes(
        order.status,
      );
      const expectedStatus =
        order.status === 'cancelled'
          ? 'cancelled'
          : terminal
            ? 'label_purchased'
            : 'pending';
      if (shipments.some((s) => s.status !== expectedStatus))
        throw Conflict(
          'remote_state',
          'Remote fulfillment state does not match',
        );
      const remoteQty = new Map<string, number>();
      for (const s of shipments)
        for (const i of s.items)
          remoteQty.set(i.sku, (remoteQty.get(i.sku) ?? 0) + i.quantity);
      const localQty = new Map<string, number>();
      for (const i of order.items) {
        const sku = i.fulfillmentSku ?? i.product.canonicalSku;
        localQty.set(sku, (localQty.get(sku) ?? 0) + i.qty);
      }
      if (
        remoteQty.size !== localQty.size ||
        [...localQty].some(([sku, qty]) => remoteQty.get(sku) !== qty)
      )
        throw Conflict(
          'remote_quantity',
          'Remote quantities differ; reconcile split or merged shipments first',
        );
      const holds = await tx.inventoryReservation.findMany({
        where: {
          orderId: id,
          state: { in: ['held', 'settlement_pending', 'reflected'] },
        },
      });
      if (!holds.length)
        throw Conflict(
          'no_commitments',
          'No inventory commitments need settlement',
        );
      const modified = Math.max(
        ...shipments.map((s) => Date.parse(s.modifiedAt)),
        order.shippedAt?.getTime() ?? 0,
      );
      for (const r of holds) {
        const m = await tx.inventoryMapping.findUniqueOrThrow({
          where: { productId: r.productId },
        });
        if (
          m.issue ||
          !m.snapshotId ||
          !b.snapshotIds.includes(m.snapshotId) ||
          !m.observedAt ||
          m.observedAt.getTime() < modified ||
          Date.now() - m.observedAt.getTime() > cfg.staleSeconds * 1000
        )
          throw Conflict(
            'snapshot_changed',
            'Synchronize inventory after the remote change before confirming',
          );
        await tx.inventoryReservation.update({
          where: { id: r.id },
          data: {
            state: terminal ? 'released' : 'reflected',
            snapshotId: m.snapshotId,
            evidence: {
              shipmentIds: shipments.map((s) => s.id),
              snapshotId: m.snapshotId,
              reason: b.reason,
              confirmedBy: req.admin!.adminUserId,
            },
          },
        });
        await resolveInventoryException(tx, `settlement:${id}:${r.productId}`);
        await enqueueCoaWriteback(tx, 'product', r.productId);
      }
      await tx.order.update({
        where: { id },
        data: { inventoryState: terminal ? 'released' : 'ready' },
      });
      await writeAudit(tx, {
        actorType: 'admin',
        actorId: req.admin!.adminUserId,
        action: 'inventory.reconciled',
        targetType: 'order',
        targetId: id,
        reason: b.reason,
        after: { shipmentIds: shipments.map((s) => s.id) },
      });
      return { ok: true };
    });
  });
}
