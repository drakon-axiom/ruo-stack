import { coverageSummaries } from '../services/coa-coverage.ts';
import { applyInventoryAvailability } from '../services/inventory/availability.ts';
import { customerEmailLink } from '../services/email-notifications/customer-link.ts';
import { queueEmail } from '../services/email-notifications/delivery.ts';
import { loadConfig } from '../config.ts';
import { catalogLotCoas } from '../services/catalog-coas.ts';
import { applyLotAvailability } from '../services/lot-inventory.ts';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  AUDIT_ACTIONS,
  BrandProfilePatchSchema,
  BrandRetailSchema,
  BrandSignupSchema,
  EmailSchema,
  wholesaleFieldFor,
} from '@ruostack/shared';
import { getClients } from '../clients.ts';
import { writeAudit } from '../audit.ts';
import { requireBrand, requireBrandSurface } from '../middleware/guards.ts';
import { effectivePlan } from '../services/subscription.ts';
import { completeOnboarding } from '../services/onboarding.ts';
import { BadRequest, Conflict, NotFound, HttpError } from '../errors.ts';

const NAME_LOCK_DAYS = 7;
const NAME_LOCK_MS = NAME_LOCK_DAYS * 24 * 60 * 60 * 1000;

/** Human-friendly, collision-resistant referral code (e.g. RUO-7F3K9Q). */
function makeReferralCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
  const bytes = randomBytes(6);
  let code = '';
  for (const b of bytes) code += alphabet[b % alphabet.length];
  return `RUO-${code}`;
}

