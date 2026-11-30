import {queueAdminInvitation} from '../services/admin-invitations.ts';
import {loadConfig} from '../config.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AdminCreateSchema,
  AdminRolePatchSchema,
  AdminStatusPatchSchema,
  AuditQuerySchema,
  AUDIT_ACTIONS,
} from '@ruostack/shared';
import { getClients } from '../clients.ts';
import { writeAudit } from '../audit.ts';
import { requireAdmin } from '../middleware/guards.ts';
import { Conflict, NotFound } from '../errors.ts';
import { hashPassword, randomToken } from '../crypto.ts';

/**
 * Admin Users & Roles (super_admin only) + the AuditLog viewer — the artifact
 * that proves the audit spine works end-to-end. All mutations are audited.
 * Role grants and admin suspension are super_admin-only via the role-gate matrix
 * (role_grants / admin_users surfaces); an `operations` admin gets 403.
 */
export async function adminUsersRoutes(app: FastifyInstance): Promise<void> {
  const { prisma } = getClients();

  function publicAdmin(a: {
    id: string;
    email: string;
    fullName: string;
    role: string;
    status: string;
    mfaEnabled: boolean;
    lastLoginAt: Date | null;
    createdAt: Date;
  }) {
    return {
      id: a.id,
      email: a.email,
      full_name: a.fullName,
      role: a.role,
      status: a.status,
      mfa_enabled: a.mfaEnabled,
      last_login_at: a.lastLoginAt,
      created_at: a.createdAt,
    };
  }

  // List admins — super_admin only (admin_users surface).
  app.get('/api/admin/admins', { preHandler: requireAdmin('admin_users', 'view') }, async () => {
    const admins = await prisma.adminUser.findMany({ orderBy: { createdAt: 'asc' } });
    return { admins: admins.map(publicAdmin) };
  });

  // Create admin with an unknowable initial password; email one-use setup link.
  app.post('/api/admin/admins', { preHandler: requireAdmin('admin_users', 'write') }, async (req, reply) => {
    const body = AdminCreateSchema.parse(req.body);
    const dup = await prisma.adminUser.findUnique({ where: { email: body.email } });
    if (dup) throw Conflict('email_taken', 'An admin with that email already exists');

    const initialPassword = randomToken(12);
    const created = await prisma.$transaction(async (tx) => {
      const a = await tx.adminUser.create({
        data: {
          email: body.email,
          fullName: body.full_name,
          role: body.role,
          passwordHash: await hashPassword(initialPassword),
          createdBy: req.admin!.adminUserId,
        },
      });
      await writeAudit(tx, {
        actorType: 'admin',
        actorId: req.admin!.adminUserId,
        action: AUDIT_ACTIONS.adminCreated,
        targetType: 'admin_user',
        targetId: a.id,
        after: { email: a.email, role: a.role },
        ip: req.ip,
      });
      await queueAdminInvitation(tx,a);
      return a;
    });

    return reply.code(201).send({ ...publicAdmin(created), email_queued: true });
  });

  app.post('/api/admin/admins/:id/invite', {preHandler:requireAdmin('admin_users','write'),config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params);
    await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM admin_user WHERE id=${id}::uuid FOR UPDATE`;
      const admin=await tx.adminUser.findUnique({where:{id}});
      if(!admin)throw NotFound('Admin not found');
      if(admin.status!=='active'||admin.mfaEnabled||admin.lastLoginAt)throw Conflict('invite_not_pending','Only active admins who have not completed onboarding can be invited');
      await queueAdminInvitation(tx,admin);
      await writeAudit(tx,{actorType:'admin',actorId:req.admin!.adminUserId,action:'admin.invitation_resent',targetType:'admin_user',targetId:id,ip:req.ip});
    });
    return {email_queued:true};
  });

  // Grant/revoke role — super_admin only (role_grants surface).
  app.patch('/api/admin/admins/:id/role', { preHandler: requireAdmin('role_grants', 'write') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { role } = AdminRolePatchSchema.parse(req.body);
    const existing = await prisma.adminUser.findUnique({ where: { id } });
    if (!existing) throw NotFound('Admin not found');
    if (existing.role === role) return publicAdmin(existing);

    const updated = await prisma.$transaction(async (tx) => {
      const a = await tx.adminUser.update({ where: { id }, data: { role } });
      await writeAudit(tx, {
        actorType: 'admin',
        actorId: req.admin!.adminUserId,
        action: AUDIT_ACTIONS.roleGranted,
        targetType: 'admin_user',
        targetId: id,
        before: { role: existing.role },
        after: { role: a.role },
        ip: req.ip,
      });
      return a;
    });
    return publicAdmin(updated);
  });

  // Suspend/activate — super_admin only (admin_users surface). Suspend REVOKES
  // the admin's active sessions immediately (critical invariant #7).
  app.patch('/api/admin/admins/:id/status', { preHandler: requireAdmin('admin_users', 'write') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { status, reason } = AdminStatusPatchSchema.parse(req.body);
    const existing = await prisma.adminUser.findUnique({ where: { id } });
    if (!existing) throw NotFound('Admin not found');

    const updated = await prisma.$transaction(async (tx) => {
      const a = await tx.adminUser.update({ where: { id }, data: { status } });
      if (status === 'suspended') {
        await tx.adminSession.updateMany({
          where: { adminUserId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await writeAudit(tx, {
        actorType: 'admin',
        actorId: req.admin!.adminUserId,
        action: status === 'suspended' ? AUDIT_ACTIONS.adminSuspended : AUDIT_ACTIONS.adminActivated,
        targetType: 'admin_user',
        targetId: id,
        before: { status: existing.status },
        after: { status: a.status },
        reason,
        ip: req.ip,
      });
      return a;
    });
    return publicAdmin(updated);
  });

  // AuditLog viewer — filterable; any admin role may view (audit_log surface).
  app.get('/api/admin/audit-log', { preHandler: requireAdmin('audit_log', 'view') }, async (req) => {
    const q = AuditQuerySchema.parse(req.query);
    const where = {
      NOT: { action: { startsWith: 'notify.' } },
      ...(q.actor_type ? { actorType: q.actor_type } : {}),
      ...(q.actor_id ? { actorId: q.actor_id } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.target_type ? { targetType: q.target_type } : {}),
      ...(q.target_id ? { targetId: q.target_id } : {}),
      ...(q.from || q.to
        ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } }
        : {}),
    };
    const rows = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return { entries: page, next_cursor: hasMore ? page[page.length - 1]?.id : null };
  });
}
