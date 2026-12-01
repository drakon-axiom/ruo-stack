# ShipStation SKU import and inventory synchronization implementation plan

> For agentic workers: Use `superpowers:executing-plans` to implement this plan task by task. Complete focused regression tests and reviewable commits before advancing. Do not activate production inventory enforcement until the validation gates below pass.

**Status:** Implemented in preview mode; independent review fixes and release verification completed. Product activation remains gated on SKU/unit mapping and the controlled allocation pilot. See `docs/operations/shipstation-inventory.md` and the dated migration report.
**Date:** 2026-11-30
**Goal:** Import or link exact ShipStation SKUs, synchronize actual quantities automatically and manually, display available-to-order stock, and enforce availability throughout portal ordering.
**Architecture:** ShipStation owns physical inventory. RUOStack stores validated snapshots, external SKU mappings, and local order reservations. One availability service feeds catalog displays, ordering, fulfillment, and storefront availability.
**Tech stack:** TypeScript, Fastify, Prisma/PostgreSQL, React, existing worker ownership, audit, notification, and outbox patterns.
**Spec:** The decisions, behavior, and interfaces in this document are the implementation specification.
**Companion:** [Simplified COA management](2026-11-30-simple-coa-management.md). Implement inventory first.

## Confirmed decisions and defaults

| Item | Decision |
| --- | --- |
| Source of truth | ShipStation; this integration reads inventory and does not write stock adjustments upstream |
| Warehouse | **Fulfillment Center**, observed inventory warehouse ID `se-249391`; revalidate ID/name before activation |
| Selling units | Product-specific: single, kit, capsule, bottle, and other units |
| Automatic synchronization | **Every 15 minutes**, with manual all/selected/single-item sync |
| Customer display | **Available-to-order quantity** |
| Missing COA | Does **not** block sales |
| Ambiguous batch depletion | Never guess which COA batch was consumed |
| Stale threshold | **45 minutes**, an assistant-proposed operational default; configurable and recorded in settings |
| Reserved inventory plans | Commercial tier guarantees are out of scope; do not implement the older unapproved Volume-tier proposal |

The user specified mixed selling units. Store an explicit unit label and contents-per-selling-unit description; do not infer them from SKU text. For this release, one portal order unit must represent one ShipStation inventory unit. A kit may contain multiple vials, but ordering one kit deducts one kit, not its vial count. Incompatible unit mappings and component-driven bundles require reconciliation before activation; automatic conversion and bundle component inventory are out of scope.

## Grounding and integration constraints

Read-only checks on 2026-11-29 confirmed the existing single-key v2 connection can access products, inventory warehouses, inventory, and shipments. No ShipStation records were modified. Eight warehouses exist; only Fulfillment Center is approved. Product import and inventory reads do not require a new v1 API credential.

Research Cabal's `ShipStationProductImport.tsx` is a read-only interaction reference: search, select, import exact SKUs as inactive drafts, then complete pricing. Reuse the behavior, not its schema or direct browser-to-database import boundary. Its inventory checks are not a complete synchronization system.

Current RUOStack integration points include catalog lifecycle/stock hooks, custom-store export and shipnotify, manual orders, store intake, order edits, claims/reships, and lot inventory. Quantity enforcement must cover all of them. Current direct order creation checks publication/archive status but does not enforce quantitative stock.

