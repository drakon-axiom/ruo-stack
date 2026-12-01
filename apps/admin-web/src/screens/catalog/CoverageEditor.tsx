import { useEffect, useRef, useState } from 'react';
import {
  COA_MAX_BYTES,
  type CoaCoverageRow,
  type CoaCoverageSummary,
  type CoaRevisionDto,
} from '@ruostack/shared';
import { Button, Field, Input } from '@ruostack/ui';
import { api } from '../../lib/api.js';
type Row = CoaCoverageRow & {
  state?: string;
  filename: string;
  file?: File;
  uploadUrl?: string;
  uploaded?: boolean;
  error?: string;
  preview?: string;
};
type Loaded = {
  product: Record<string, unknown>;
  editVersion: string;
  sellingUnit: string;
  inventoryFresh: boolean;
  summary: CoaCoverageSummary;
  rows: Row[];
  physicalQuantity: number;
};
export function useCoverageEditor(
  productId?: string,
  onSnapshot?: (product: Record<string, unknown>, keep: boolean) => boolean,
) {
  const [reconcile, setReconcile] = useState(false);
  const [rows, setRows] = useState<Row[]>([]),
    [loaded, setLoaded] = useState<Loaded | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reason, setReason] = useState(''),
    [dirty, setDirty] = useState(false),
    [revisions, setRevisions] = useState<CoaRevisionDto[]>([]);
  const refreshGeneration = useRef(0),
    rowsRef = useRef(rows),
    loadedRef = useRef(loaded);
  rowsRef.current = rows;
  loadedRef.current = loaded;
  const intent = useRef<Promise<{ id: string }> | null>(null),
    operation = useRef<{ fingerprint: string; key: string } | null>(null),
    urls = useRef<string[]>([]);
  useEffect(
    () => () => {
      urls.current.forEach((u) => URL.revokeObjectURL(u));
    },
    [],
  );
  async function refresh(keep = true) {
    if (!productId) return;
    const generation = ++refreshGeneration.current;
    try {
      const data = await api<Loaded>(
        `/api/admin/catalog/${productId}/coverage`,
      );
      if (generation !== refreshGeneration.current) return;
      const rows = rowsRef.current,
        loaded = loadedRef.current;
      let next = data.rows;
      if (keep) {
        const shape = (r: Row) =>
          JSON.stringify([
            r.quantity,
            r.revisionId,
            r.lotCode ?? '',
            r.expiresAt ?? '',
          ]);
        next = [];
        for (const row of rows) {
          if (!row.id) {
            next.push(row);
            continue;
          }
          const before = loaded?.rows.find((r) => r.id === row.id),
            remote = data.rows.find((r) => r.id === row.id);
          const changed = before && shape(before) !== shape(row);
          if (
            changed &&
            (!remote || shape(remote) !== shape(before!)) &&
            !confirm(
              `Coverage for ${row.filename} changed elsewhere. ${remote ? 'Keep your entered values instead?' : 'Discard this retired row?'}`,
            )
          )
            return;
          if (remote) next.push(changed ? row : remote);
        }
        for (const remote of data.rows)
          if (!rows.some((r) => r.id === remote.id)) next.push(remote);
      }
      if (data.product && onSnapshot && !onSnapshot(data.product, keep)) return;
      setLoaded(data);
      setRows(next);
      const docs = await api<{ revisions: CoaRevisionDto[] }>(
        `/api/admin/catalog/${productId}/coas`,
      );
      if (generation !== refreshGeneration.current) return;
      setRevisions(
        docs.revisions.filter(
          (r) =>
            !!r.sha256 &&
            ['awaiting_review', 'reviewed', 'published'].includes(r.status),
        ),
      );
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load coverage');
    }
  }
  useEffect(() => {
    void refresh(false);
    return () => {
      refreshGeneration.current++;
    };
  }, [productId]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function change(index: number, patch: Partial<Row>) {
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    setDirty(true);
  }
  async function upload(row: Row): Promise<Row> {
    if (!row.file || row.uploaded) return row;
    if (!intent.current)
      intent.current = api<{ id: string }>('/api/admin/coas/intents', {
        method: 'POST',
        body: { productId },
      }).catch((e) => {
        intent.current = null;
        throw e;
      });
    const session = await intent.current!;
    let result = row;
    if (!result.uploadId) {
      const staged = await api<{ id: string; uploadUrl: string }>(
        `/api/admin/coas/intents/${session.id}/uploads`,
        {
          method: 'POST',
          body: { filename: row.file.name, sizeBytes: row.file.size },
        },
      );
      result = { ...row, uploadId: staged.id, uploadUrl: staged.uploadUrl };
      setRows((rs) => rs.map((r) => (r.file === row.file ? result : r)));
    }
    const response = await fetch(result.uploadUrl!, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: row.file,
    });
    if (!response.ok) {
      await api(
        `/api/admin/coas/intents/${session.id}/uploads/${result.uploadId}/verify`,
        { method: 'POST' },
      );
    }
    result = { ...result, uploaded: true, error: undefined };
    setRows((rs) => rs.map((r) => (r.file === row.file ? result : r)));
    return result;
  }
  async function retry(index: number) {
    setBusy(true);
    try {
      await upload(rows[index]!);
    } catch (e) {
      change(index, {
        error: e instanceof Error ? e.message : 'Upload failed',
      });
    } finally {
      setBusy(false);
    }
  }
  async function save(fields: unknown) {
    if (productId && !loaded)
      throw Error('Wait for certificate coverage to load before saving');
    if (reconcile && !reason.trim())
      throw Error('Enter the evidence or counting reason for reconciliation');
    setBusy(true);
    try {
      if (!intent.current)
        intent.current = api<{ id: string }>('/api/admin/coas/intents', {
          method: 'POST',
          body: { productId },
        }).catch((e) => {
          intent.current = null;
          throw e;
        });
      const session = await intent.current!;
      const prepared: Row[] = [];
      for (let index = 0; index < rows.length; index++) {
        try {
          prepared.push(await upload(rows[index]!));
        } catch (e) {
          change(index, {
            error: e instanceof Error ? e.message : 'Upload failed',
          });
          throw e;
        }
      }
      const body = {
        intentId: session.id,
        productId,
        editVersion: loaded?.editVersion,
        snapshotId: loaded?.summary.snapshotId ?? null,
        fields,
        reason: reason.trim() || 'Product certificate coverage',
        reconcile,
        rows: prepared.map(
          ({ filename, file, uploadUrl, uploaded, error, preview, ...row }) =>
            row,
        ),
      };
      const fingerprint = JSON.stringify(body);
      if (operation.current?.fingerprint !== fingerprint)
        operation.current = { fingerprint, key: crypto.randomUUID() };
      const result = await api('/api/admin/catalog/save-with-coas', {
        method: 'POST',
        body: { ...body, key: operation.current.key },
      });
      setDirty(false);
      return result;
    } finally {
      setBusy(false);
    }
  }
  function attach(files: FileList | null) {
    if (!files) return;
    const additions: Row[] = [];
    for (const file of Array.from(files)) {
      if (
        !file.name.toLowerCase().endsWith('.pdf') ||
        file.size > COA_MAX_BYTES ||
        !file.size
      ) {
        setError('Choose nonempty PDFs up to 10 MiB each.');
        continue;
      }
      const preview = URL.createObjectURL(file);
      urls.current.push(preview);
      additions.push({ filename: file.name, file, preview, quantity: 1 });
    }
    setRows((rs) => [...rs, ...additions]);
    setDirty(true);
  }
  return {
    rows,
    loaded,
    error,
    busy,
    reason,
    setReason,
    reconcile,
    setReconcile,
    dirty,
    setDirty,
    revisions,
    change,
    save,
    refresh,
    retry,
    attach,
    remove: (index: number) => {
      setRows((rs) => rs.filter((_, i) => i !== index));
      setDirty(true);
    },
    select: (id: string) => {
      const r = revisions.find((r) => r.id === id);
      if (r) {
        setRows((rs) => [
          ...rs,
          {
            revisionId: id,
            quantity: 1,
            filename: r.reportNumber || r.filename,
          },
        ]);
        setDirty(true);
      }
    },
  };
}
export function CoverageEditor({
  editor,
  disabled = false,
}: {
  editor: ReturnType<typeof useCoverageEditor>;
  disabled?: boolean;
}) {
  const e = editor,
    unit = e.loaded?.sellingUnit ?? 'units',
    total =
      e.rows.reduce((n, r) => n + r.quantity, 0) +
      (e.loaded?.physicalQuantity ?? 0);
  return (
    <section
      className="my-5 space-y-3 rounded-lg border border-line p-4"
      aria-label="Product COA coverage"
    >
      <h3 className="font-semibold">Certificates of analysis</h3>
      <p className="text-sm">
        Attach a PDF, enter how many {unit} it covers, then Save product. This
        does not change physical inventory.
      </p>
      <p className="text-sm">
        {e.loaded?.inventoryFresh
          ? `${e.loaded.summary.onHand} ${unit} on hand · ${total} covered`
          : 'Inventory needs verification. Draft attachments stay private until quantities are reconciled.'}
      </p>
      {e.loaded?.summary.state === 'reconciling' && (
        <p role="status">
          COA quantities are being reconciled. Correct remaining quantities
          below and enter a reason.
        </p>
      )}
      {e.error && <p role="alert">{e.error}</p>}
      {e.rows.map((r, i) => (
        <div
          key={r.id ?? r.uploadId ?? `${i}:${r.filename}`}
          className="space-y-2 border-t border-line pt-3"
        >
          <p className="break-words font-medium">{r.filename}</p>
          <Field label={`Covers (${unit})`}>
            <Input
              aria-label={`Quantity covered by ${r.filename}`}
              type="number"
              min={r.id ? 0 : 1}
              step="1"
              value={r.quantity}
              disabled={disabled || e.busy}
              onChange={(v) =>
                e.change(i, { quantity: Number(v.target.value) })
              }
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            {r.preview && (
              <a
                className="text-accent"
                href={r.preview}
                target="_blank"
                rel="noopener noreferrer"
              >
                Preview PDF
              </a>
            )}
            {r.revisionId && (
              <Button
                variant="ghost"
                onClick={async () => {
                  const w = window.open('about:blank', '_blank');
                  if (w) w.opener = null;
                  try {
                    const d = await api<{ url: string }>(
                      `/api/admin/coas/${r.revisionId}/download`,
                      { method: 'POST' },
                    );
                    if (w) w.location.href = d.url;
                  } catch {
                    w?.close();
                  }
                }}
              >
                Preview PDF
              </Button>
            )}
            {!r.id && (
              <Button
                variant="ghost"
                disabled={disabled || e.busy}
                onClick={() => e.remove(i)}
              >
                Remove attachment
              </Button>
            )}
          </div>
          {r.id && (
            <p className="text-xs">
              Set remaining coverage to zero to move this batch to history.
              Withdraw a report under Advanced if the PDF itself is invalid.
            </p>
          )}
          <details>
            <summary>Optional details</summary>
            <div className="space-y-2 pt-2">
              {!r.revisionId &&
                (['title', 'reportNumber', 'lab', 'testDate'] as const).map(
                  (key) => (
                    <Field
                      key={key}
                      label={
                        {
                          title: 'Report title',
                          reportNumber: 'Report number',
                          lab: 'Laboratory',
                          testDate: 'Test date',
                        }[key]
                      }
                    >
                      <Input
                        type={key === 'testDate' ? 'date' : 'text'}
                        value={r[key] ?? ''}
                        disabled={disabled || e.busy}
                        onChange={(v) =>
                          e.change(i, { [key]: v.target.value || undefined })
                        }
                      />
                    </Field>
                  ),
                )}
              <Field label="Physical lot code (optional)">
                <Input
                  value={r.lotCode ?? ''}
                  disabled={disabled || e.busy}
                  onChange={(v) => e.change(i, { lotCode: v.target.value })}
                />
              </Field>
              <Field label="Expiry (optional)">
                <Input
                  type="date"
                  value={r.expiresAt ?? ''}
                  disabled={disabled || e.busy}
                  onChange={(v) =>
                    e.change(i, { expiresAt: v.target.value || undefined })
                  }
                />
              </Field>
            </div>
          </details>
          {r.error && (
            <div role="alert">
              {r.error}{' '}
              <Button disabled={e.busy} onClick={() => void e.retry(i)}>
                Retry upload
              </Button>
            </div>
          )}
          {r.uploaded && <p className="text-xs">Uploaded; ready to save</p>}
        </div>
      ))}
      {!disabled && (
        <>
          <label className="block text-sm">
            Attach COA PDFs (up to 10 MiB each)
            <input
              className="block max-w-full"
              type="file"
              accept="application/pdf,.pdf"
              multiple
              disabled={e.busy}
              onChange={(v) => {
                e.attach(v.target.files);
                v.target.value = '';
              }}
            />
          </label>
          {!!e.revisions.length && (
            <label className="block text-sm">
              Use existing report
              <select
                className="block w-full border p-2"
                value=""
                disabled={e.busy}
                onChange={(v) => e.select(v.target.value)}
              >
                <option value="">Select validated PDF</option>
                {e.revisions.map((r) => (
                  <option value={r.id} key={r.id}>
                    {r.reportNumber || r.filename}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(e.loaded?.summary.state === 'reconciling' ||
            e.rows.some((r) => r.state === 'needs_reconciliation')) && (
            <label className="block text-sm">
              <input
                type="checkbox"
                checked={e.reconcile}
                disabled={e.busy}
                onChange={(v) => {
                  e.setReconcile(v.target.checked);
                  e.setDirty(true);
                }}
              />{' '}
              Reconcile these quantities using verified inventory or packing
              evidence
            </label>
          )}
          <Field label="Change / reconciliation reason">
            <Input
              value={e.reason}
              onChange={(v) => {
                e.setReason(v.target.value);
                e.setDirty(true);
              }}
              disabled={e.busy}
            />
          </Field>
          {e.loaded && (
            <Button
              variant="ghost"
              disabled={e.busy}
              onClick={() => void e.refresh(true)}
            >
              Refresh inventory and edit version (keep inputs)
            </Button>
          )}
        </>
      )}
    </section>
  );
}
