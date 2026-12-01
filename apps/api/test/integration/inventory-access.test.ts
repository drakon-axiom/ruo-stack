import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { buildApp } from '../../src/app.ts';
import { signAdminAccessToken } from '../../src/auth/admin-jwt.ts';
import { inventoryException } from '../../src/services/inventory/sync.ts';
const db = getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS !== '1')(
  'inventory authorization and notifications',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>, ops: string, support: string;
    beforeAll(async () => {
      app = await buildApp();
      await app.ready();
      async function token(role: 'operations' | 'support') {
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
  },
);