Provider reference:
- [Inventory levels](https://docs.shipstation.com/manage-inventory-levels): on-hand and available are distinct. Actual observed responses may omit `allocated`.
- [Shipments and products API](https://docs.shipstation.com/apis/openapi/shipments): use documented v2 identities and pagination; `/v2/orders` is not the matching read endpoint.
- [Legacy identifier/status mapping](https://docs.shipstation.com/orders/legacy-migration): v2 pending status does not distinguish all v1 hold/payment states.
- [Rate limits](https://docs.shipstation.com/rate-limits): honor Retry-After and coordinate provider request budgets.

## Global constraints and review focus

- Server-side credentials only; never return raw provider objects, costs, addresses, or internal notes to catalog clients.
- Never change canonical SKUs on published products, silently normalize case, auto-suffix SKUs, or overwrite pricing during import.
- Never turn a failed, malformed, partial, or missing response into confirmed zero stock.
- Never treat `exportedAt` as proof of remote import or allocation.
- Preserve wallet accounting, original order identities, historical outbound SKUs, shipped COAs, and existing strict traceability restrictions.
- Physical inventory is changed in ShipStation. Portal reservations and COA coverage are not new physical stock.
- Review specifically: allocation/snapshot ordering, duplicate and partial shipments, worker lease loss, unit mismatches, and activation with existing open orders.

## Admin and customer experience

Catalog Manager gains **Import from ShipStation**, **Sync inventory**, inventory filters, and a compact sync summary. Put detailed jobs and repair actions on an **Inventory** screen rather than filling the catalog with job diagnostics.

Each product shows external SKU, selling unit, on-hand, provider available, unreflected portal commitments, available-to-order quantity, last successful sync, and current/syncing/stale/unmapped/needs-attention state. ShipStation quantities are read-only. Actions: **Sync this item**, **Open ShipStation**, **Resolve issue**. Keep a separate **Pause sales** control; sync must not reverse an intentional pause, unpublish, or archive.

Import flow: search SKU/name, select up to 50 products across pages, preview Create draft / Link existing / Already linked / Needs review, apply, and show per-item results with links to finish product setup. Preserve selection during pagination and retry; show case conflicts and invalid units before applying.

Research Peptides shows **Available to order: N [selling unit]** and an unobtrusive timestamp. Quantity inputs use the same unit and server-side availability rule. Show **Inventory temporarily unavailable** for unknown/stale balances, never a misleading zero. Customers do not see provider diagnostics or another customer's reservations.

## Task 1 — Provider adapter and connection scope

- [ ] Add explicit v2 configuration while retaining compatibility with the existing single-key setup; do not alter existing rates adapter selection.
- [ ] Add connection settings: approved warehouse IDs, enabled state, polling interval, stale threshold, configuration version. Seed the approved Fulfillment Center selection only after verifying its ID/name; leave inventory enforcement disabled initially.
- [ ] Implement server-only product search, warehouse/location discovery, inventory reads, and shipment reconciliation adapters.
- [ ] Use fixed provider hosts, bounded response sizes, timeout/abort controls, schema validation, and complete pagination. Validate pagination URLs before following them; reject cross-origin redirects.
- [ ] Read each selected warehouse at location granularity. Do not sum location rows with aggregate rows. Preserve actual on-hand/available values and collection start/end timestamps; do not invent an allocated/committed number when absent.
- [ ] Confirm unit labels and inventory meaning. Inactive products, missing SKUs, case-only duplicates, unsupported bundles, and mismatched selling units cannot activate.
- [ ] Add provider fixtures and tests for malformed bodies, timeouts, pagination, duplicate rows, warehouse scope, unknown versus zero, and API permission failures.

**Deliverable:** Product search and complete scoped inventory reads work with the current account and make no upstream mutations.

## Task 2 — Persistence, mapping, and import APIs

Create additive records for:

| Record | Responsibility |
| --- | --- |
| Inventory connection | Credential reference, warehouse scope, cadence, freshness, config version |
| External SKU mapping | Product, provider product ID, exact SKU, confirmed selling unit, mapping version |
| Inventory sync run | Trigger, status, ownership/lease, attempts, timestamps, sanitized result |
| Snapshot/balance | Complete generation of per-SKU/location quantities and collection window |
| Inventory reservation | Order/item quantity, state, remote evidence, idempotency identity |
| Inventory exception | Type, affected entities, discrepancy/evidence, resolution and actor |

- [ ] Enforce one active product mapping per external SKU and one active mapping per portal product within the connection. Preserve external product IDs to detect renamed SKUs.
- [ ] Add product-specific selling-unit labels and contents descriptions to shared schemas, admin editing, customer display, and order snapshots. Do not infer physical conversion from a label.
- [ ] Add admin routes under `/api/admin/inventory` for connection status/settings, warehouse discovery, product search, import preview/application, mappings, sync requests, runs, and exceptions.
- [ ] Import inputs identify provider products. Re-fetch or validate selections server-side; do not trust browser-provided names/SKUs as source data. Application uses an idempotency key and returns per-item outcomes.
- [ ] Create unpublished drafts with explicit incomplete pricing/catalog state; publication is blocked until required setup is complete. Existing prices, descriptions, images, aliases, and COAs are unchanged.
- [ ] Exact matches can link after preview. Case-only matches, duplicate SKUs, incompatible units, and conflicting links require explicit resolution.
- [ ] For a published product with a different canonical SKU, use an external mapping and translate only at the ShipStation boundary. Snapshot outbound fulfillment SKU on order items. Existing exported orders keep their original SKU until explicitly reconciled.
- [ ] Test concurrent import, replay, duplicate/case conflicts, mapping edits, publication guards, and historical order preservation.

**Deliverable:** An admin can safely import selected provider products or link existing products without creating live unpriced items or breaking store aliases.

## Task 3 — Durable synchronization

- [ ] Schedule a pull every **900 seconds**. Manual all/selected/item requests return a durable job ID immediately; coalesce overlapping work.
- [ ] Stage responses and promote only complete validated generations. Missing pages/warehouses cannot overwrite the current snapshot. Record errors separately from last successful data.
- [ ] Fence promotion by worker ownership, mapping/configuration version, and snapshot generation. Stale workers cannot commit after replacement workers or warehouse changes.
- [ ] Use the existing worker ownership pattern, bounded batches, coordinated rate budget, backoff with jitter, Retry-After, and restart-safe jobs. Authentication/permission errors suspend retries until repaired.
- [ ] Missing inventory becomes zero only when the exact product, tracking, scope, and complete successful response establish zero. Otherwise report unknown.
- [ ] Keep last-known numbers for admins. At **2700 seconds** since last successful snapshot, reject new commitments for affected managed products and publish stale status; do not change history or fabricate a new zero observation.
- [ ] Queue downstream storefront availability updates durably and report their status separately from successful inventory pulls. A failing store does not prevent other stores from updating.
- [ ] Retain detailed snapshots 30 days and run summaries 90 days; never delete unresolved reservation evidence or audit history as part of snapshot cleanup.
- [ ] Test overlapping syncs, restarts, lease loss, partial responses, changed mappings, provider outage, stale thresholds, and successful recovery.

**Deliverable:** Scheduled and manual pulls share a safe, observable, retryable synchronization pipeline.

## Task 4 — One availability service and reservation lifecycle

Use this shared rule for managed products:

`availableToOrder = max(0, providerAvailable - commitmentsNotProvenReflectedUpstream)`

Sales pauses, publication/archive rules, and existing strict traceability restrictions apply after the quantity calculation. Do not subtract the same order again through lot reservations. Return source quantity, pending commitment quantity, effective availability, freshness, and reason codes separately.

- [ ] Add inventory readiness separately from existing financial blockers. Preserve current wallet holds/capture policy; do not silently change accounting because a stock issue appears.
- [ ] Cover manual orders, quotes, admin creation, edits, imported store orders, reships, blocker resolution, fulfillment release, custom-store export, and cancellation.
- [ ] Combine duplicate product lines and lock affected products in stable order. Reserve transactionally with order changes; validate the snapshot/version under the same coordination. Define a consistent lock order with existing order and wallet locks.
- [ ] Edits exclude the order's existing commitment before checking replacement quantities. Insufficient-stock edits leave the existing order/reservation intact.
- [ ] Awaiting-funds/address/mapping orders gain no new reservation until eligible; recheck when blockers clear. New direct orders over availability are rejected. Existing external-store orders are retained as **Awaiting stock**, notified, and withheld from fulfillment release.
- [ ] Reconcile remote identities using exact store, external order, SKU, and quantity evidence. Export delivery alone does not settle a reservation. Include split/merged remote records without counting the same original line twice.
- [ ] Exclude a local commitment from subtraction only when allocation/consumption evidence plus a sufficiently recent inventory observation proves it is upstream. An order's mere presence is not proof of allocation.
- [ ] If reflection cannot be established, retain a conservative reservation and raise Pending reconciliation. This can understate availability temporarily; show its reason rather than claiming an exact settled count.
- [ ] Deduplicate shipment/cancellation settlement. Handle callbacks before/after polling, partial shipments, missing callbacks, label voids, and retries. Keep unsettled shipped quantities until source inventory evidence accounts for them.
- [ ] Release unexported cancellations immediately; exported cancellations require remote confirmation before their unresolved commitment is cleared. Returns re-enter availability only after ShipStation records them and a new snapshot confirms it.
- [ ] Preserve custom-store fulfillment; do not add a competing order-push integration.
- [ ] Test two orders racing for the last unit, all order-entry paths, edits/reships, duplicate callbacks, failed export acknowledgment, allocation overlap, partial shipments, cancelled/voided records, and stale inventory during submission.

**Release gate:** A read-only pilot must establish actual allocation evidence supported by this account. Until proven, use the conservative unresolved state, not a guessed reconciliation rule. Do not silently release reservations on elapsed time.

## Task 5 — UI, exceptions, permissions, and notifications

- [ ] Build the catalog/import/inventory and customer experiences above, including keyboard access, mobile layouts, progress, retry, unsaved selection, and plain-language errors.
- [ ] Add a paged exception workbench for changed/unmapped SKUs, units, missing warehouses, credentials, stale/partial data, oversubscribed commitments, unknown export/shipment/cancellation state, coverage drift, and storefront writeback failures.
- [ ] Show source and portal evidence, affected orders, last-good timestamp, and concrete repair actions. Acknowledge does not change quantity or resolve an unproven discrepancy.
- [ ] Enforce existing catalog write access for operations/super-admin import, mapping, sync, and reconciliation. Existing catalog viewers remain read-only. Connection and warehouse-scope changes require super-admin.
- [ ] Audit settings/imports/mapping corrections/reservation transitions/resolutions. Redact credentials, raw responses, irrelevant customer details, and provider costs.
- [ ] Extend editable email templates/outbox with deduplicated operations alerts to **ops@ruostack.com** for sustained failure, stale inventory, and unresolved reservations, plus recovery messages. Customer messages concern only their affected orders. No real customer email is sent for verification.
- [ ] Keep WooCommerce updates binary initially; never copy the full shared quantity into every brand store. External oversells are retained and reconciled, not discarded.
- [ ] Browser-test import outcomes, manual progress, exception repair, stale customer display, order limits, mobile and keyboard flows. Test role/tenant isolation and notification deduplication.

**Limit:** Polling cannot atomically reserve stock against independent external sales channels. Local transactional reservations prevent competing portal orders from using the same locally available stock; external races remain visible operational exceptions.

## Rollout, acceptance, and rollback

- [ ] Back up production and verify the archive before additive migrations.
- [ ] Deploy disabled activation, draft import, and shadow synchronization first. Existing products are not silently switched to a new inventory authority.
- [ ] Validate Fulfillment Center, per-SKU units, existing mappings, open/exported orders, and legacy lot balances. Produce an actionable migration report; activation is per product.
- [ ] Pilot a mapped SKU through order, allocation, shipment, edit, cancellation, reship, stale-data failure, and recovery. Require explainable reservation settlement and no unexplained quantity drift.
- [ ] Run focused and full applicable unit/integration suites, type checks, builds, and browser tests; review concurrency, idempotency, security and error recovery.
- [ ] Activate validated products, verify public health/auth boundaries, customer quantities and storefront updates, then expand.
- [ ] Document worker ownership, alerts, operator repair steps, source limits, and rollback. No real postage purchase is part of testing.

Rollback disables new activation and pauses new commitments on affected managed products. Preserve snapshots, reservations and history; do not fall back to unlimited ordering or undo schema/data destructively.

## Remaining validation register

User decisions about warehouse, mixed units, 15-minute/manual sync, missing COAs, no guessed depletion, and available display are incorporated. No further preference question blocks implementation. The following are technical activation gates:

1. Verify Fulfillment Center still resolves to the approved inventory warehouse.
2. Confirm each imported product's selling unit and any bundle/component behavior.
3. Establish which shipment/allocation fields reliably prove that a local commitment is reflected in source inventory.
4. Reconcile existing open orders and lot inventory before switching each product.
5. The 45-minute stale threshold remains a documented configurable operational default, not a user-specified value.
