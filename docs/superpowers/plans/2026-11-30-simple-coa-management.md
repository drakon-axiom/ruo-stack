# Simplified COA attachment and quantity coverage implementation plan

> For agentic workers: Use `superpowers:executing-plans` to implement this plan task by task. Complete focused regression tests and reviewable commits before advancing. Preserve shipped-order evidence throughout migration.

**Status:** Implemented, independently reviewed and deployed. Code release `966c6f5`; migrations49–51 applied. See `docs/coa-coverage-operations.md`.
**Date:** 2026-11-30
**Goal:** An authorized admin attaches a PDF, enters covered quantity, and saves the product; validation, publication and batch association happen behind that single action.
**Architecture:** ShipStation owns physical stock. Certificate coverage describes portions of that stock, independently of evidence identifying which physical lot shipped. Reuse existing COA storage, immutable revisions, public links, audits and writeback infrastructure.
**Tech stack:** TypeScript, Fastify, Prisma/PostgreSQL, existing object storage and React portals.
**Spec:** The decisions, behavior and interfaces in this document are the implementation specification.
**Dependency:** [ShipStation inventory synchronization](2026-11-30-shipstation-inventory-sync.md) supplies quantities, units, inventory versions and exception infrastructure. Implement it first.

## Confirmed decisions and defaults

- ShipStation Fulfillment Center is the physical inventory authority.
- Units are product-specific: single, kit, capsule, bottle, or another confirmed selling unit. Coverage uses the same unit as the product's inventory and ordering; do not multiply a kit by its contents.
- Inventory sync is every 15 minutes plus manual sync; the companion plan proposes a configurable 45-minute stale threshold.
- **Missing or partial COA coverage does not block sales.** Existing explicit recalls, quarantine and strict traceability restrictions remain in force.
- **Never guess which batch was consumed** when only aggregate stock changes are known.
- Customers see **available-to-order quantity**. Certificate coverage is labelled separately and is not falsely presented as unreserved stock.
- Routine publication needs no separate approval step: saving a published product records the authorized admin's publication action. This does not assert an independent laboratory review.

## Current behavior and boundaries

Today ProductCoas and ProductLots require separate upload/review/publication/receipt/release/tracking actions. Catalog COA visibility additionally depends on strict lot tracking, released lots and available balances. This makes simple product attachment unnecessarily difficult.

Reuse existing document/revision storage, public routes, history, outbox and order-specific download authorization. Separate catalog coverage from strict warehouse traceability rather than enabling that heavier workflow when someone attaches a PDF.

Never rewrite historical shipment assignments, amendment chains, public IDs, original PDFs, or existing lot evidence. Existing strict-tracking products retain their restrictions unless a separately reviewed migration explicitly changes them.

## Admin and customer experience

Routine product editor:

```text
Inventory: 500 kits on hand | Available to order: 500 | Synced 2 minutes ago

COAs
Report A.pdf       Covers [200] kits       [Preview] [Remove]
Report B.pdf       Covers [300] kits       [Preview] [Remove]

500 of 500 kits covered
[Attach COA]

[Save product]
```

The normal flow is **attach PDF -> enter covered quantity -> Save product**. No separate Finalize, Approve review, Publish, Receive into quarantine, Release, or Enable tracking steps.

Report title/number, laboratory, test date, physical lot code and expiry sit in optional expandable details. Do not require the admin to retype PDF information merely to make it downloadable. Keep withdrawal, historical corrections, and strict physical-lot controls under Advanced / History.

Research Peptides:

```text
Available to order: 500 kits
COAs (2)
Report A - covers 200 kits     View | Download
Report B - covers 300 kits     View | Download
```

Show coverage, not a claim that all covered units are free of reservations. Order-specific PDFs remain on the order and require actual shipment evidence.

## Global constraints and review focus

- Saving coverage never receives, increments, or adjusts physical inventory in ShipStation or the portal inventory snapshot.
- Missing COAs do not introduce a sales block.
- An internal generated batch reference is not a manufacturer-verified lot number.
- Unknown batch depletion is not inferred as FIFO or proportional depletion.
- Draft/unvalidated uploads are never public; filenames and metadata are untrusted text.
- Review specifically: concurrent saves versus inventory updates, ambiguous storage/DB outcomes, unknown multi-batch depletion, old strict lot workflows, and historical PDF/withdrawal behavior.

## Task 1 — Coverage model and compatibility

- [x] Add a certificate coverage batch: product, immutable COA revision, covered/remaining quantity, generated internal reference, optional physical lot code and expiry, active/exhausted/withdrawn/needs-reconciliation state, inventory baseline/version, optimistic edit version, and optional existing physical-lot link.
- [x] Add audited coverage movements with idempotency identities for adjustments and known depletion. Keep history rather than overwriting evidence.
- [x] Reuse CoaDocument/CoaRevision; make laboratory/test-date metadata optional for the simplified flow and update every serializer, public page, admin/customer display and filter accordingly. Preserve existing populated values.
- [x] Default display title to filename. Do not manufacture a laboratory report number, lab name, test date, or physical lot code.
- [x] Represent the automatically created record as a coverage batch/internal lot. Only explicitly supplied or warehouse-evidenced physical lot identity can support a shipment-specific assertion.
- [x] Do not enable strict lot tracking on attachment. Link existing structured lots into coverage without copying their balances into a second independent stock authority.
- [x] Add compatibility tests for existing reports, nullable metadata, strict products, old public IDs, shipped allocations, amendments and cross-product boundaries.

