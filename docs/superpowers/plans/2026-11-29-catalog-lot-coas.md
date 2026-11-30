# Research Peptides Lot COAs Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement task-by-task.

**Goal:** View/download all published reports for available inventory directly from each Research Peptides row.
**Architecture:** Batch projection in authenticated catalog API; small expandable row component; existing public PDF access boundary.
**Tech Stack:** Prisma, Fastify, React, Vitest.
**Spec:** docs/superpowers/specs/2026-11-29-catalog-lot-coas-design.md

## Constraints and review focus
No schema changes or real inventory edits. Preserve catalog pricing. Exclude expired, held, reserved-only, private and withdrawn reports. Group identical revisions, never report numbers alone. Avoid per-product queries. Untracked inventory cannot claim reliable quantities. Reuse download route so withdrawal still blocks future links.

- [x] API: Add failing DB projection tests for 200/300 split, grouped lots/reservations, eligibility/privacy and exception holds. Implement batched certificate projection and shared DTO; attach to catalog response. Verify tests.
- [x] UI: Add failing Research Peptides rendering tests for multiple reports, exact links, lot quantities and empty state. Add expandable component without changing price edits. Verify tests/typechecks/build.
- [x] Review full change, fix findings, commit/deploy/push under standing authorization. Verify production assets, auth and health. Document no real COAs/lots created.
