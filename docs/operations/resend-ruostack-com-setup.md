# Resend setup for ruostack.com

Chosen provider: Resend. Operational notification recipient: ops@ruostack.com.
Suggested From identity: RUOStack <ops@ruostack.com>.

1. Confirm ops@ruostack.com exists as a working Hostinger mailbox or alias and receives mail. Public DNS checked 2026-11-29: incoming mail uses mx1.hostinger.com / mx2.hostinger.com; authoritative nameservers are lunar.dns-parking.com / solar.dns-parking.com. Existing DMARC is v=DMARC1; p=none.
2. Resend Dashboard → Domains → Add domain → ruostack.com. Use sending; leave receiving disabled so Hostinger continues receiving mail.
3. In the authoritative DNS manager, add the EXACT record types, names, values, and MX priorities shown by Resend. New domains may use CNAMEs instead of older TXT/MX sending records. Do not copy generic example keys. Preserve the root Hostinger MX records and existing DMARC. Avoid duplicating the domain suffix if the DNS editor appends it.
4. Run verification in Resend and wait for the domain's sending records to be verified.
5. Resend → API Keys: create RUOStack Production, Sending access, restricted to ruostack.com. Save the key securely; do not paste it in chat or commit it.
6. In the server's private /apps/prod/ruo-stack/.env, set RESEND_API_KEY to the new secret and EMAIL_FROM="RUOStack <ops@ruostack.com>". Do not create VITE_ variables for either secret. Do not publish the key in source control. Application restart and a controlled delivery test are required after configuration.

Activated 2026-11-29. `EMAIL_NOTIFICATIONS_ENABLED=true`, `OPS_NOTIFICATION_EMAIL=ops@ruostack.com`, and `EMAIL_FROM="RUOStack <ops@ruostack.com>"` are configured privately. The signed Supabase Send Email Hook is enabled at `https://backend.ruostack.io/api/hooks/auth-email`; all seven supported security-notification flags are enabled. `AUTH_EMAIL_TOKEN_TTL_SECONDS=3600` matches the verified provider setting. Update it if Supabase OTP lifetime changes.

Use Admin → Notifications & Email for the inbox, per-type template editing/preview/save/Restore original, and delivery history/retries. Templates and delivery administration require super-admin access; inbox events follow existing resource permissions. “Accepted” records provider acceptance, not confirmed inbox delivery. Historical signup records are inbox-only.

Resend handles outgoing mail. Hostinger continues receiving mail for ops@ruostack.com. See [release verification](email-notifications-release.md) for validation, recovery and design decisions.

References:
- https://resend.com/docs/add-a-domain
- https://resend.com/docs/knowledge-base/how-do-i-avoid-conflicting-with-my-mx-records
- https://resend.com/docs/api-reference/api-keys/create-api-key
