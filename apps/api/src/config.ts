import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

// Load the monorepo-root .env regardless of cwd (works from src via tsx and from
// dist). Skipped under tests, where env is set explicitly in test/setup.ts.
// `override:false` (dotenv default) means real exported vars always win.
if (process.env.NODE_ENV !== 'test') {
  loadDotenv({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../..', '.env') });
}

/**
 * All secrets via env, validated with zod at boot. The app REFUSES TO START if
 * any required var is missing (critical invariant #6). The service-role key is
 * server-only and never reaches a frontend.
 */
export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // Prisma ↔ Supabase Postgres (used by Prisma; presence validated here).
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().min(1),

  // Supabase (server).
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_ANON_KEY: z.string().min(1),
  // Optional HS256 legacy secret — only needed if the project signs JWTs
  // symmetrically. Modern projects verify via JWKS (no secret required).
  SUPABASE_JWT_SECRET: z.string().optional(),

  // Admin realm (option a) — kept OUT of the customer pool.
  JWT_ADMIN_SECRET: z.string().min(32, 'JWT_ADMIN_SECRET must be ≥32 chars'),
  JWT_ADMIN_ACCESS_TTL: z.coerce.number().int().positive().default(900),
  JWT_ADMIN_REFRESH_TTL: z.coerce.number().int().positive().default(2_592_000),
  // base64 of exactly 32 bytes (AES-256-GCM key for AdminUser.mfa_secret at rest).
  MFA_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'MFA_ENCRYPTION_KEY must be base64 of 32 bytes'),
  // Separate AES-256-GCM key for store REST credentials (BrandStoreConnection
  // consumer_key/secret) at rest. Kept distinct from MFA_ENCRYPTION_KEY so a
  // compromise of one secret category can't decrypt the other.
  STORE_CREDS_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'STORE_CREDS_KEY must be base64 of 32 bytes'),

  // Stripe (behind PaymentsAdapter only). Per-tier price ids are no longer
  // config: `plan_price` (seeded once via `pnpm seed:plans --pro <id>
  // --volume <id>`, see apps/api/src/scripts/seed-plans.ts) is the only
  // source of truth for what each paid tier charges.
  STRIPE_SECRET_KEY: z.string().min(1),
  STRIPE_WEBHOOK_SECRET: z.string().min(1),

  // Shipping / rates. Origin = RUOStack's fulfillment warehouse (ship-from).
  WAREHOUSE_NAME: z.string().default('RUOStack Fulfillment'),
  WAREHOUSE_FROM_STREET: z.string().default('123 Warehouse Way'),
  WAREHOUSE_FROM_CITY: z.string().default('Los Angeles'),
  WAREHOUSE_FROM_ZIP: z.string().default('90001'),
  WAREHOUSE_FROM_STATE: z.string().default('CA'),
  WAREHOUSE_PHONE: z.string().default('5555550100'),
  // ShipStation (optional — falls back to the computed rater if absent).
  SHIPSTATION_V2_API_KEY: z.string().optional(),
  SHIPSTATION_API_KEY: z.string().optional(),
  SHIPSTATION_API_SECRET: z.string().optional(),
  // Carrier codes to rate against (comma-sep); if absent, all configured carriers.
  SHIPSTATION_CARRIER_CODES: z.string().optional(),
  // ShipStation Custom Store (fulfillment). ShipStation polls our export endpoint
  // and POSTs shipnotify, authenticating with HTTP Basic using these credentials.
  // When unset, the custom-store endpoint refuses all requests (401).
  SHIPSTATION_STORE_USER: z.string().optional(),
  SHIPSTATION_STORE_PASS: z.string().optional(),
  // Default true so dev/verification never buys real postage. Set false for prod.
  SHIPSTATION_TEST_LABELS: z
    .string()
    .default('true')
    .transform((v) => v !== 'false'),
  // Pick-&-pack fee (cents) — RUOStack's hidden margin baked into every live rate
  // (global default; per-brand override lives in BrandShippingConfig). Default $2.50.
  SHIPPING_PICKPACK_FEE_CENTS: z.coerce.number().int().min(0).default(250),
  // Dimensional-weight divisor (cubic inches per pound) for billable weight.
  // Carrier standard is 166 for domestic.
  SHIPPING_DIM_DIVISOR: z.coerce.number().int().positive().default(166),
  // Usable fraction of a box's inner volume (packing can't reach 100%). Box-fit
  // compares item volume against innerVolume × this factor. Default 0.85.
  SHIPPING_BOX_FILL_FACTOR: z.coerce.number().min(0.1).max(1).default(0.85),
  // Carrier-rate cache TTL (seconds) — short, so checkout never hammers the rater.
  RATE_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  // plan-registry.ts cache TTL (seconds). The API runs as a single PM2 fork
  // (ecosystem.config.cjs:41-46, instances: 1, exec_mode: 'fork'), so
  // explicit invalidatePlanRegistry() calls from admin plan writes are exact
  // today — every request hits the same process. This TTL is the safety net
  // for if that topology ever changes (multiple forks/instances), not the
  // primary invalidation path.
  PLAN_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  // RateQuote validity (seconds) — covers checkout → order-import; reserve uses it.
  RATE_QUOTE_TTL_SECONDS: z.coerce.number().int().positive().default(1800),
  // How often the API sweeps expired RateQuote rows. Default hourly.
  RATE_QUOTE_CLEANUP_INTERVAL_SECONDS: z.coerce.number().int().positive().default(3600),
  // How often the reconciliation worker runs (retry stuck webhooks + drift scan).
  RECONCILE_INTERVAL_SECONDS: z.coerce.number().int().positive().default(900),
  // Dunning: days a membership stays past-due (Pro features retained) before the
  // worker suspends it; and how often the worker sweeps.
  DUNNING_GRACE_DAYS: z.coerce.number().int().min(0).default(7),
  DUNNING_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().positive().default(3600),

  // Email (EmailAdapter). Covers admin invites/resets + dunning notices; brand
  // auth mail (confirm/reset) is sent by Supabase Auth, not this seam. When
  // RESEND_API_KEY is unset the API falls back to the console adapter — fine in
  // dev, loudly warned about in production (see clients.ts).
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('RUOStack <ops@ruostack.com>'),
  EMAIL_NOTIFICATIONS_ENABLED: z.enum(['true','false']).default('false').transform(v=>v==='true'),
  OPS_NOTIFICATION_EMAIL: z.string().email().default('ops@ruostack.com'),
  BRAND_PORTAL_URL: z.string().url().default('https://app.ruostack.io'),
  ADMIN_PORTAL_URL: z.string().url().default('https://backend.ruostack.io'),
  AUTH_EMAIL_TOKEN_TTL_SECONDS: z.coerce.number().int().min(30).max(86400).default(3600),
  AUTH_EMAIL_HOOK_SECRET: z.string().optional(),

  // Publicly reachable base URL of this API (no trailing slash), used to build
  // webhook delivery URLs registered on external services (WooCommerce, etc.).
  // When unset, webhook auto-registration is skipped and the URL is surfaced for
  // manual setup — dev (private Tailscale IP) verifies by simulating webhooks.
  PUBLIC_API_BASE_URL: z.string().url().optional(),

  // API.
  API_PORT: z.coerce.number().int().positive().default(3901),
  API_HOST: z.string().default('0.0.0.0'),
  CORS_ORIGINS: z.string().default('http://localhost:3902,http://localhost:3903'),
  // How Fastify derives req.ip from X-Forwarded-For. NEVER trust-all: with a
  // trust-all setting the leftmost (client-supplied) XFF entry wins, so a client
  // can spoof req.ip — defeating the per-IP login/MFA rate limit and poisoning
  // the append-only audit log. Set this to the number of proxy hops in front of
  // the API (nginx alone → 1; a load balancer + nginx → 2), or a comma-separated
  // list of trusted proxy IPs/CIDRs. Default 1 (a single nginx hop).
  TRUST_PROXY: z.string().default('1'),

  // Bootstrap (seed:superadmin).
  // Normalised like every other address (see EmailSchema in @ruostack/shared):
  // the seeded row is looked up byte-exact at login.
  SEED_SUPERADMIN_EMAIL: z.string().trim().toLowerCase().email().optional(),
  SEED_SUPERADMIN_PASSWORD: z.string().min(8).optional(),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  corsOrigins: string[];
  /** Fastify `trustProxy`: a hop count (number) or a trusted-proxy IP/CIDR list. */
  trustProxy: number | string;
};

/**
 * Parse TRUST_PROXY into a Fastify `trustProxy` value. A bare non-negative
 * integer is a hop count; anything else is a trusted-proxy IP/CIDR list handed
 * to Fastify verbatim. Never returns the trust-all `true`, which would let a
 * client spoof req.ip via X-Forwarded-For.
 */
export function parseTrustProxy(raw: string): number | string {
  const v = raw.trim();
  return /^\d+$/.test(v) ? Number(v) : v;
}

let _config: AppConfig | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (_config) return _config;
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    // Refuse to start with a clear, actionable message.
    throw new Error(`Invalid/missing environment configuration:\n${issues}`);
  }
  _config = {
    ...parsed.data,
    corsOrigins: parsed.data.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: parseTrustProxy(parsed.data.TRUST_PROXY),
  };
  return _config;
}
