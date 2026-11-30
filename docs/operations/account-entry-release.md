# Invitation password setup and customer magic links — 2026-11-29

Implementation: 33c4725 and 5329ee1. Deployed to both production portals; no schema migration required.

## User flows

- Admin Users → Create admin sends a one-use **Create password** link, valid for 22 hours. The invitee chooses a password of at least 12 characters, then signs in and completes required MFA.
- For existing active admins who have not completed onboarding, use **Resend invite** in Admin Users. This invalidates earlier setup credentials and unfinished enrollment, then queues the new link. No automatic bulk reinvitation was sent. Old queued temporary-password emails are suppressed.
- Customer self-signup still asks for a password. New signups now confirm their email before first login. Existing customers keep their current credentials.
- Customer team invitations open an email confirmation page, then **Create your password**. Recovery links open the new-password form.
- Every customer can choose **Email me a sign-in link** on the login page. Existing accounts only; this action does not create an account. Password login remains available.
- Customer email links require **Continue** before their one-use credential is verified. Mail-scanner GET requests cannot consume new links. Password setup is bound to the verified account and denied if another account signs in.
- Expired/consumed links show a route to request another password link. Admin setup links must be resent by a super-admin.

## Configuration and verification

Supabase previously used `http://localhost:3000` and an empty redirect allowlist. Site URL now points to `https://app.ruostack.io`; exact production root, login, reset, create-password and email-link paths are allowlisted. The existing signed Resend email hook remains enabled. Private rollback copy: `/tmp/ruostack-coa-predeploy-backup/account-entry-urls-before.json`.

- Workspace tests passed: API 408 offline tests; admin UI 22; customer UI 33; package suites passed.
- All 310 database integration tests passed across 55 files.
- Workspace typechecks and builds passed.
- Real Chromium with intercepted Auth endpoints verified explicit confirmation, cross-tab account changes, failed callbacks retaining another session, and completion of legacy invitation password setup. No real account or email was created for these tests.
- Live public screens verified in Chromium: customer magic-link option, invitation confirmation landing, admin password setup. No live form was submitted.
- Both production health endpoints returned HTTP 200. Invalid admin invitation acceptance returned HTTP 400.
- Independent review found four important issues; all fixed with regression coverage. None deferred.

## Decisions and recovery

The admin invitation service reuses the existing token table with domain-separated hashes; future reset features must retain that separation. New customer signups require email confirmation now that delivery works; mail receipt is therefore required before first login, while existing accounts remain unchanged.

Signup cleanup retries only the identity created by that request. If provider deletion still fails after three attempts, an audit event `brand.signup_cleanup_failed`, sanitized server log, and HTTP 503 support reference identify the account needing reconciliation. Do not delete an established account during reconciliation; confirm the referenced newly-created identity has no committed brand membership first.

The change preserves template overrides. Invitation templates still require the secure action URL; admin invitations no longer require or contain a temporary password. Existing already-sent messages cannot be rewritten: resend unfinished admin invitations and request a new customer link when needed.
