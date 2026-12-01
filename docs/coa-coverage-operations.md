# Product COA coverage

Open **Catalog Manager → product → Certificates of analysis**. Attach one or more PDFs, enter each report's remaining covered quantity in the product's selling unit, and choose **Save product**. A kit counts as one kit. Optional metadata does not need to be retyped from the PDF. Existing validated reports can be selected instead of uploaded again.

A successful save on a published product makes its reports available on the customer's Research Peptides row. The portal save is durable even while the storefront update is pending; existing certificate writeback monitoring and retry controls show downstream failures. No merchant description is overwritten.

## Inventory and reconciliation

ShipStation remains the physical stock authority. Confirm the SKU and selling unit and sync inventory first. A fresh confirmed preview mapping is sufficient for coverage; inventory sales enforcement does not have to be activated. Covered quantity describes stock portions, separately from available-to-order quantity. Partial/missing coverage does not block sales.

An unpublished new product can hold private attachments before mapping. After mapping and synchronization, reopen it, refresh inventory, correct coverage, and save before publishing. Draft reports are not public.

When aggregate stock decreases, the system cannot infer which report's units were consumed. PDFs remain available, quantity claims disappear, and the inventory exception workbench links to the product. Correct the remaining quantity of each batch, set exhausted rows to zero, add new reports if necessary, and explicitly select reconciliation with an evidence reason. Ordinary name/price saves preserve uncertain quantities, including during an inventory outage. Save validates the total against the latest on-hand balance and resolves the exception. Refresh merges current untouched product fields and newly added coverage rows, retains typed inputs, and asks before overriding conflicting values; review those inputs before retrying. Returns do not restore old coverage automatically. Increased stock starts uncovered.

For an improved/replacement report, set the old batch's remaining coverage to zero and attach the replacement for the remaining quantity in the same save. Existing shipped order assignments retain their original PDF. To invalidate a report itself, use **Advanced / certificate history and physical lots → Withdraw**. Already issued download URLs expire within five minutes.

Strict physical lots retain their existing workflow, commitments and shipment evidence. Their coverage reads their actual balance and does not maintain a second stock balance. Use Advanced controls for those lots. An internal coverage reference or a typed physical lot label alone never asserts which lot shipped.

## Failures and maintenance

Invalid PDFs, oversized files, outdated snapshots and over-coverage leave the previous saved product unchanged. Keep the editor open and retry the affected file/save. The save key makes lost-response retries safe. Upload sessions expire after 24 hours; reopen an expired session and reattach its files. The existing COA worker cleans abandoned staging files and only deletes final candidates after checking they are unreferenced. Finalized reports remain immutable.

Migration49 links existing physical lots without duplicating balances and permits missing laboratory metadata. Migration50 enforces same-product coverage and immutable titles. Migration51 adds per-upload cleanup retry backoff. Use `apps/api/src/scripts/coa-coverage-report.ts` for a read-only reconciliation report; it does not fetch legacy URLs or manufacture laboratory evidence.

Rollback: deploy the prior UI to hide simplified editing while preserving the additive database schema and all PDF/history records. Do not roll back the data migration or restore stock from COA quantities.

## Implementation decisions

- Retained Prisma migrations and existing private storage infrastructure; one migration owner avoids deployment drift. Risk: migrations require the normal database backup and deployment checks.
- Reused product `updatedAt` as the optimistic edit token; ordinary edits may require refreshing the coverage form.
- New unmapped drafts retain private pending coverage. Mapping and reconciliation are required before publication; no unsupported quantity is made public.
- Staging validation holds its save-intent lock while writing the immutable candidate, separately from the product-save transaction. This coordinates cleanup and retries; slow storage can time out and requires retry.
- Aggregate decreases are conservatively reconciled even for one unlinked batch, because aggregate numbers alone do not establish batch identity. This costs an operator review rather than silently assigning depletion.

Review fixes preserve older published references on public product pages without assigning them current quantities. Advanced publication cannot make a never-published draft PDF public; valid reviewed attachments publish with their product. Pending edits must be saved or discarded before stock/publication lifecycle actions. Each ordinary product update retains its catalog before/after audit.

The 500-unit, 200/300 pilot uses isolated database and browser fixtures. No synthetic reports are published into live customer inventory. The first live attachment must use the real PDF and a fresh, confirmed ShipStation mapping. This avoids fabricated laboratory evidence; it leaves the real product selection and PDF contents to the operator.

Implementation tasks were integrated together because model, save and projection compatibility are coupled; this produced a larger initial commit, followed by one independently reviewed regression-fix commit. No review findings were deferred.

Release `966c6f5` deployed with migrations49–51. Verification:799 API tests,62 portal tests,3 browser tests; types/builds pass. Production health, protected routes and both portal boots pass; existing physical-lot links remain intact and certificate writebacks show no failures. Database archive and reconciliation report are private server files outside git.
