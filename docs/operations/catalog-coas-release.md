# Research Peptides COAs — 2026-11-29

Each product row now has an expandable COA list with published reports for available tracked lots. Shared revisions group quantities; lot labels and individual available units remain visible. View COA opens the PDF inline, while Download PDF requests an attachment. Both links use the configured API origin and recheck publication before issuing five-minute signed URLs.

Only released, unexpired lots with positive on-hand minus reserved quantities qualify. Traceability holds, private/withdrawn reports, and untracked or out-of-stock products do not expose available certificate coverage. Pricing and order-specific shipment evidence are unchanged. There are no schema changes or inventory mutations.

Decision: quantities require enabled tracking because untracked sales do not maintain lot balances. Consequently, received but untracked lots remain absent until reconciliation and activation. Existing legacy references must be imported, reviewed/published and linked to real reconciled lots before they appear here.

Validation: 528 offline tests, 12 focused database tests, workspace typechecks and production build passed. Independent review's two important findings (inline viewing and separate-origin links) were fixed with failing-then-passing regressions. Deferred minor: add a same-report-number/different-revision fixture; implementation already groups by revision UUID.
