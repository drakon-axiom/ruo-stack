# ShipStation inventory release — 2026-11-30

The inventory implementation and independent review fixes are deployed. Read-only synchronization is enabled for Fulfillment Center (`se-249391`) every 900 seconds, with a 2700-second freshness threshold. The first scheduled production run completed without errors. No products are activated or imported automatically; all existing catalog behavior remains under its previous authority until explicit mapping and activation.

The production migration assessment found 40 active catalog records, no exact inventory SKU matches, and no open orders. Operators must link existing products to the appropriate ShipStation products and confirm selling units before a controlled allocation/shipment pilot. See [setup and reconciliation](shipstation-inventory.md) and [migration assessment](inventory-migration-2026-11-30.md).

Verification:

- Full disposable PostgreSQL integration suite: 349 passed; the additional one-unit concurrent-creation case passed in the 14-test reservation suite.
- Final workspace unit tests passed, including 441 API tests and the native Node import regression; database integration tests remain opt-in.
- Workspace type checks and builds passed. Browser checks covered available quantity, manual sync, import preview/application, and mobile width.
- Live read-only checks validated warehouse identity, product list/detail, and 389 scoped inventory rows.
- Additive migrations47/48 applied. Private pre-migration backup archive catalog verified at `/tmp/ruostack-coa-predeploy-backup/public-before-inventory-20261130.dump` (0600); no full restore rehearsal was performed.
- An initial native-module import failure caused failed deployment health checks. Correcting the shared export from `.js` to `.ts` restored service; a native Node import test now covers the shared package and API graph.
- Both public health endpoints returned200; unauthenticated inventory access returned401. Production has zero activated inventory mappings and a successful scheduled shadow run.

Decisions and costs:

1. Retain the repository's Prisma migration workflow instead of introducing a second migration owner; disposable-database checks and a backup are required to mitigate migration risk.
2. Deploy in preview mode and require per-product unit/opening-balance approval; stock enforcement remains off until the pilot evidence exists.
3. Require operator-attested source effects with exact identities, quantities, and newer snapshots; unresolved commitments can temporarily understate availability.
4. Validate edited-order quantities transactionally at save rather than using a misleading browser maximum; invalid edits are rejected when saved.
5. Share provider pacing within an API process and retain worker ownership/backoff; cross-process bursts can still cause throttling and delayed synchronization.
6. Quotes are advisory, with reservations made on submission; quoted stock is not guaranteed.
7. Treat live allocation/reversal semantics as a controlled pilot gate and bind reflection to a specific generation; later snapshots can require renewed confirmation and temporarily understate stock.
8. Retain the documented cross-process pacing decision after review; distributed pacing is not included, and provider throttling may delay work.
9. Verify rollout and the backup archive separately from the read-only code review; archive catalog validation does not prove a complete restore.
10. Reject ambiguous same-SKU split/merged shipment evidence rather than inferring unique consumption; those cases require warehouse review and additional source-specific proof before commitments can be released.

Deferred minor findings: import preview/apply classifications can differ; reopened exceptions retain their previous kind/resolution reason; quote warnings returned by the API are not yet rendered in the order drawer. Authoritative server validation remains in place.
