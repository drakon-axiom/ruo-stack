import { useState, useEffect } from 'react';
import { Button, Input } from '@ruostack/ui';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
interface Product {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  bundle: boolean;
  issue?: string;
  existing: { id: string; canonicalSku: string } | null;
}
interface Selection {
  externalId: string;
  unitLabel: string;
  unitContents: string;
  unitConfirmed: boolean;
  productId?: string;
}
export function ShipStationImport({ onImported }: { onImported: () => void }) {
  const [search, setSearch] = useState(''),
    [field, setField] = useState('sku'),
    [page, setPage] = useState(1),
    [pages, setPages] = useState(1),
    [rows, setRows] = useState<Product[]>([]),
    [selected, setSelected] = useState<Record<string, Selection>>({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [preview, setPreview] = useState<
      { sku: string; name: string; result: string }[] | null
    >(null),
    [results, setResults] = useState<
      { sku: string; result: string; productId: string | null }[]
    >([]),
    [key, setKey] = useState(() => crypto.randomUUID());
  const [catalog, setCatalog] = useState<
    { id: string; name: string; canonicalSku: string }[]
  >([]);
  useEffect(() => {
    void api<{ products: typeof catalog }>('/api/admin/catalog')
      .then((r) => setCatalog(r.products))
      .catch(() =>
        setError(
          'Portal products could not be loaded. Reload before linking existing products.',
        ),
      );
  }, []);
  async function load(n = 1) {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ products: Product[]; pages: number }>(
        `/api/admin/inventory/products?page=${n}&field=${field}&search=${encodeURIComponent(search)}`,
      );
      setRows(r.products);
      setPages(r.pages);
      setPage(n);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Search failed');
    } finally {
      setBusy(false);
    }
  }
  function change(id: string, patch: Partial<Selection>) {
    setPreview(null);
    setKey(crypto.randomUUID());
    setSelected((old) => ({ ...old, [id]: { ...old[id]!, ...patch } }));
  }
  async function submit(apply = false) {
    setBusy(true);
    setError('');
    try {
      const body = { key, items: Object.values(selected) };
      if (apply) {
        const r = await api<{ results: typeof results }>(
          '/api/admin/inventory/import',
          { method: 'POST', body },
        );
        setResults(r.results);
        setPreview(null);
        setSelected({});
        setKey(crypto.randomUUID());
        onImported();
      } else {
        const r = await api<{ rows: NonNullable<typeof preview> }>(
          '/api/admin/inventory/import/preview',
          { method: 'POST', body },
        );
        setPreview(r.rows);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4 rounded border border-line p-4">
      <h2 className="text-lg font-semibold">Import from ShipStation</h2>
      <p className="text-sm text-content-muted">
        Exact SKUs are imported as unpublished drafts. Existing pricing stays
        unchanged. One selling unit here must equal one inventory unit in
        ShipStation.
      </p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <select
          aria-label="Search field"
          value={field}
          onChange={(e) => setField(e.target.value)}
          className="rounded border bg-surface p-2"
        >
          <option value="sku">SKU</option>
          <option value="name">Name</option>
        </select>
        <Input
          aria-label="Search ShipStation products"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button disabled={busy} type="submit">
          Search
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Working…</p>}
      <div className="space-y-3">
        {rows.map((p) => (
          <article key={p.id} className="rounded border border-line p-3">
            <label className="flex gap-3">
              <input
                type="checkbox"
                disabled={
                  busy ||
                  !p.active ||
                  p.bundle ||
                  !!p.issue ||
                  (!selected[p.id] && Object.keys(selected).length >= 50)
                }
                checked={!!selected[p.id]}
                onChange={(e) => {
                  setPreview(null);
                  setKey(crypto.randomUUID());
                  setSelected((old) => {
                    const next = { ...old };
                    if (e.target.checked)
                      next[p.id] = {
                        externalId: p.id,
                        unitLabel: 'single',
                        unitContents: '',
                        unitConfirmed: false,
                      };
                    else delete next[p.id];
                    return next;
                  });
                }}
              />
              <span>
                <strong>{p.sku}</strong> — {p.name}
              </span>
            </label>
            {p.existing && (
              <p className="text-sm">
                Existing portal SKU: {p.existing.canonicalSku}
              </p>
            )}
            {(!p.active || p.bundle || p.issue) && (
              <p className="text-sm">
                Inactive, incomplete, or component bundle: review in ShipStation
                first.
              </p>
            )}
            {selected[p.id] && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label>
                  Selling unit
                  <select
                    aria-label={`Selling unit for ${p.sku}`}
                    className="block w-full rounded border bg-surface p-2"
                    disabled={busy}
                    value={selected[p.id]!.unitLabel}
                    onChange={(e) =>
                      change(p.id, { unitLabel: e.target.value })
                    }
                  >
                    {[
                      'single',
                      'kit',
                      'capsule',
                      'bottle',
                      'pack',
                      'other',
                    ].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Contents per unit
                  <Input
                    disabled={busy}
                    placeholder="e.g. 10 vials per kit"
                    value={selected[p.id]!.unitContents}
                    onChange={(e) =>
                      change(p.id, { unitContents: e.target.value })
                    }
                  />
                </label>
                <label className="sm:col-span-2">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={selected[p.id]!.unitConfirmed}
                    onChange={(e) =>
                      change(p.id, { unitConfirmed: e.target.checked })
                    }
                  />{' '}
                  I confirm one portal unit equals one ShipStation inventory
                  unit.
                </label>
                <label className="sm:col-span-2">
                  Link an existing product (optional)
                  <select
                    className="block w-full rounded border bg-surface p-2"
                    disabled={busy}
                    value={selected[p.id]!.productId ?? ''}
                    onChange={(e) =>
                      change(p.id, { productId: e.target.value || undefined })
                    }
                  >
                    <option value="">Match exact SKU or create draft</option>
                    {catalog.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.canonicalSku} — {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </article>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          variant="ghost"
          disabled={busy || page <= 1}
          onClick={() => void load(page - 1)}
        >
          Previous
        </Button>
        <span>
          Page {page} of {Math.max(1, pages)}
        </span>
        <Button
          variant="ghost"
          disabled={busy || page >= pages}
          onClick={() => void load(page + 1)}
        >
          Next
        </Button>
        <Button
          disabled={busy || !Object.keys(selected).length}
          onClick={() => void submit()}
        >
          Review {Object.keys(selected).length} selected
        </Button>
      </div>
      {preview && (
        <div className="space-y-2 rounded border border-line p-3">
          <h3 className="font-semibold">Import preview</h3>
          {preview.map((r, i) => (
            <p key={i}>
              {r.sku}: {r.result.replaceAll('_', ' ')}
            </p>
          ))}
          <Button disabled={busy} onClick={() => void submit(true)}>
            Apply import
          </Button>
        </div>
      )}
      {!!results.length && (
        <div role="status">
          <h3 className="font-semibold">Import results</h3>
          {results.map((r, i) => (
            <p key={i}>
              {r.sku}: {r.result.replaceAll('_', ' ')}{' '}
              {r.productId && (
                <Link
                  className="text-accent underline"
                  to={`/catalog?product=${r.productId}`}
                >
                  Open product
                </Link>
              )}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
