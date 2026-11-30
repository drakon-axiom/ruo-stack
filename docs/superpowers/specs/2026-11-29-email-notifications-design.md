# Account notifications and editable email templates

Status: proposed implementation scope following user authorization for signup email/admin alerts, recipient ops@ruostack.com, backend-user coverage, and saved editable templates with reset-to-original.

## Intent

Make new accounts visible immediately and deliver operational/account emails reliably. Customer means a RUOStack brand account (and its invited staff); backend users are invited admin accounts, not a new public admin-signup endpoint. Store shoppers remain under each merchant's WooCommerce email system.

## Approach

Use a durable application notification/outbox service plus an admin inbox. Retain the existing email adapter boundary; configure the chosen delivery provider. This avoids fragile inline sends and keeps template editing inside RUOStack. Merely configuring the existing email key would not add missing events or reliable retries; relying solely on email would not provide an unread/reviewable signup record.

## Event and recipient matrix

| Event | Email destination | Admin inbox |
| --- | --- | --- |
| New customer/brand signup | ops@ruostack.com; separate welcome to customer | Yes |
| Backend admin created/invited | ops@ruostack.com; separate invitation to invitee | Yes |
| Backend admin completes first MFA enrollment | ops@ruostack.com | Yes |
| Customer staff invitation | Invitee; owner confirmation | Account activity |
| Password recovery, email verification/change | Affected user via existing Auth controls | No secret links in inbox |
| Account suspension/reactivation, role changes | Affected account/user; operational alert where appropriate | Yes, restricted by role |
| Membership payment failed, grace period expired, recovery | Account owner | Billing activity |
| Wallet deposit/manual adjustment | Account owner | Financial activity |
| Order blocked/action required, shipped/cancelled | Brand account owner | Operational exceptions |
| Claim opened, resolved | Owner and responsible operations recipient | Claims activity |
| Store delivery/connection failure, shipment traceability exception | ops@ruostack.com; affected owner when actionable | Yes |

Reuse existing payment/store receipts where those systems already deliver the same customer message. Do not send duplicate shopper emails from RUOStack. Routine catalog edits, background polling, and successful token refreshes are not email events. Each supported event gets its own named template; recipient routing is not editable through template placeholders.

## Template manager

Admin → Notifications & Email: Inbox, Templates, Delivery log, Delivery settings/status.

Templates list each type, audience, built-in/custom status and last edit. Editor includes subject, message content, allowed placeholders, sample-data preview, Save, and Restore original. Store overrides separately from immutable built-in originals; resetting removes the override and restores the exact original. Validate placeholders and retain mandatory action links for invitation/recovery types. Safe formatted HTML and plain-text alternative; no executable template expressions or scripts. Audit saves/resets; optimistic version checking prevents overwriting another editor's changes. Super-admin edits sender/routing/security templates; ordinary admin read access follows existing event permissions.

## Reliability and security

Record notifications only for committed events. Queue delivery durably with stable event/recipient keys, bounded retries, timeout, concurrency protection and a visible failed state. Never report console logging as production delivery. Do not fail an account signup because its notification provider is temporarily unavailable. Protect sensitive invitation/recovery material from logs, inboxes and delivery previews, and expire queued auth messages before their links expire. Preserve existing anti-enumeration and MFA behavior.

Admin read/unread state is per admin. Existing signup audit records are available for catch-up review; historical welcome/security/billing emails are not automatically replayed. Bootstrap email cutover explicitly so deployments do not flood existing customers.

## Provider-managed authentication mail

Customer password resets and invite reissues currently use Supabase Auth. Include these in the template system through its supported Send Email Hook or an explicitly managed provider-template synchronization, preserving token generation, redirect validation, and security checks. Do not claim these templates are controlled by RUOStack until that integration is configured and tested.

Reference: https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook

## Acceptance and rollout

1. All event types have an explicit owner, template, destination and duplicate-suppression key.
2. Test signup rollback, duplicate events, concurrent workers, retry recovery, unavailable provider, template escaping/validation/reset, RBAC, and existing invitation/MFA/password-recovery flows.
3. Deploy additive storage and application changes with real sending disabled until sender configuration is verified.
4. Validate a synthetic alert to ops@ruostack.com and inspect delivery result; do not bulk-send historical events.
5. Enable future operational/account mail and verify signup alerts and inbox entry end to end.

Chosen delivery service: Resend. Operational recipient: ops@ruostack.com. Sending domain: ruostack.com.

External setup still needed: securely configured sending credentials; verified From address/domain; Supabase Auth delivery configuration/access for provider-owned mail. Never request API keys or mailbox passwords in chat.

## Builder-check resolutions

All inbox activity in the table means the admin inbox, not a new customer inbox. Super-admins alone edit all templates and delivery settings; other roles view only events allowed by the existing resource permissions. Inbox read receipts remain per-admin.

Application business event, notification record and delivery outbox entries must commit in the same transaction. External Auth events use verified webhooks with persisted event identities. Stable event/recipient keys prevent duplicate jobs; use provider idempotency for retry after ambiguous acceptance. Where a provider cannot guarantee idempotency, delivery remains at-least-once and the UI/runbook must state the possible duplicate rather than claiming exactly-once mail.

Concrete type identifiers and triggers:
- `customer_signup_ops`: committed brand.signup → ops; `customer_welcome`: same event → new owner.
- `admin_created_ops`: committed admin.created → ops; `admin_invitation`: same event → new admin, with protected enrollment material.
- `admin_onboarded_ops`: first successful MFA activation → ops, once per admin.
- `customer_staff_invitation`: newly created/reissued pending invitation → invited staff; `customer_staff_invited_owner`: new invitation → brand owner. No alert on successful ordinary logins/token refreshes.
- `auth_recovery`, `auth_confirmation`, `auth_email_change`, `auth_invitation`, `auth_magic_link`, `auth_reauthentication`: provider-generated action → provider-selected affected user. Mandatory link/OTP placeholders retained. These are a release gate, not cosmetic editor entries, until the Auth integration passes.
- `admin_role_changed`, `admin_suspended`, `admin_reactivated`: actual change → affected admin and separate ops copy, excluding unchanged submissions.
- `customer_role_changed`, `customer_access_removed`, `customer_access_restored`: actual staff/account change → affected user/account owner; ops for account-level suspension/reactivation.
- `payment_failed`, `membership_expired`, `membership_recovered`: transition into past_due/expired or paid recovery → owner; ops inbox billing event.
- `wallet_deposit`, `wallet_adjusted`: committed ledger event → owner; finance-permitted inbox event. Coordinate with Stripe receipt configuration to avoid two equivalent receipts.
- `order_action_required`: transition into a blocking state → owner and ops; `order_shipped`, `order_cancelled`: actual transition → owner. WooCommerce retains shopper mail ownership; RUOStack recipients are its brand accounts.
- `claim_opened`: newly committed claim → owner and ops; `claim_resolved`: committed resolution → owner and ops.
- `store_delivery_failed`, `store_connection_failed`, `shipment_traceability_exception`: newly actionable or terminal failure → ops and affected owner; rate-limit repeated occurrences by resource and incident identity. Do not email every worker retry.

Tests must cover each type's trigger, exact recipients, template selection, RBAC visibility, repeat/no-op behavior, and required placeholders. Provider delivery, Auth hooks/template routing, and verified sender remain explicit rollout gates.
