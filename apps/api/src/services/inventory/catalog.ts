import { enqueueCoaWriteback } from '../coa-outbox.ts';
import { lockProducts } from '../lot-inventory.ts';
import { createHash } from 'node:crypto';
import type { PrismaClient, Prisma } from '@ruostack/db';
import { z } from 'zod';
import { Conflict } from '../../errors.ts';
import { writeAudit } from '../../audit.ts';
import { loadConfig } from '../../config.ts';
import {
  ShipStationInventoryClient,
  type ProviderProduct,
} from './provider.ts';
export type InventoryTx = Prisma.TransactionClient;
export const APPROVED_WAREHOUSE = 'se-249391';
export const UnitSchema = z.string().trim().min(1).max(40);
export const ImportItemSchema = z.object({
  externalId: z.string().regex(/^(?:se-[a-z0-9-]+|[0-9]+)$/),
  productId: z.string().uuid().optional(),
  unitLabel: UnitSchema,
  unitContents: z.string().trim().max(200).optional(),
  unitConfirmed: z.boolean(),
});
export interface ImportSelection {
  remote: ProviderProduct;
  productId?: string;
  unitLabel: string;
  unitContents?: string;
  unitConfirmed: boolean;
}
export interface ImportOutcome {
  sku: string;
  productId: string | null;
  result:
    | 'imported'
    | 'linked'
    | 'already_linked'
    | 'case_conflict'
    | 'needs_review'
    | 'mapping_conflict';
}
export function inventoryClient() {
  const cfg = loadConfig();
  const key =
    cfg.SHIPSTATION_V2_API_KEY ??
    (!cfg.SHIPSTATION_API_SECRET ? cfg.SHIPSTATION_API_KEY : undefined);
  if (!key)
    throw Conflict(
      'inventory_not_configured',
      'Configure a ShipStation v2 API key',
    );
  return new ShipStationInventoryClient(key);
}
export async function connection(db: Pick<InventoryTx, 'inventoryConnection'>) {
  return db.inventoryConnection.upsert({
    where: { id: 'shipstation' },
    create: { id: 'shipstation' },
    update: {},
  });
}
export async function lockInventoryConfig(tx: InventoryTx) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('inventory-config',0))::text`;
}
export async function configureInventory(
  db: PrismaClient,
  input: {
    version: number;
    enabled: boolean;
    warehouseIds: string[];
    remoteStoreId: string | null;
    pollSeconds?: number;
    staleSeconds?: number;
  },
  warehouses: { id: string; name: string }[],
  actor: string,
) {
  if (
    input.enabled &&
    (input.warehouseIds.length !== 1 ||
      input.warehouseIds[0] !== APPROVED_WAREHOUSE ||
      !warehouses.some(
        (w) => w.id === APPROVED_WAREHOUSE && w.name === 'Fulfillment Center',
      ))
  )
    throw Conflict(
      'warehouse_not_verified',
      'Verify the approved Fulfillment Center inventory warehouse',
    );
  const poll = z
    .number()
    .int()
    .min(300)
    .max(86400)
    .parse(input.pollSeconds ?? 900);
  const stale = z
    .number()
    .int()
    .min(poll * 2)
    .max(259200)
    .parse(input.staleSeconds ?? 2700);
  return db.$transaction(async (tx) => {
    await lockInventoryConfig(tx);
    const old = await connection(tx);
    if (old.version !== input.version)
      throw Conflict('inventory_version', 'Settings changed; reload');
    await lockProducts(
      tx,
      (await tx.inventoryMapping.findMany({ select: { productId: true } })).map(
        (m) => m.productId,
      ),
    );
    const changedScope =
      JSON.stringify(old.warehouseIds) !== JSON.stringify(input.warehouseIds) ||
      old.remoteStoreId !== input.remoteStoreId;
    if (!input.enabled && changedScope)
      throw Conflict(
        'pause_scope',
        'Pause with the current warehouse and store settings',
      );
    const c = await tx.inventoryConnection.update({
      where: { id: old.id },
      data: {
        enabled: input.enabled,
        warehouseIds: input.warehouseIds,
        remoteStoreId: input.remoteStoreId,
        pollSeconds: poll,
        staleSeconds: stale,
        version: { increment: 1 },
        authFailed: false,
        nextSyncAt: new Date(),
      },
    });
    if (changedScope)
      await tx.inventoryMapping.updateMany({
        data: {
          issue: 'scope_changed',
          observedAt: null,
          onHand: null,
          available: null,
          version: { increment: 1 },
        },
      });
    if (old.enabled !== c.enabled || changedScope) {
      for (const m of await tx.inventoryMapping.findMany({
        where: { enabled: true },
        select: { productId: true },
      }))
        await enqueueCoaWriteback(tx, 'product', m.productId);
    }
    await writeAudit(tx, {
      actorType: 'admin',
      actorId: actor,
      action: 'inventory.configured',
      targetType: 'inventory_connection',
      targetId: c.id,
      after: {
        enabled: c.enabled,
        warehouseIds: c.warehouseIds,
        version: c.version,
      },
    });
    return c;
  });
}
export async function importProducts(
  db: PrismaClient,
  input: { key: string; items: ImportSelection[] },
  actor: string,
): Promise<ImportOutcome[]> {
  z.string().uuid().parse(input.key);
  z.array(z.unknown()).min(1).max(50).parse(input.items);
  for (const i of input.items) {
    UnitSchema.parse(i.unitLabel);
    z.string().max(200).optional().parse(i.unitContents);
  }
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify(
        input.items.map(({ remote, ...selection }) => ({
          ...selection,
          externalId: remote.id,
        })),
      ),
    )
    .digest('hex');
  return db.$transaction(async (tx) => {
    await lockInventoryConfig(tx);
    const prior = await tx.inventoryOperation.findUnique({
      where: { key: input.key },
    });
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw Conflict(
          'idempotency_conflict',
          'Import key already used with different selections',
        );
      return prior.result as unknown as ImportOutcome[];
    }
    const candidates = await tx.catalogProduct.findMany({
      where: {
        OR: input.items.flatMap((i) => [
          {
            canonicalSku: {
              equals: i.remote.sku,
              mode: 'insensitive' as const,
            },
          },
          ...(i.productId ? [{ id: i.productId }] : []),
        ]),
      },
      select: { id: true },
    });
    await lockProducts(
      tx,
      candidates.map((p) => p.id),
    );
    const outcomes: ImportOutcome[] = [];
    for (const item of input.items) {
      const p = item.remote;
      if (
        !p.active ||
        p.bundle ||
        !item.unitConfirmed ||
        !p.sku.trim() ||
        p.sku !== p.sku.trim() ||
        p.sku.length > 64 ||
        !p.name.trim() ||
        p.name.length > 200
      ) {
        outcomes.push({ sku: p.sku, productId: null, result: 'needs_review' });
        continue;
      }
      const caseMatch = await tx.catalogProduct.findMany({
        where: { canonicalSku: { equals: p.sku, mode: 'insensitive' } },
        take: 2,
      });
      let product = item.productId
        ? await tx.catalogProduct.findUniqueOrThrow({
            where: { id: item.productId },
          })
        : caseMatch.find((x) => x.canonicalSku === p.sku);
      if (
        caseMatch.some((x) => x.canonicalSku !== p.sku) ||
        caseMatch.some((x) => product && x.id !== product.id)
      ) {
        outcomes.push({
          sku: p.sku,
          productId: product?.id ?? null,
          result: 'case_conflict',
        });
        continue;
      }
      const mapping = await tx.inventoryMapping.findFirst({
        where: {
          OR: [
            { externalProductId: p.id },
            { externalSku: { equals: p.sku, mode: 'insensitive' } },
            ...(product ? [{ productId: product.id }] : []),
          ],
        },
      });
      if (mapping) {
        outcomes.push({
          sku: p.sku,
          productId: mapping.productId,
          result:
            mapping.externalProductId === p.id &&
            mapping.externalSku === p.sku &&
            (!product || mapping.productId === product.id)
              ? 'already_linked'
              : 'mapping_conflict',
        });
        continue;
      }
      if (product) {
        const open = await tx.order.count({
          where: {
            items: { some: { productId: product.id } },
            status: { in: ['ready_for_fulfillment', 'processing'] },
          },
        });
        if (open) {
          outcomes.push({
            sku: p.sku,
            productId: product.id,
            result: 'needs_review',
          });
          continue;
        }
      }
      const created = !product;
      if (!product)
        product = await tx.catalogProduct.create({
          data: {
            canonicalSku: p.sku,
            name: p.name,
            compound: '',
            wholesaleStarter: 0,
            wholesalePro: 0,
            wholesaleVolume: 0,
            suggestedRetail: 0,
            status: 'soon',
            inventorySetupRequired: true,
            sellingUnit: item.unitLabel,
            unitContents: item.unitContents,
          },
        });
      else
        await tx.catalogProduct.update({
          where: { id: product.id },
          data: {
            sellingUnit: item.unitLabel,
            unitContents: item.unitContents,
          },
        });
      await tx.inventoryMapping.create({
        data: {
          productId: product.id,
          externalProductId: p.id,
          externalSku: p.sku,
          unitConfirmed: true,
        },
      });
      outcomes.push({
        sku: p.sku,
        productId: product.id,
        result: created ? 'imported' : 'linked',
      });
      await writeAudit(tx, {
        actorType: 'admin',
        actorId: actor,
        action: 'inventory.sku_linked',
        targetType: 'catalog_product',
        targetId: product.id,
        after: { externalSku: p.sku, unit: item.unitLabel, created },
      });
    }
    await tx.inventoryOperation.create({
      data: {
        key: input.key,
        fingerprint,
        result: outcomes as unknown as Prisma.InputJsonValue,
      },
    });
    return outcomes;
  });
}
