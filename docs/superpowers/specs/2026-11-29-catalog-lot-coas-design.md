# Research Peptides lot certificates

Approved in conversation: each product row exposes an expandable list of published COAs covering available inventory, with View COA and Download PDF links. Example: 200 units under report A and 300 under report B. Group lots sharing a revision while retaining lot labels and per-lot available quantities. Available excludes reservations, expired/quarantined/recalled stock, and unresolved traceability holds. Exact shipped evidence stays on orders.

Approach: extend the existing authenticated catalog projection in a batch and reuse public certificate/download routes. A per-row fetch adds avoidable requests; showing all historical documents would misrepresent current inventory. No new tables, dependencies, inventory mutations, or automatic publication.

Only tracked in-stock products have authoritative available quantities. Untracked products and products without eligible published reports display “No published COAs for available lots.” Existing legacy references remain in the certificate library. Show quantities as shared availability, not a promise of a specific fulfillment lot. Public URLs, report number, lab/date and lot labels are the only certificate fields returned; storage keys and private revision metadata stay server-side.