export async function brandRoutes(app: FastifyInstance): Promise<void> {
  const { prisma, supabaseAdmin } = getClients();

  // ── Signup: atomic Brand + owner BrandMember + BrandUserRole + auth.users ──
  // Critical invariant: a forced failure leaves NO orphan rows (compensating
  // delete of the auth user if the DB transaction fails).
  app.post(
    '/api/brand/signup',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = BrandSignupSchema.parse(req.body);

      // Email ownership is confirmed before password or magic-link sign-in.
      const created = await supabaseAdmin.auth.admin.createUser({
        email: body.email,
        password: body.password,
        email_confirm: false,
        user_metadata: { full_name: body.full_name },
      });
      if (created.error || !created.data.user) {
        // Most commonly a duplicate email.
        throw Conflict(
          'email_taken',
          created.error?.message ?? 'Could not create user',
        );
      }
      const userId = created.data.user.id;

      // 2. Atomically create the brand-side records, or roll back + delete the user.
      try {
        const cfg = loadConfig();
        const confirmation = await supabaseAdmin.auth.admin.generateLink({
          type: 'signup',
          email: body.email,
          password: body.password,
          options: { redirectTo: `${cfg.BRAND_PORTAL_URL}/login` },
        });
        if (
          confirmation.error ||
          confirmation.data.user?.id !== userId ||
          !confirmation.data.properties?.hashed_token
        )
          throw BadRequest(
            'confirmation_failed',
            'Could not prepare your confirmation email. Please try again.',
          );
        const brand = await prisma.$transaction(async (tx) => {
          const b = await tx.brand.create({
            data: {
              brandName: body.brand_name,
              referralCode: makeReferralCode(),
              referredBy: body.ref ?? null,
            },
          });
          await tx.userProfile.create({
            data: { id: userId, fullName: body.full_name },
          });
          await tx.brandMember.create({
            data: { brandId: b.id, userId, role: 'owner', status: 'active' },
          });
          await tx.brandUserRole.create({
            data: { userId, brandId: b.id, realm: 'brand' },
          });
          await writeAudit(tx, {
            actorType: 'brand',
            actorId: userId,
            action: AUDIT_ACTIONS.brandSignup,
            targetType: 'brand',
            targetId: b.id,
            after: { brand_name: b.brandName, referred_by: b.referredBy },
            ip: req.ip,
          });
          await queueEmail(tx, {
            key: `signup-confirmation:${userId}`,
            type: 'auth_confirmation',
            to: body.email,
            recipientGuard: { brandId: b.id, userId, role: 'owner' },
            values: {
              name: body.full_name,
              account: body.brand_name,
              details:
                'Confirm your email using the link below, then sign in with the password you chose or request a sign-in link.',
              action_url: customerEmailLink(
                cfg.BRAND_PORTAL_URL,
                'signup',
                confirmation.data.properties.hashed_token,
              ),
            },
            expiresAt: new Date(
              Date.now() +
                Math.min(1800, cfg.AUTH_EMAIL_TOKEN_TTL_SECONDS) * 1000,
            ),
          });
          return b;
        });

        return reply
          .code(201)
          .send({
            brand_id: brand.id,
            user_id: userId,
            referral_code: brand.referralCode,
            email_confirmation_required: true,
          });
      } catch (err) {
        // Compensating action: remove the orphaned auth user so signup is all-or-nothing.
        let removed = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const result = await supabaseAdmin.auth.admin.deleteUser(userId);
            if (!result.error) {
              removed = true;
              break;
            }
          } catch {
            /* Retry only the identity created by this request. */
          }
          if (attempt < 2)
            await new Promise((resolve) =>
              setTimeout(resolve, 100 * (attempt + 1)),
            );
        }
        if (!removed) {
          await writeAudit(prisma, {
            actorType: 'system',
            actorId: null,
            action: 'brand.signup_cleanup_failed',
            targetType: 'auth_user',
            targetId: userId,
            reason:
              'Signup could not complete and Auth identity cleanup failed; reconcile before retrying',
            ip: req.ip,
          }).catch(() => undefined);
          req.log.error(
            { authUserId: userId },
            'Signup cleanup failed; reconcile this Auth identity before retrying',
          );
          throw new HttpError(
            503,
            'signup_reconciliation_required',
            `Account setup could not finish. Contact support with reference ${userId}.`,
          );
        }
        throw err;
      }
    },
  );

  // ── Me: profile + brand + membership ──────────────────────────────────────
  app.get('/api/brand/me', { preHandler: requireBrand }, async (req) => {
    const { userId, brandId } = req.brand!;
    const [profile, brand, membership] = await Promise.all([
      prisma.userProfile.findUnique({ where: { id: userId } }),
      prisma.brand.findUnique({ where: { id: brandId } }),
      prisma.brandMember.findUnique({
        where: { brandId_userId: { brandId, userId } },
      }),
    ]);
    if (!profile || !brand || !membership) throw NotFound('Account not found');

    return {
      profile: {
        id: profile.id,
        full_name: profile.fullName,
        name_last_changed_at: profile.nameLastChangedAt,
        name_editable:
          !profile.nameLastChangedAt ||
          Date.now() - profile.nameLastChangedAt.getTime() >= NAME_LOCK_MS,
        onboarding_completed_at: profile.onboardingCompletedAt,
      },
      brand: {
        id: brand.id,
        brand_name: brand.brandName,
        website: brand.website,
        sales_channel: brand.salesChannel,
        logo_url: brand.logoUrl,
        primary_color: brand.primaryColor,
        accent_color: brand.accentColor,
        subscription_status: brand.subscriptionStatus,
        member_since: brand.memberSince,
        referral_code: brand.referralCode,
      },
      membership: { role: membership.role, status: membership.status },
    };
  });

  // ── First-run welcome tour ────────────────────────────────────────────────
  // requireBrand, not requireBrandSurface: onboarding state is per-USER, so a
  // staff member must be able to dismiss their own tour. The surface gate exists
  // to separate owner from staff on brand-wide resources, which this is not.
  app.post(
    '/api/brand/onboarding/complete',
    { preHandler: requireBrand },
    async (req) => {
      const at = await completeOnboarding(prisma, req.brand!.userId);
      return { onboarding_completed_at: at };
    },
  );

  // ── Patch profile (7-day name lock; audited as a sensitive brand action) ──
  app.patch(
    '/api/brand/profile',
    { preHandler: requireBrandSurface('profile') },
    async (req) => {
      const { userId, brandId } = req.brand!;
      const body = BrandProfilePatchSchema.parse(req.body);

      const profile = await prisma.userProfile.findUnique({
        where: { id: userId },
      });
      const brand = await prisma.brand.findUnique({ where: { id: brandId } });
      if (!profile || !brand) throw NotFound('Account not found');

      const before = {
        full_name: profile.fullName,
        brand_name: brand.brandName,
        website: brand.website,
        sales_channel: brand.salesChannel,
      };

      // Enforce "name editable once / 7 days" — server-side authority.
      let nameLastChangedAt = profile.nameLastChangedAt;
      if (body.full_name !== undefined && body.full_name !== profile.fullName) {
        const locked =
          profile.nameLastChangedAt &&
          Date.now() - profile.nameLastChangedAt.getTime() < NAME_LOCK_MS;
        if (locked) {
          throw BadRequest(
            'name_locked',
            `Name can only be changed once every ${NAME_LOCK_DAYS} days`,
          );
        }
        nameLastChangedAt = new Date();
      }

      await prisma.$transaction(async (tx) => {
        if (body.full_name !== undefined) {
          await tx.userProfile.update({
            where: { id: userId },
            data: { fullName: body.full_name, nameLastChangedAt },
          });
        }
        const brandData: Record<string, unknown> = {};
        if (body.brand_name !== undefined)
          brandData.brandName = body.brand_name;
        if (body.website !== undefined)
          brandData.website = body.website || null;
        if (body.sales_channel !== undefined)
          brandData.salesChannel = body.sales_channel;
        if (Object.keys(brandData).length > 0) {
          await tx.brand.update({ where: { id: brandId }, data: brandData });
        }
        await writeAudit(tx, {
          actorType: 'brand',
          actorId: userId,
          action: AUDIT_ACTIONS.brandProfileUpdated,
          targetType: 'brand',
          targetId: brandId,
          before,
          after: {
            full_name: body.full_name ?? before.full_name,
            brand_name: body.brand_name ?? before.brand_name,
            website: body.website ?? before.website,
            sales_channel: body.sales_channel ?? before.sales_channel,
          },
          ip: req.ip,
        });
      });

      return { ok: true };
    },
  );

  // ── Change login email (audited) ──────────────────────────────────────────
  // Done server-side (not client → supabase.auth.updateUser) so the change lands
  // in the append-only AuditLog. Mirrors signup's posture: the email is updated
  // immediately via the admin API (no transactional SMTP is configured for a
  // confirmation round-trip). Switch to email_confirm:false once SMTP is wired.
  app.patch(
    '/api/brand/account/email',
    {
      preHandler: requireBrand,
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (req) => {
      const { userId, brandId } = req.brand!;
      const { email } = z.object({ email: EmailSchema }).parse(req.body);

      const current = await supabaseAdmin.auth.admin.getUserById(userId);
      const before = current.data.user?.email ?? null;
      if (before && before.toLowerCase() === email.toLowerCase()) {
        throw BadRequest('same_email', 'That is already your login email');
      }

      const updated = await supabaseAdmin.auth.admin.updateUserById(userId, {
        email,
        email_confirm: true,
      });
      if (updated.error) throw Conflict('email_taken', updated.error.message);

      await writeAudit(prisma, {
        actorType: 'brand',
        actorId: userId,
        action: AUDIT_ACTIONS.brandEmailChanged,
        targetType: 'brand',
        targetId: brandId,
        before: { email: before },
        after: { email },
        ip: req.ip,
      });

      return { email };
    },
  );

  // ── Read-only catalog projection (published products only) ────────────────
  // The brand catalog is a READ PROJECTION of CatalogProduct, never independently
  // written. Every tier gets wholesale pricing — the *rate* is the brand's tier
  // (Starter/Pro/Volume). Retail is the brand's own override, defaulting to the
  // operator's suggested retail.
  app.get('/api/brand/catalog', { preHandler: requireBrand }, async (req) => {
    const { brandId } = req.brand!;
    const sub = await prisma.subscriptionState.findUnique({
      where: { brandId },
      select: { plan: true, status: true, currentPeriodEnd: true },
    });
    const plan = effectivePlan(sub);
    const wf = wholesaleFieldFor(plan); // 'wholesaleStarter' | 'wholesalePro' | 'wholesaleVolume'

    const [products, brandPrices] = await Promise.all([
      prisma.catalogProduct.findMany({
        where: { isPublished: true, archived: false },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          canonicalSku: true,
          name: true,
          compound: true,
          dose: true,
          unit: true,
          descriptionTemplate: true,
          wholesaleStarter: true,
          wholesalePro: true,
          wholesaleVolume: true,
          suggestedRetail: true,
          status: true,
          images: true,
          coaId: true,
          lotTracking: true,
          sellingUnit: true,
          unitContents: true,
        },
      }),
      prisma.brandProductPrice.findMany({
        where: { brandId },
        select: { productId: true, retailCents: true },
      }),
    ]);
    const retailMap = new Map(
      brandPrices.map((b) => [b.productId, b.retailCents]),
    );
    const availableProducts = await applyInventoryAvailability(
      prisma,
      await applyLotAvailability(prisma, products),
    );
    const lotCoas = await catalogLotCoas(prisma, availableProducts);
    const coverage = await coverageSummaries(
      prisma,
      availableProducts.map((p) => p.id),
    );

    return {
      plan,
      products: availableProducts.map((p) => ({
        lotCoas: lotCoas.get(p.id) ?? [],
        coverage: coverage.get(p.id),
        sellingUnit: p.sellingUnit,
        unitContents: p.unitContents,
        inventory: p.inventory
          ? {
              availableToOrder: p.inventory.availableToOrder,
              state: p.inventory.state,
              observedAt: p.inventory.observedAt,
            }
          : undefined,
        id: p.id,
        canonicalSku: p.canonicalSku,
        name: p.name,
        compound: p.compound,
        dose: p.dose,
        unit: p.unit,
        descriptionTemplate: p.descriptionTemplate,
        status: p.status,
        images: p.images,
        coaId: p.coaId,
        wholesale_cents: p[wf], // the brand's tier rate
        suggested_retail_cents: p.suggestedRetail,
        retail_cents: retailMap.get(p.id) ?? p.suggestedRetail, // brand override or suggestion
        retail_is_custom: retailMap.has(p.id),
      })),
    };
  });

  // ── Brand sets its own retail price for a product (overrides suggestion) ───
  app.patch(
    '/api/brand/catalog/:id/retail',
    { preHandler: requireBrandSurface('catalog_pricing') },
    async (req) => {
      const { brandId } = req.brand!;
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      const { retail_cents } = BrandRetailSchema.parse(req.body);
      const product = await prisma.catalogProduct.findFirst({
        where: { id, isPublished: true, archived: false },
        select: { id: true },
      });
      if (!product) throw NotFound('Product not found');
      await prisma.brandProductPrice.upsert({
        where: { brandId_productId: { brandId, productId: id } },
        create: { brandId, productId: id, retailCents: retail_cents },
        update: { retailCents: retail_cents },
      });
      return { ok: true };
    },
  );
}
