# Email notifications release — 2026-11-29

Implementation commits: 8550941 and d61b863. Provider: Resend. Sender and operational recipient: ops@ruostack.com. Production migrations 00–45 applied; API and both portals built and deployed.

## Available behavior

Customer signup and backend account creation/onboarding alerts, customer welcomes, admin/team invitations, access changes, membership/wallet changes, shipment/order action alerts, claim updates, store sync/connection incidents, and Supabase authentication/security mail use individually editable templates. Super-admins can preview, save, restore defaults, inspect deliveries and retry eligible failures from Notifications & Email. Other admins see an inbox filtered by their existing resource permissions.

Events and encrypted immutable messages are durable. Resend retries use stable idempotency keys and bounded lifetimes. Membership-dependent deliveries verify current access and recipient email before sending. Provider acceptance clears encrypted message content. API logs and delivery endpoints omit credentials and bodies. Signed Auth requests reject tampering and duplicate webhook IDs do not create duplicate mail. Credential delivery deadlines are capped by the configured provider token lifetime.

## Verification

- Workspace tests passed; API 406 offline tests, admin UI 21 tests.
- Full disposable database integration suite: 304/304 across 53 files.
- Workspace typechecks, production builds and deployment environment tests passed.
- Final migrations 00–45 replayed into a fresh database; notification/Auth integration tests 10/10 passed on that exact schema.
- Independent review identified three critical and four important findings; all addressed, no deferred findings.
- Private predeploy database archive preserved at `/tmp/ruostack-coa-predeploy-backup/public-before-email-20261129.dump`, 1,066,665 bytes; catalog verified. Previous COA archive preserved.
- Initial deployment was stopped before publishing/reload because review fixes had not yet been committed. Migrations 41–43 had applied. Applied checksums were preserved; migration 45 locks audit writes and reconciles possible signup capture gaps. The complete reviewed deployment then passed.
- Production seed: seven historical signup events, zero historical email deliveries. No customer account or test order was created.
- Public health HTTP 200, unauthenticated notification API HTTP 401, unsigned enabled Auth hook HTTP 401, signed controlled hook request HTTP 200.
- Controlled ops-only reauthentication test clearly marked TEST ONLY was accepted by Resend on attempt one; delivery ID `707d9c71-41cb-403d-8abb-d63f5c2c6c6b`. Inbox receipt is not confirmed.
- Supabase management API confirmed Send Email Hook enabled and all seven security-notification flags enabled; provider OTP lifetime 3600 seconds.

## Decisions and recovery

- Authoritative database triggers close post-commit event gaps; tradeoff is database coupling.
- Restore original retains a versioned default-content row to prevent stale-editor overwrites; tradeoff is one retained row per customized type.
- Catalog-wide failures without an identifiable brand notify operations only; customer follow-up goes through operations.
- Templates accept plain text and safe generated HTML; tradeoff is limited formatting.
- Migration start defines email cutover. Older signup events remain inbox-only; recent events accumulated during a later pause send within their lifetime on resume.
- Direct anon/authenticated audit access is denied; supported audit access is through authorized APIs. Undocumented direct clients must migrate to those APIs.

To pause application sending, set `EMAIL_NOTIFICATIONS_ENABLED=false` and reload the API. Because the enabled Auth hook depends on it, first restore the prior Supabase email-hook configuration or configure a verified alternative sender; otherwise authentication emails will fail closed. Private pre-activation hook/notification settings are stored in `auth-email-config-before.json` beside the backup. Do not publish that file or the hook secret.

A failed event can be retried for 22 hours after creation. Failed email deliveries can be retried only inside their original expiration/idempotency window. Credential mail expires sooner. Expired invitations/recovery requests must be regenerated through their normal account workflow. Check Resend for inbox delivery/bounce status; accepted is not delivered.
