import { apiUrl } from '../../lib/api-url.js';
import type { CatalogLotCoa } from '@ruostack/shared';

export function CatalogLotCoas({ reports }: { reports: CatalogLotCoa[] }) {
  if (!reports.length) return <span className="text-xs text-content-muted">No published COAs for available lots.</span>;
  return (
    <details className="min-w-48 max-w-sm text-sm">
      <summary className="cursor-pointer text-accent">COAs ({reports.length})</summary>
      <p className="my-2 text-xs text-content-muted">Shared availability. Your shipped lots are shown on your order.</p>
      <ul className="space-y-3">
        {reports.map(report => (
          <li key={report.publicId} className="border-t border-line pt-2">
            <p className="font-medium">{report.reportNumber}</p>
            <p className="text-xs text-content-muted">{report.lab} · {report.testDate}</p>
            <p className="my-1">{report.availableUnits.toLocaleString()} units available</p>
            <ul className="text-xs text-content-muted">
              {report.lots.map(lot => <li key={lot.lotCode}>{lot.lotCode}: {lot.availableUnits.toLocaleString()} units</li>)}
            </ul>
            <div className="mt-2 flex flex-wrap gap-3 text-accent">
              <a href={apiUrl(`/coa/${report.publicId}/view`)} target="_blank" rel="noopener noreferrer" aria-label={`View COA ${report.reportNumber}`}>View COA</a>
              <a href={apiUrl(`/coa/${report.publicId}/download`)} target="_blank" rel="noopener noreferrer" aria-label={`Download PDF ${report.reportNumber}`}>Download PDF</a>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