**Deliverable:** Product coverage can exist independently of strict physical-lot fulfillment without losing historical records.

## Task 2 — Staged uploads and one product-save operation

Add an upload/save-intent API and aggregate catalog save for product fields plus COA changes. Support both creating a draft product and editing an existing product; staged uploads may belong to an authorized save intent before a product exists.

Save input carries an idempotency key, product/edit version, inventory snapshot version, staged upload IDs or existing same-product revision IDs, coverage quantities and optional metadata. Return saved product, effective coverage summary and downstream delivery state.

- [x] Validate permissions, product/save-intent ownership, file type/size/content, quantities, revision ownership and edit versions server-side. Do not trust storage keys supplied by the browser.
- [x] Stage/verify the PDF and create an immutable final object before the database commit. Keep existing 10 MiB limit, hashes and PDF content checks; invalid files cannot reach publication.
- [x] In one coordinated database transaction lock product/coverage, validate the inventory baseline, and commit product fields, document/revision records, coverage batches, audit events and outbox jobs.
- [x] For a published product, record the admin's approval/publication action and expose the validated report after commit. For a draft product, keep the report nonpublic and automatically publish it with the later product publication action.
- [x] Preserve staged retry identity after network/storage failures. Same key with same request replays the result; same key with different content returns a conflict. Duplicate clicks cannot create duplicate batches or increase coverage twice.
- [x] Handle storage/database non-atomicity explicitly: check references before removing an object after an ambiguous commit, and clean only confirmed unreferenced abandoned staging objects.
- [x] Failed saves preserve the prior published state and editable inputs. Show field-specific errors and a retry action; do not claim a partial product save succeeded.
- [x] Test new/existing products, failed validation, rollback, storage outage, lost responses, upload expiry, repeated clicks, conflicting edits and unauthorized save-intent reuse.

**Deliverable:** A single successful Save makes an attached report visible on a published product without separate lifecycle actions.

## Task 3 — Quantity rules and reconciliation

- [x] Require positive whole quantities in the product's confirmed selling unit. Total active coverage cannot exceed the latest reconciled on-hand balance. Coverage quantities describe distinct stock portions; overlapping multiple reports on the same units is out of scope.
- [x] Permit partial coverage and show covered/uncovered counts. It does not block sales.
- [x] Reject stale inventory/edit versions with a refresh/conflict response; retain the entered form rather than silently changing its quantities. If inventory is unavailable, permit staging the upload but not publishing an unsupported quantitative coverage assertion.
- [x] Deduplicate identical same-product PDF content where appropriate. Reusing a revision does not implicitly add quantity; quantity changes remain explicit and audited.
- [x] Coordinate saves and inventory changes under product locking/versioning so concurrent uploads cannot both consume the same uncovered capacity.
- [x] Integrate only known, idempotent physical-lot shipment evidence with batch depletion. Never subtract both a coverage movement and the same existing physical-lot movement twice.
- [x] Preserve existing verified commitments: edits cannot reduce a batch below its committed quantity or alter shipped evidence.

Stock-change rules:

| Event | Required behavior |
| --- | --- |
| Physical stock increases | New units are uncovered; do not enlarge old coverage automatically |
| Confirmed batch-specific shipment | Decrease the evidenced batch once |
| Aggregate decrease, single possible batch with unambiguous evidence | Audited reconciliation of that batch |
| Aggregate decrease, multiple possible batches or uncertain evidence | Flag coverage for reconciliation; never assume FIFO/proportional consumption |
| Return | Do not reassign the old COA without evidence of batch identity |
| Replacement report | New revision covers remaining stock; earlier shipment records keep their original evidence |
| Withdrawal or expiry | Remove from current usable coverage and retain status/history notices |

- [x] Keep valid published PDFs accessible when quantities are uncertain. Suppress unsupported per-batch counts and display **COA quantities are being reconciled**.
- [x] Add one repair screen comparing source on-hand with coverage rows. Allow corrected remaining quantities, exhausted-batch archival and new coverage in one save with a reason. An acknowledgment cannot clear an unresolved balance discrepancy.
- [x] Test 500 units split 200/300, partial coverage, over-coverage, concurrent saves, incoming stock, source decreases, returns, ambiguous batches, replacements, withdrawals and duplicate shipment evidence.

**Deliverable:** Coverage stays explainable without changing actual stock or pretending to know a physical batch.

## Task 4 — Customer catalog and historical access

