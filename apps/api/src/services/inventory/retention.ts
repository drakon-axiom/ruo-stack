import { Prisma, type PrismaClient } from '@ruostack/db';
import { lockInventoryConfig } from './catalog.ts';
/** Preserve every referenced generation, including settled evidence. */
export async function cleanupInventoryHistory(db: PrismaClient) {
  await db.$transaction(async (tx) => {
    await lockInventoryConfig(tx);
    const unreferenced = Prisma.sql`NOT EXISTS (SELECT 1 FROM inventory_mapping m WHERE m.snapshot_id=r.id)
   AND NOT EXISTS (SELECT 1 FROM inventory_reservation c WHERE c.snapshot_id=r.id OR c.evidence->>'snapshotId'=r.id::text)
   AND NOT EXISTS (SELECT 1 FROM inventory_exception e WHERE e.evidence->>'snapshotId'=r.id::text)`;
    await tx.$executeRaw`DELETE FROM inventory_balance b USING inventory_sync_run r WHERE b.run_id=r.id AND r.status IN ('complete','failed','superseded') AND r.created_at < NOW()-INTERVAL '30 days' AND ${unreferenced}`;
    await tx.$executeRaw`DELETE FROM inventory_sync_run r WHERE r.status IN ('complete','failed','superseded') AND r.created_at < NOW()-INTERVAL '90 days' AND ${unreferenced}`;
  });
}
