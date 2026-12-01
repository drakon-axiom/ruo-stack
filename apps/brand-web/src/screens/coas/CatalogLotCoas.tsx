import { apiUrl } from '../../lib/api-url.js';
import type { CoaCoverageSummary, CatalogLotCoa } from '@ruostack/shared';

export function CatalogLotCoas({
  reports,
  coverage,
  unit = 'units',
}: {
  reports: CatalogLotCoa[];
  coverage?: CoaCoverageSummary;
  unit?: string;
}) {
  if (coverage?.reports.length)
    return (
      <details className="min-w-48 max-w-sm text-sm">
        <summary className="cursor-pointer text-accent">
          COAs ({coverage.reports.length})
        </summary>
        <p className="my-2 text-xs text-content-muted">
          Product coverage. Your shipped lots are shown on your order.
        </p>
        {coverage.state === 'reconciling' && (
          <p>COA quantities are being reconciled</p>
        )}
        {coverage.state === 'partial' && (
          <p>
            Some inventory is awaiting COA coverage ({coverage.uncovered} {unit}
            )
          </p>
        )}
        {coverage.onHand === 0 && <p>Out of stock</p>}
        <ul className="space-y-3">
          {coverage.reports.map((r) => (
            <li key={r.publicId} className="border-t border-line pt-2">
              <p className="font-medium">{r.title}</p>
              {(r.lab || r.testDate) && (
                <p className="text-xs">
                  {[r.lab, r.testDate].filter(Boolean).join(' · ')}
                </p>
              )}
              {r.quantity !== null && (
                <p>
                  Covers {r.quantity.toLocaleString()} {unit}
                </p>
              )}
              <ul>
                {r.lots.map((l, i) => (
                  <li key={i}>
                    {l.lotCode}: {l.quantity} {unit}
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap gap-3 text-accent">
                <a
                  href={apiUrl(`/coa/${r.publicId}/view`)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`View ${r.title}`}
                >
                  View COA
                </a>
                <a
                  href={apiUrl(`/coa/${r.publicId}/download`)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Download ${r.title}`}
                >
                  Download PDF
                </a>
              </div>
            </li>
          ))}
        </ul>
      </details>
    );

  if (!reports.length)
    return (
      <span className="text-xs text-content-muted">COA not yet available.</span>
    );
  return (
    <details className="min-w-48 max-w-sm text-sm">
      <summary className="cursor-pointer text-accent">
        COAs ({reports.length})
      </summary>
      <p className="my-2 text-xs text-content-muted">
        Shared availability. Your shipped lots are shown on your order.
      </p>
      <ul className="space-y-3">
        {reports.map((report) => (
          <li key={report.publicId} className="border-t border-line pt-2">
            <p className="font-medium">{report.reportNumber}</p>
            <p className="text-xs text-content-muted">
              {report.lab} · {report.testDate}
            </p>
            <p className="my-1">
              {report.availableUnits.toLocaleString()} units available
            </p>
            <ul className="text-xs text-content-muted">
              {report.lots.map((lot) => (
                <li key={lot.lotCode}>
                  {lot.lotCode}: {lot.availableUnits.toLocaleString()} units
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap gap-3 text-accent">
              <a
                href={apiUrl(`/coa/${report.publicId}/view`)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`View COA ${report.reportNumber}`}
              >
                View COA
              </a>
              <a
                href={apiUrl(`/coa/${report.publicId}/download`)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Download PDF ${report.reportNumber}`}
              >
                Download PDF
              </a>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