Extend the existing customer catalog response with inventory freshness/availability, coverage state/uncovered quantity, current reports, nullable quantity claims, view/download routes, optional metadata and selling-unit labels. Keep private storage identifiers out of customer DTOs.

- [x] Remove the strict lot-tracking prerequisite for displaying a newly attached catalog COA. Existing strict traceability restrictions still govern their own fulfillment paths.
- [x] Distinguish messages: **COA not yet available**, **Some inventory is awaiting COA coverage**, **COA quantities are being reconciled**, and **Out of stock**.
- [x] Display both reports for the 200/300 example. Deduplicate a report covering multiple batches and show a breakdown only when supported by current evidence.
- [x] Keep current/recent product reports accessible during temporary out-of-stock periods; exhausted reports move to history. Stock availability and PDF availability are different states.
- [x] Never label catalog coverage as proof of which report accompanied a shipment. Preserve tenant-scoped order downloads, exact historical revisions, amendment history and withdrawal notices.
- [x] Update public product certificate pages and storefront COA metadata to use the same coverage projection, without overwriting merchant descriptions.
- [x] Test catalog visibility without strict tracking, optional metadata, stale/uncertain quantities, zero stock, duplicate report aggregation, historical orders and withdrawn PDFs.

**Deliverable:** Customers find the PDFs on the Research Peptides item line without understanding the internal lot workflow.

## Task 5 — Editor UX, security, failures and operations

- [x] Implement attach/select existing PDF, quantity fields, optional details, preview, progress, per-file retry, unsaved-change protection and one Save product action. Preserve inputs on conflicts and errors.
- [x] Keep advanced/history controls for withdrawals, strict lots and corrections; removing an unsaved row is different from withdrawing a previously published report.
- [x] Make layouts responsive and keyboard accessible with meaningful labels, focus management and non-color-only status indicators. Show unit labels beside every quantity.
- [x] Enforce existing catalog write roles for publication/withdrawal. Validate same-product revision associations server-side, escape metadata, and never fetch arbitrary legacy URLs automatically.
- [x] Preserve private storage, short-lived scoped uploads/downloads, immutable final objects, PDF-only checks and isolated PDF delivery. Draft/abandoned uploads cannot be accessed through public routes.
- [x] Revalidate publication/withdrawal when serving certificate routes. Preserve historical withdrawal notices and existing signed-URL lifetime behavior; do not promise instantaneous invalidation of an already issued URL.
- [x] Audit aggregate save, publication, coverage changes, withdrawal and reconciliation with actor/reason/version.
- [x] Reuse durable writeback for storefront updates. Show **Saved; storefront update pending** when portal save succeeds but downstream delivery fails; do not undo the saved certificate.
- [x] Reuse the inventory exception workbench for coverage drift and existing notification outbox for actionable operational alerts, with deduplication. Missing COAs do not generate repeated customer emails or block orders.
- [x] Browser-test one-save success, multi-PDF coverage, conflict/retry, mobile/keyboard flows and customer view/download. Test role/tenant isolation, cross-product attachment attempts, malformed files and escaped filenames.

## Rollout and acceptance

- [x] Complete the inventory plan and verify warehouse/unit/snapshot behavior first.
- [x] Back up production and validate the archive before additive coverage/metadata migrations.
- [x] Deploy compatible readers/response fields before enabling the new editor. Update all consumers that previously assumed laboratory/test date are always populated.
- [x] Backfill existing structured lot/COA links into coverage without duplicating quantities. Produce a reconciliation report for mismatches, missing PDFs and legacy IDs/URLs; do not invent evidence from an opaque legacy reference.
- [x] Verify one isolated 500-unit pilot with 200/300 reports, plus customer browser view/download navigation. Production uses actual reports; no synthetic laboratory evidence was published.
- [x] Verify a stock increase becomes uncovered and an ambiguous multi-batch decrease flags quantities without hiding valid PDFs or guessing consumption.
- [x] Run unit/integration suites, type checks, builds and browser tests; review concurrency, upload cleanup, authorization and historical compatibility.
- [x] Verify protected/public routes, production UI, downstream job statuses and existing order documents before expanding.
- [x] Document operator repair steps and retain advanced controls during transition. Do not send real customer messages during verification.

Rollback hides the new editor while preserving documents, batches, history and compatibility readers. It must not delete uploaded PDFs, revert shipped allocations, or change ShipStation inventory.

## Acceptance summary

An admin can attach Report A for 200 selling units and Report B for 300 selling units to a product with 500 on hand, save once, and see both downloadable on the customer product line. No manual receive/release/tracking steps are required. ShipStation stock remains 500. Missing coverage does not block sales. Historical shipments remain unchanged, and uncertain future depletion is explicitly reconciled instead of guessed.

Release evidence: API799/799, admin26/26, brand36/36, browser3/3, type checks and builds pass. Production: local/public health200, protected coverage401, both portal boot checks200 with no runtime errors, one existing physical lot linked without duplicating balances, public product certificate page200, zero failed certificate writebacks. Private backup and reconciliation report retained outside git.
