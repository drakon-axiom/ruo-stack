import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { buildApp } from '../../src/app.ts';
import { signAdminAccessToken } from '../../src/auth/admin-jwt.ts';
import { lotFixture } from '../helpers/lot-fixture.ts';
import { inventoryException } from '../../src/services/inventory/sync.ts';
const db = getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS !== '1')(
  'inventory authorization and notifications',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>,
      ops: string,
      support: string,
      superAdmin: string;
    beforeAll(async () => {
      app = await buildApp();
      await app.ready();
      async function token(role: 'operations' | 'support' | 'super_admin') {
        const a = await db.adminUser.create({
          data: {
            email: randomUUID() + '@test.local',
            fullName: 'Test',
            role,
            passwordHash: 'test',
            status: 'active',
            mfaEnabled: true,
          },
        });
        const s = await db.adminSession.create({
          data: {
            adminUserId: a.id,
            refreshTokenHash: randomUUID(),
            expiresAt: new Date(Date.now() + 3600000),
          },
        });
        return signAdminAccessToken({ sub: a.id, role, sid: s.id });
      }
      ops = await token('operations');
      support = await token('support');
      superAdmin = await token('super_admin');
    });
    afterAll(async () => {
      await app.close();
      await db.$disconnect();
    });
    it('requires auth and restricts writes and connection settings', async () => {
      expect(
        (await app.inject({ url: '/api/admin/inventory' })).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            url: '/api/admin/inventory',
            headers: { authorization: 'Bearer ' + support },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            url: '/api/admin/inventory/sync',
            method: 'POST',
            headers: { authorization: 'Bearer ' + support },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            url: '/api/admin/inventory/settings',
            method: 'POST',
            headers: { authorization: 'Bearer ' + ops },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    });
    it('creates one operational notification per incident opening', async () => {
      const key = 'test:' + randomUUID();
      await db.$transaction((tx) =>
        inventoryException(tx, key, 'stale', 'Inventory stale'),
      );
      await db.$transaction((tx) =>
        inventoryException(tx, key, 'stale', 'Inventory stale'),
      );
      const row = await db.inventoryException.findUniqueOrThrow({
        where: { key },
      });
      expect(
        await db.notificationEvent.count({
          where: { targetId: row.id, action: 'inventory.attention' },
        }),
      ).toBe(1);
    });
    it('keeps private inventory tables inaccessible to Data API roles', async () => {
      const result = await db.$queryRaw<
        { ok: boolean }[]
      >`SELECT NOT has_table_privilege('authenticated','inventory_mapping','SELECT') AND relrowsecurity AS ok FROM pg_class WHERE oid='inventory_mapping'::regclass`;
      expect(result[0]?.ok).toBe(true);
    });
    it('pauses locally when no provider credential is available', async () => {
      const cfg = await db.inventoryConnection.upsert({
        where: { id: 'shipstation' },
        create: { enabled: true, warehouseIds: ['se-249391'] },
        update: { enabled: true, warehouseIds: ['se-249391'] },
      });
      const r = await app.inject({
        url: '/api/admin/inventory/settings',
        method: 'POST',
        headers: { authorization: 'Bearer ' + superAdmin },
        payload: {
          version: cfg.version,
          enabled: false,
          warehouseIds: cfg.warehouseIds,
          remoteStoreId: cfg.remoteStoreId,
        },
      });
      expect(r.statusCode).toBe(200);
      expect(
        (
          await db.inventoryConnection.findUniqueOrThrow({
            where: { id: 'shipstation' },
          })
        ).enabled,
      ).toBe(false);
    });
    it('invalidates unit approval and pauses an active mapping on correction', async () => {
      const f = await lotFixture();
      await db.catalogProduct.update({
        where: { id: f.p.id },
        data: { lotTracking: false },
      });
      await db.inventoryMapping.create({
        data: {
          productId: f.p.id,
          externalProductId: randomUUID(),
          externalSku: f.p.canonicalSku,
          enabled: true,
          unitConfirmed: true,
          onHand: 10,
          available: 10,
          observedAt: new Date(),
        },
      });
      const r = await app.inject({
        url: '/api/admin/inventory/mappings/' + f.p.id,
        method: 'POST',
        headers: { authorization: 'Bearer ' + ops },
        payload: {
          version: 0,
          unitLabel: 'kit',
          reason: 'Correct selling unit',
        },
      });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({
        enabled: true,
        paused: true,
        unitConfirmed: false,
      });
    });
    it('requires a settlement store identity before activation', async () => {
      const f = await lotFixture();
      await db.catalogProduct.update({
        where: { id: f.p.id },
        data: { lotTracking: false },
      });
      await db.inventoryConnection.update({
        where: { id: 'shipstation' },
        data: { enabled: true, remoteStoreId: null },
      });
      await db.inventoryMapping.create({
        data: {
          productId: f.p.id,
          externalProductId: randomUUID(),
          externalSku: f.p.canonicalSku,
          unitConfirmed: true,
          onHand: 10,
          available: 10,
          observedAt: new Date(),
          snapshotId: randomUUID(),
        },
      });
      const r = await app.inject({
        url: '/api/admin/inventory/mappings/' + f.p.id,
        method: 'POST',
        headers: { authorization: 'Bearer ' + ops },
        payload: {
          version: 0,
          activate: true,
          reason: 'Opening reconciliation verified',
        },
      });
      expect(r.statusCode).toBe(409);
    });

    it('ships a managed order after funds become sufficient', async () => {
      const f = await lotFixture();
      await db.catalogProduct.update({
        where: { id: f.p.id },
        data: { lotTracking: false },
      });
      await db.inventoryConnection.update({
        where: { id: 'shipstation' },
        data: { enabled: true },
      });
      await db.inventoryMapping.create({
        data: {
          productId: f.p.id,
          externalProductId: randomUUID(),
          externalSku: f.p.canonicalSku,
          enabled: true,
          unitConfirmed: true,
          onHand: 10,
          available: 10,
          observedAt: new Date(),
        },
      });
      const o = await f.order(1);
      await db.order.update({
        where: { id: o.id },
        data: { blocker: 'awaiting_funds' },
      });
      const r = await app.inject({
        url: '/api/admin/orders/' + o.id + '/ship',
        method: 'POST',
        headers: { authorization: 'Bearer ' + ops },
        payload: { tracking_number: 'TEST-TRACKING' },
      });
      expect(r.statusCode).toBe(200);
      expect(
        (await db.order.findUniqueOrThrow({ where: { id: o.id } })).status,
      ).toBe('shipped');
    });
  },
);
