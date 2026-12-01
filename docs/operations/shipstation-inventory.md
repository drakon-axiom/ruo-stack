# ShipStation inventory operations

This release reads ShipStation inventory; it never adjusts physical stock upstream. Fulfillment Center (`se-249391`) is the only approved warehouse. Existing products retain their current behavior until individually activated.

## Setup and import

1. Open **Inventory → Connection settings** as a super-admin. Verify Fulfillment Center, enter the exact ShipStation store ID used by the custom-store integration, and save. Defaults are 15-minute polling and a 45-minute stale threshold. Credentials stay in the server environment (`SHIPSTATION_V2_API_KEY`, or the existing single API key when no v1 secret is configured).
2. Choose **Import from ShipStation**, search by SKU/name, select products, and confirm each selling unit. One portal unit must equal one source inventory unit. Contents such as “10 vials per kit” describe the unit; they do not convert quantities. Component bundles require separate review.
3. Review results, then apply. Exact SKUs link existing products; optional product selection creates an external mapping without renaming a published canonical SKU. Case conflicts and open orders require review. New products are unpublished drafts; complete compound and all prices before publication.
4. Synchronize and compare on-hand, source available, pending portal commitments, and effective available. Missing rows are unknown, not zero. Units, SKU aliases, existing open orders, and strict lot balances must be reconciled before activating each product.
5. Record the opening reconciliation reference in **Manage mapping**, then activate only a validated SKU. Do not activate the wider catalog until a pilot covers ordering, export/allocation, edits, cancellation, shipment, reship, staleness, and recovery.

## Quantity and order behavior

Available to order is source available minus portal commitments not proven reflected upstream, floored at zero. A stale, paused, or unknown managed balance prevents new commitments. An intentional sales pause remains in effect after synchronization. Missing COAs do not introduce a new inventory sales restriction; existing strict traceability restrictions remain.

Direct over-stock orders are rejected transactionally. External orders remain recorded as **Awaiting stock** and are withheld from fulfillment. Fresh snapshots recheck waiting orders in bounded batches; administrators can also recheck an individual order. Financial holds follow existing wallet policy.

Export acknowledgment does not prove allocation. Shipped orders and exported cancellations retain unresolved commitments until reconciled. An unexported cancellation releases immediately. No timer guesses that stock has been consumed.

## Reconciliation

Open an order's inventory exception and inspect source evidence. Confirm the exact remote store/order, SKU totals, remote status, and a complete snapshot collected after the remote change. Verify in ShipStation that the inventory effect actually occurred before confirming with a reason. The API requires this explicit confirmation; label status alone does not settle stock. Split or merged records with mismatched totals remain unresolved. Resolved terminal callbacks are idempotent.

This conservative workflow may temporarily understate availability. Automatic allocation settlement is deliberately gated until actual account semantics are demonstrated. External channels can still race the portal between polls; local product locks prevent competing portal requests from reserving the same last unit.

## Failures and repair

- **Credentials:** correct the server credential, then save connection settings to clear the authentication suspension.
- **SKU changed / missing balance:** verify source product identity, units, and warehouse. Correct the mapping with an audit reason, synchronize, and review before resuming sales.
- **Stale / provider outage:** preserve last-good quantities for administrators; retry the durable job. Do not manually replace unknown with zero.
- **Oversubscribed / pending settlement:** inspect affected orders and source allocation evidence. Acknowledge or elapsed time does not release a commitment.
- **Store writeback:** inventory pulls and downstream store updates are separate. Inspect the existing store/COA writeback job diagnostics and retry failures there. Storefront updates remain binary; the shared stock pool is never copied as a full quantity into every store.

Editable email templates include Inventory attention (operations), Inventory recovered (operations), and Order waiting for stock (customer and operations). Repeated observations of an open incident do not generate duplicate opening alerts. The existing operations address configuration sends operations mail to ops@ruostack.com.

## Worker, retention, and rollback

The inventory worker uses the existing PostgreSQL worker-ownership guard (worker ID 7), ticks every 30 seconds, and schedules durable jobs at the configured cadence. Retries use backoff/jitter and provider Retry-After. Mapping and configuration versions fence snapshot promotion. Inventory and v2 rates share an in-process one-request-per-second budget; multiple API processes still depend on provider throttling and Retry-After.

Unreferenced detailed balances are retained 30 days, run summaries 90 days. Referenced mapping/reservation/reconciliation snapshots and audit history are preserved. Cleanup runs daily under worker ownership.

Rollback pauses synchronization/new commitments on managed products and disables further activation. Preserve all reservation/evidence records. Do not delete migrations, convert unknown to zero, or silently revert managed products to unlimited ordering. Use a verified production backup for disaster recovery, not normal rollback.

Live read-only validation on 2026-11-30 confirmed the approved warehouse, product list/detail schemas, and 389 scoped inventory rows. No stock adjustments, labels, customer messages, or product imports were issued by this check.

## Review safeguards and current limits

- Confirmation is bound to the exact inspected shipment data and inventory generation. New snapshots invalidate prior reflection evidence and conservatively restore the local hold until reviewed again.
- Duplicate shipment IDs, repeated SKUs across shipment lines, and ambiguous split/merged evidence cannot release commitments. These cases need warehouse reconciliation and verified source-specific evidence; do not clear them by changing portal quantities.
- Managed shipment callbacks without complete remote quantity evidence enter **Shipment review**. They do not mark the entire order shipped, consume all lots, or capture the full wallet charge. Fulfillment's manual action requires explicit all-quantities-shipped confirmation to resolve that review; inventory settlement remains a separate evidence check.
- Every product has **Review commitments**, including normally exported orders and product-level discrepancies without an order exception.
- Correcting units or provider identity pauses an active mapping. Verify the new units, synchronize, and explicitly approve resumption. Activation requires a configured remote store identity.
- Global pause is local and queues storefront withdrawal even when ShipStation is unavailable. Detailed provider histories remain private.
- Export-read bookkeeping preserves the original export-window timestamp. Actual stock-readiness changes outside an export update the timestamp so ShipStation can discover them.

Implementation decisions: this repository continues to use Prisma migrations, verified on disposable PostgreSQL; the production backup archive is validated but has not been restored as a rehearsal. Per-product activation and automatic allocation semantics require a live pilot. Quotes are advisory and edits validate stock transactionally at save, so a quote or browser input is not a reservation. Request pacing is shared within an API process; cross-process bursts may still encounter provider throttling and delay synchronization. Conservative generation-specific settlement can temporarily understate availability.

Deferred minor UI refinements from the independent review: import preview may classify a conflict differently than the authoritative apply result; reopened incidents retain the previous kind/reason; quote warnings returned by the API are not displayed in the order drawer. Server-side import and order validation remain authoritative.
