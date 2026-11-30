# HTML email template editor implementation plan

> Use superpowers:executing-plans inline, with one independent final review.

Goal: editable persisted HTML with accurate isolated preview, matching Research Cabal's source-editor interaction.
Spec: docs/superpowers/specs/2026-11-29-html-email-editor-design.md.

## Review focus
- Placeholder injection in HTML text, attributes, CSS, URLs, comments, and required auth actions.
- Legacy plain overrides and queued payloads, save/reset/version behavior, migration rollback compatibility.
- Preview isolation from parent credentials, active content, external resource requests and navigation.
- Preview matching delivery and plaintext fallback after source edits.
- Shared audience messaging, malformed HTML, empty content, and error handling.

- [x] Rendering: failing HTML/template security tests, allowlisted sanitize/render and plain fallback.
- [x] Persistence/API: nullable migration, backward-compatible inputs, save/preview/reset with required-action validation; DB tests and generation.
- [x] Editor: HTML source, variable shortcuts, formatted/plain preview and width controls; UI regression checks.
- [x] Full relevant suites/typecheck/build, browser preview isolation, independent review and fix pass.
- [x] Backup production, commit/migrate/deploy/push with existing authorization; verify release and document boundaries.

Completed: workspace tests (API 415), typechecks, builds, 311 database integration tests, and browser checks passed. Migration 46 deployed after verified private backup. Public health checks passed and deployed editor chunk matched the build; unauthenticated template API returned 401. Independent review issues fixed; none deferred.
