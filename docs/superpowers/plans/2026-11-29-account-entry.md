# Account entry implementation plan

> Use superpowers:executing-plans inline, followed by one independent final review.

Goal: usable password setup from invites and optional customer magic-link sign-in.
Architecture: reuse admin one-time token storage and Supabase session flows; retain existing MFA and durable email delivery.
Spec: docs/superpowers/specs/2026-11-29-account-entry-design.md.

## Review focus
- Replayed/expired/reissued setup tokens and concurrent account suspension or onboarding.
- Email scanners following GET links; credential leakage into URLs/logs/audits/templates.
- Invite/recovery callbacks competing with session initialization and portal navigation.
- Supabase signup compensation, confirmation recipient identity, redirects, and magic-link accidental signup.
- Existing custom templates and pending invites after cutover; no automatic customer email replay.

- [ ] Admin setup: regression tests for absent acceptance endpoint, single-use/expiry/reissue/account state; create invitation service and API, setup screen and resend UI. Validate MFA still required.
- [ ] Customer entry: red tests for invite/recovery destination, session readiness/errors, password confirmation, existing-only magic links; implement screens/callback handling and provider redirect options. Verify signup confirmation atomic queue and compensation.
- [ ] Run focused DB/UI tests, full offline suite/typechecks/builds and relevant auth DB regressions. Independent review; fix important findings with regression tests.
- [ ] Commit, deploy and push under standing authorization. Verify live paths/provider redirects, preserve existing user files, document how to resend earlier invitations.
