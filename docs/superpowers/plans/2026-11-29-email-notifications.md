# Notifications and editable email templates implementation plan

> For agentic workers: use superpowers:executing-plans, implement inline with one final independent review.

Goal: operational alerts to ops@ruostack.com, reliable existing account/billing emails, an admin inbox and editable per-type templates with reset.
Architecture: private notification/event outbox, protected delivery payloads, immutable default template registry plus versioned overrides, guarded admin routes and UI. Existing audit events provide durable business triggers; migrations seed historical signup inbox entries without historical email sends. Resend remains the sender; provider Auth mail uses a verified send-email hook.
Tech stack: Prisma/Postgres, Fastify, React, Resend HTTP API.
Spec: docs/superpowers/specs/2026-11-29-email-notifications-design.md.

## Review focus
Crash between event commit and delivery; duplicate provider acceptance; unsafe template substitutions; auth tokens in logs/previews; archived/removed recipients; tenant and admin-role access; retries beyond token/provider-idempotency lifetime; old-event flood; per-event recipient/template correctness.

- [ ] Templates: failing rendering/reset/validation tests; implement typed defaults, variable contracts, safe HTML/plaintext rendering, optimistic override saves and audits.
- [ ] Durable events/delivery: migrations with RLS and atomic audit trigger; queue signing/encryption, bounded retry, idempotency, explicit expiry, safe delivery logs; test rollback/concurrency/retries.
- [ ] Event wiring: account signup/admin onboard/invitations, access, billing/wallet, orders/claims, operational failures; route recipients correctly; preserve legacy externally owned receipts and auth flows; test each event classifier.
- [ ] Admin UI/API: inbox/read count, template editor/preview/save/reset, delivery history/retry/config status; role gates; tests.
- [ ] Auth delivery bridge: validate signed Supabase hook; map protected action tokens to editable auth templates; test invalid signatures and expiry; configure externally if project access permits.
- [ ] Verify all suites/builds; independent review and fixes; backup/migrate/deploy/push; test to ops only, no historical mail; record externally gated configuration explicitly.
