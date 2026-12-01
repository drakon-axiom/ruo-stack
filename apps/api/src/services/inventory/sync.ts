import { reconcileCoverage } from '../coa-coverage.ts';
import { cleanupInventoryHistory } from './retention.ts';
import type { PrismaClient, Prisma } from '@ruostack/db';
import {
  connection,
  inventoryClient,
  lockInventoryConfig,
  type InventoryTx,
} from './catalog.ts';
import {
  InventoryProviderError,
  type ProviderBalance,
  type ProviderProduct,
} from './provider.ts';
import { inventoryException, resolveInventoryException } from './exceptions.ts';
export { inventoryException, resolveInventoryException } from './exceptions.ts';
import { syncOrderInventory } from './availability.ts';
import { enqueueCoaWriteback } from '../coa-outbox.ts';
import { lockProducts } from '../lot-inventory.ts';
import {
  withWorkerLock,
  isWorkerBusy,
  guardWorkerPrisma,
} from '../worker-lock.ts';
import { Conflict } from '../../errors.ts';
export interface InventorySource {
  inventory(id: string): Promise<ProviderBalance[]>;
  product(id: string): Promise<ProviderProduct>;
}
export async function enqueueInventorySync(
  db: PrismaClient,
  trigger: string,
  productIds: string[] = [],
) {
  return db.$transaction(async (tx) => {
    await lockInventoryConfig(tx);
    const cfg = await connection(tx);
    if (!cfg.enabled || !cfg.warehouseIds.length)
      throw Conflict(
        'inventory_disabled',
        'Configure and enable ShipStation inventory synchronization first',
      );
    const old = await tx.inventorySyncRun.findFirst({
      where: { status: 'pending', configVersion: cfg.version },
      orderBy: { createdAt: 'asc' },
    });
    if (old)
      return tx.inventorySyncRun.update({
        where: { id: old.id },
        data: {
          productIds:
            old.productIds.length && productIds.length
              ? [...new Set([...old.productIds, ...productIds])]
              : [],
          nextAttemptAt: new Date(),
        },
      });
    if (trigger === 'scheduled')
      await tx.inventoryConnection.update({
        where: { id: cfg.id },
        data: { nextSyncAt: new Date(Date.now() + cfg.pollSeconds * 1000) },
      });
    return tx.inventorySyncRun.create({
      data: { trigger, productIds, configVersion: cfg.version },
    });
  });
}
export async function performInventorySync(
  db: PrismaClient,
  id: string,
  source: InventorySource = inventoryClient(),
  checkpoint: () => Promise<void> = async () => {},
) {
  const claimed = await db.$transaction(async (tx) => {
    await lockInventoryConfig(tx);
    const run = await tx.inventorySyncRun.findUniqueOrThrow({ where: { id } });
    if (run.status !== 'pending') return null;
    const cfg = await connection(tx);
    if (run.configVersion !== cfg.version || !cfg.enabled) {
      await tx.inventorySyncRun.update({
        where: { id },
        data: {
          status: 'superseded',
          completedAt: new Date(),
          lastError: 'Settings changed; superseded by current configuration',
        },
      });
      return null;
    }
    const attempt = await tx.inventorySyncRun.update({
      where: { id },
      data: {
        status: 'running',
        startedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    const mappings = await tx.inventoryMapping.findMany({
      where: attempt.productIds.length
        ? { productId: { in: attempt.productIds } }
        : {},
    });
    return { run: attempt, cfg, mappings };
  });
  if (!claimed) return;
  const { run, cfg, mappings } = claimed;
  const startedAt = new Date();
  try {
    if (cfg.version !== run.configVersion || !cfg.enabled)
      throw Conflict(
        'inventory_version',
        'Inventory settings changed; sync again',
      );
    const balances: { warehouseId: string; row: ProviderBalance }[] = [];
    for (const warehouseId of cfg.warehouseIds) {
      await checkpoint();
      for (const row of await source.inventory(warehouseId))
        balances.push({ warehouseId, row });
    }
    const products = new Map<string, ProviderProduct>();
    for (const m of mappings) {
      await checkpoint();
      products.set(m.productId, await source.product(m.externalProductId));
    }
    await checkpoint();
    await db.$transaction(
      async (tx) => {
        await lockInventoryConfig(tx);
        const active = await tx.inventorySyncRun.findUniqueOrThrow({
          where: { id },
        });
        if (active.status !== 'running' || active.attempts !== run.attempts)
          throw Conflict('attempt_replaced', 'Inventory attempt was replaced');
        const current = await connection(tx);
        if (current.version !== cfg.version || !current.enabled)
          throw Conflict(
            'inventory_version',
            'Inventory settings changed; sync again',
          );
        await lockProducts(
          tx,
          mappings.map((m) => m.productId),
        );
        let known = 0,
          unknown = 0;
        for (const m of mappings) {
          const now = await tx.inventoryMapping.findUniqueOrThrow({
            where: { productId: m.productId },
          });
          if (now.version !== m.version)
            throw Conflict(
              'mapping_version',
              'SKU mapping changed; sync again',
            );
          const remote = products.get(m.productId)!;
          const rows = balances.filter((b) => b.row.sku === m.externalSku);
          let issue: string | null =
            remote.id !== m.externalProductId || remote.sku !== m.externalSku
              ? 'sku_changed'
              : !remote.active || remote.bundle
                ? 'product_unavailable'
                : !rows.length
                  ? 'inventory_unknown'
                  : null;
          const onHand = rows.reduce((n, r) => n + r.row.onHand, 0),
            available = rows.reduce((n, r) => n + r.row.available, 0);
          if (onHand > 2147483647 || available > 2147483647)
            issue = 'inventory_overflow';
          if (issue) {
            unknown++;
            await tx.inventoryMapping.update({
              where: { productId: m.productId },
              data: { issue },
            });
            await inventoryException(
              tx,
              'mapping:' + m.productId,
              issue,
              'Inventory cannot be verified. Check the SKU, units and warehouse in ShipStation.',
              m.productId,
            );
          } else {
            known++;
            await tx.inventoryMapping.update({
              where: { productId: m.productId },
              data: {
                onHand,
                available,
                observedAt: startedAt,
                snapshotId: id,
                issue: null,
              },
            });
            await reconcileCoverage(tx, m.productId, onHand, id, m.version);
            await tx.inventoryBalance.createMany({
              data: rows.map((b) => ({
                runId: id,
                productId: m.productId,
                warehouseId: b.warehouseId,
                locationId: b.row.locationId ?? '',
                onHand: b.row.onHand,
                available: b.row.available,
              })),
            });
            await resolveInventoryException(tx, 'mapping:' + m.productId);
            const reflected = await tx.inventoryReservation.findMany({
              where: { productId: m.productId, state: 'reflected' },
            });
            for (const r of reflected) {
              await tx.inventoryReservation.update({
                where: { id: r.id },
                data: { state: 'held' },
              });
              await inventoryException(
                tx,
                `settlement:${r.orderId}:${m.productId}`,
                'reflection_unverified',
                'A new inventory generation requires refreshed allocation evidence. The portal commitment is retained.',
                m.productId,
                r.orderId,
              );
            }

            const held = await tx.inventoryReservation.aggregate({
              where: {
                productId: m.productId,
                state: { in: ['held', 'settlement_pending'] },
              },
              _sum: { qty: true },
            });
            if ((held._sum.qty ?? 0) > available)
              await inventoryException(
                tx,
                'oversubscribed:' + m.productId,
                'oversubscribed',
                'Portal commitments exceed current ShipStation availability; reconcile allocation evidence.',
                m.productId,
              );
            else
              await resolveInventoryException(
                tx,
                'oversubscribed:' + m.productId,
              );
          }
          if (m.enabled)
            await enqueueCoaWriteback(
              tx,
              'product',
              m.productId,
              `inventory:${id}:${m.productId}`,
            );
        }
        await tx.inventorySyncRun.update({
          where: { id },
          data: {
            status: 'complete',
            completedAt: new Date(),
            summary: { known, unknown },
            lastError: null,
          },
        });
        await tx.inventoryConnection.update({
          where: { id: cfg.id },
          data: {
            lastSuccessAt: new Date(),
            authFailed: false,
            ...(run.productIds.length
              ? {}
              : { nextSyncAt: new Date(Date.now() + cfg.pollSeconds * 1000) }),
          },
        });
        await resolveInventoryException(tx, 'sync');
      },
      { timeout: 20000 },
    );
  } catch (error) {
    await checkpoint();
    const auth =
      error instanceof InventoryProviderError && error.code === 'provider_auth';
    const delay =
      error instanceof InventoryProviderError
        ? error.retryAfterSeconds
        : Math.min(3600, 30 * 2 ** Math.min(run.attempts, 7));
    const message = auth
      ? 'ShipStation inventory credentials or permissions need attention.'
      : 'Inventory sync did not complete; last verified quantities were retained.';
    await db.$transaction(async (tx) => {
      await lockInventoryConfig(tx);
      const active = await tx.inventorySyncRun.findUniqueOrThrow({
        where: { id },
      });
      if (active.status !== 'running' || active.attempts !== run.attempts)
        return;
      const current = await connection(tx);
      if (current.version !== cfg.version) {
        await tx.inventorySyncRun.update({
          where: { id },
          data: { status: 'superseded', completedAt: new Date() },
        });
        return;
      }
      await tx.inventorySyncRun.update({
        where: { id },
        data: {
          status: auth || run.attempts >= 8 ? 'failed' : 'pending',
          lastError: message,
          nextAttemptAt: new Date(
            Date.now() + delay * 1000 + Math.floor(Math.random() * 5000),
          ),
        },
      });
      if (auth)
        await tx.inventoryConnection.update({
          where: { id: cfg.id },
          data: { authFailed: true },
        });
      if (auth || run.attempts >= 2)
        await inventoryException(
          tx,
          'sync',
          auth ? 'provider_auth' : 'sync_failed',
          message,
        );
    });
    return;
  }
  // Recheck after promotion in separate order-first transactions to preserve lock order.
  let cursor: string | undefined;
  for (;;) {
    const waiting = await db.order.findMany({
      where: {
        inventoryState: 'awaiting_stock',
        items: {
          some: { productId: { in: mappings.map((m) => m.productId) } },
        },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 100,
    });
    if (!waiting.length) break;
    for (const order of waiting) {
      await checkpoint();
      await db.$transaction((tx) => syncOrderInventory(tx, order.id));
    }
    cursor = waiting[waiting.length - 1]!.id;
  }
}
export async function sweepStaleInventory(db: PrismaClient) {
  const cfg = await connection(db);
  const rows = await db.inventoryMapping.findMany({
    where: {
      enabled: true,
      OR: [
        { observedAt: null },
        { observedAt: { lt: new Date(Date.now() - cfg.staleSeconds * 1000) } },
      ],
    },
  });
  for (const m of rows)
    await db.$transaction(async (tx) => {
      await inventoryException(
        tx,
        'stale:' + m.productId,
        'stale',
        'Inventory has not been verified recently. New orders are paused until synchronization succeeds.',
        m.productId,
      );
      await enqueueCoaWriteback(
        tx,
        'product',
        m.productId,
        `stale:${m.productId}:${m.snapshotId ?? 'none'}`,
      );
    });
  const fresh = await db.inventoryMapping.findMany({
    where: {
      enabled: true,
      issue: null,
      observedAt: { gte: new Date(Date.now() - cfg.staleSeconds * 1000) },
    },
  });
  for (const m of fresh)
    await db.$transaction((tx) =>
      resolveInventoryException(tx, 'stale:' + m.productId),
    );
}
export function startInventoryWorker(
  db: PrismaClient,
  log: (s: string) => void,
) {
  let running = false,
    lastCleanup = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withWorkerLock('inventory', async (owner) => {
        const guarded = guardWorkerPrisma(db, owner);
        if (Date.now() - lastCleanup > 86400000) {
          await cleanupInventoryHistory(guarded);
          lastCleanup = Date.now();
        }
        const cfg = await connection(guarded);
        await sweepStaleInventory(guarded);
        if (!cfg.enabled || cfg.authFailed) return;
        // Only the exclusive worker can reclaim a run left by a terminated owner.
        await guarded.inventorySyncRun.updateMany({
          where: { status: 'running' },
          data: { status: 'pending' },
        });
        await guarded.inventorySyncRun.updateMany({
          where: { status: 'pending', configVersion: { not: cfg.version } },
          data: { status: 'superseded', completedAt: new Date() },
        });
        if (
          cfg.nextSyncAt <= new Date() &&
          !(await guarded.inventorySyncRun.count({
            where: {
              status: { in: ['pending', 'running'] },
              configVersion: cfg.version,
              productIds: { isEmpty: true },
            },
          }))
        )
          await enqueueInventorySync(guarded, 'scheduled');
        const next = await guarded.inventorySyncRun.findFirst({
          where: { status: 'pending', nextAttemptAt: { lte: new Date() } },
          orderBy: { createdAt: 'asc' },
        });
        if (next)
          await performInventorySync(guarded, next.id, inventoryClient(), () =>
            owner.assertOwned(),
          );
      });
    } catch (e) {
      if (!isWorkerBusy(e)) log('Inventory worker failed; jobs retained');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 30000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
