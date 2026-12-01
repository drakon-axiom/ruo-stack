import { CoverageEditor, useCoverageEditor } from './catalog/CoverageEditor.js';
import type { InventoryAvailability } from '@ruostack/shared';
import { CoaJobs } from './catalog/CoaJobs.js';
import { ProductLots } from './catalog/ProductLots.js';
import { ProductCoas } from './catalog/ProductCoas.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { canWrite, MAX_IMPORT_ROWS } from '@ruostack/shared';
import { api, apiDownload, ApiError } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import {
  Button,
  DataTable,
  Dialog,
  Download,
  Drawer,
  EmptyState,
  Field,
  InlineAlert,
  Input,
  KpiTile,
  Lock,
  PageHeader,
  Plus,
  Select,
  StatusPill,
  Tabs,
  Upload,
  type Column,
} from '@ruostack/ui';

interface Product {
  inventory?: InventoryAvailability;
  sellingUnit?: string;
  id: string;
  canonicalSku: string;
  compound: string;
  dose?: string | null;
  unit?: string | null;
  name: string;
  descriptionTemplate?: string | null;
  wholesaleStarter: number;
  wholesalePro: number;
  wholesaleVolume: number;
  suggestedRetail: number;
  status: 'in_stock' | 'soon' | 'out_of_stock';
  isPublished: boolean;
  archived: boolean;
  weight?: number | null;
  length?: number | null;
  width?: number | null;
  height?: number | null;
  packagingRule?: string | null;
  coaId?: string | null;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const toCents = (v: string) => Math.round(parseFloat(v || '0') * 100);

type Filter = 'all' | 'in_stock' | 'soon' | 'out_of_stock';

type BulkAction =
  'publish' | 'unpublish' | 'set_stock' | 'archive' | 'unarchive';

/** The three stock states, as bulk buttons. Mirrors CatalogStatus. */
const STOCK_ACTIONS: [Filter, string][] = [
  ['in_stock', 'In stock'],
  ['soon', 'Soon'],
  ['out_of_stock', 'Out of stock'],
];

interface BulkResponse {
  action: BulkAction;
  applied: number;
  unchanged: number;
  failed: number;
  results: {
    id: string;
    ok: boolean;
    changed: boolean;
    reason?: string;
    message?: string;
  }[];
}

// scroll mode: the three wholesale tiers only make sense read across, beside
// the SKU they price.
const COLUMNS: Column<Product>[] = [
  {
    key: 'sku',
    header: 'SKU',
    priority: 'primary',
    mono: true,
    minWidth: 160,
    cell: (p) => <span className="text-accent-hover">{p.canonicalSku}</span>,
  },
  { key: 'name', header: 'Name', minWidth: 200, cell: (p) => p.name },
  {
    key: 'wholesale',
    header: 'Wholesale (S / P / V)',
    mono: true,
    minWidth: 190,
    cell: (p) =>
      `${dollars(p.wholesaleStarter)} / ${dollars(p.wholesalePro)} / ${dollars(p.wholesaleVolume)}`,
  },
  {
    key: 'retail',
    header: 'Retail',
    align: 'right',
    mono: true,
    minWidth: 110,
    cell: (p) => (
      <span className="text-success">{dollars(p.suggestedRetail)}</span>
    ),
  },
  {
    key: 'inventory',
    header: 'Available',
    cell: (p) => (
      <span>
        {p.inventory?.managed
          ? p.inventory.availableToOrder == null
            ? 'Needs verification'
            : `${p.inventory.availableToOrder} ${p.sellingUnit ?? 'units'}`
          : p.inventory
            ? 'Preview only'
            : 'Not tracked'}
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    minWidth: 120,
    cell: (p) => <StatusPill value={p.status} />,
  },
  {
    key: 'published',
    header: 'Published',
    minWidth: 110,
    cell: (p) =>
      p.isPublished ? (
        <span className="inline-flex items-center gap-1">
          <Lock aria-hidden className="h-3 w-3" /> yes
        </span>
      ) : (
        'draft'
      ),
  },
];

export function Catalog() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { claims } = useAuth();
  const writable = claims ? canWrite(claims.role, 'catalog') : false;
  const [products, setProducts] = useState<Product[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Product | null>(null);
  useEffect(() => {
    const id = params.get('product');
    if (!id) return;
    let active = true;
    api<Product>(`/api/admin/catalog/${id}`)
      .then((p) => {
        if (active) setEditing(p);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [params]);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  // Archived products are retired — a separate view, not mixed into the live catalog.
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState('');
  // Destructive bulk actions confirm first: unpublishing pulls a product from
  // every storefront that carries it, and doing that to 40 SKUs by misclick is
  // not something a toast can undo.
  const [confirming, setConfirming] = useState<null | {
    action: BulkAction;
    label: string;
    warning: string;
  }>(null);

  async function load(archived = showArchived) {
    setLoading(true);
    const { products } = await api<{ products: Product[] }>(
      `/api/admin/catalog?archived=${archived}`,
    );
    setProducts(products);
    setLoading(false);
  }
  useEffect(() => {
    void load(showArchived);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showArchived]);

  /**
   * Drop the selection whenever the visible set changes. Selection is keyed by
   * id, so a row filtered out of view would otherwise stay selected and get
   * swept into the next bulk action — the operator acting on rows they can no
   * longer see.
   */
  useEffect(() => {
    setSelected(new Set());
    setBulkResult('');
  }, [filter, search, showArchived]);

  const counts = useMemo(
    () => ({
      all: products.length,
      in_stock: products.filter((p) => p.status === 'in_stock').length,
      soon: products.filter((p) => p.status === 'soon').length,
      out_of_stock: products.filter((p) => p.status === 'out_of_stock').length,
    }),
    [products],
  );

  // Trimmed once and reused for both the visible table and the export query,
  // so a trailing/leading space can't make the table show nothing while the
  // export (sent with the trimmed term) still matches rows.
  const trimmedSearch = search.trim();

  const visible = products
    .filter((p) => filter === 'all' || p.status === filter)
    .filter((p) =>
      !trimmedSearch
        ? true
        : [p.name, p.canonicalSku, p.compound].some((s) =>
            s.toLowerCase().includes(trimmedSearch.toLowerCase()),
          ),
    );

  // The file matches the visible table: same status tab, search box and archived
  // toggle. The screen filters client-side, so those have to be sent explicitly.
  function exportQuery(): string {
    const params = new URLSearchParams();
    if (filter !== 'all') params.set('status', filter);
    if (trimmedSearch) params.set('search', trimmedSearch);
    if (showArchived) params.set('archived', 'true');
    return params.toString();
  }

  // Stamp the filename here so it's the one and only place that names the
  // file — apiDownload's `a.download` always wins over the server's
  // Content-Disposition header, so a name minted server-side never reaches
  // disk. Shape stays in the name so the round-trippable file and the
  // read-only snapshot never get mixed up.
  function exportStamp(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
  }

  /**
   * Run one lifecycle action over the selection. The endpoint reports per item,
   * so the summary names skips and refusals explicitly — reading "12 updated"
   * when 2 silently did nothing is the confusion the CSV importer's forbidden
   * columns exist to prevent, and it would be no better here.
   */
  async function runBulk(action: BulkAction, status?: Filter) {
    if (selected.size === 0) return;
    setBulkBusy(true);
    setErr('');
    setBulkResult('');
    try {
      const res = await api<BulkResponse>('/api/admin/catalog/bulk', {
        method: 'POST',
        body: { ids: [...selected], action, ...(status ? { status } : {}) },
      });

      const parts = [`${res.applied} updated`];
      if (res.unchanged > 0) parts.push(`${res.unchanged} already set`);
      if (res.failed > 0) {
        // Distinct reasons, so "8 refused" always says why.
        const why = [
          ...new Set(
            res.results
              .filter((r) => !r.ok)
              .map((r) => r.message ?? r.reason ?? 'refused'),
          ),
        ];
        parts.push(`${res.failed} refused — ${why.join('; ')}`);
      }
      setBulkResult(parts.join(' · '));
      setSelected(new Set());
      await load(showArchived);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Bulk update failed');
    } finally {
      setBulkBusy(false);
      setConfirming(null);
    }
  }

  function exportCsv(shape: 'import' | 'full') {
    setErr('');
    const q = exportQuery();
    apiDownload(
      `/api/admin/catalog/export.csv?shape=${shape}${q ? `&${q}` : ''}`,
      `ruostack-catalog-${shape}-${exportStamp(new Date())}.csv`,
    ).catch((e) => setErr(e instanceof ApiError ? e.message : 'Export failed'));
  }

  return (
    <>
      <PageHeader
        title="Catalog Manager"
        subtitle={
          showArchived
            ? 'Retired products. They keep their history and stay out of every brand catalog until restored.'
            : 'Operator-owned master for every SKU. The brand catalog is a read projection of published products.'
        }
        action={
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setShowArchived((v) => !v)}>
              {showArchived ? 'Back to catalog' : 'View archived'}
            </Button>
            {!showArchived && (
              <Button
                variant="ghost"
                icon={Download}
                onClick={() => exportCsv('import')}
              >
                Export CSV
              </Button>
            )}
            <Button
              variant="ghost"
              icon={Download}
              title="Full snapshot including status, published and archived. For reporting — it cannot be re-imported."
              onClick={() => exportCsv('full')}
            >
              Export snapshot
            </Button>
            <Button variant="ghost" onClick={() => navigate('/inventory')}>
              Inventory / Sync
            </Button>
            {writable && (
              <Button
                variant="ghost"
                onClick={() => navigate('/inventory?import=1')}
              >
                Import from ShipStation
              </Button>
            )}
            {writable && !showArchived && (
              <Button
                variant="ghost"
                icon={Upload}
                onClick={() => navigate('/catalog/import')}
              >
                Import CSV
              </Button>
            )}
            {writable && !showArchived && (
              <Button onClick={() => setCreating(true)}>
                + Create product
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiTile label="Total SKUs" value={counts.all} />
        <KpiTile label="In stock" value={counts.in_stock} />
        <KpiTile label="Soon" value={counts.soon} />
        <KpiTile
          label="Published"
          value={products.filter((p) => p.isPublished).length}
        />
      </div>

      <div className="mb-3 flex items-center justify-between gap-4">
        <Tabs<Filter>
          active={filter}
          onChange={setFilter}
          tabs={[
            { key: 'all', label: 'All', count: counts.all },
            { key: 'in_stock', label: 'In stock', count: counts.in_stock },
            { key: 'soon', label: 'Soon', count: counts.soon },
            { key: 'out_of_stock', label: 'Out', count: counts.out_of_stock },
          ]}
        />
        <Input
          className="max-w-xs"
          placeholder="Search name, SKU, compound…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {err && (
        <div className="mb-4">
          <InlineAlert tone="danger">{err}</InlineAlert>
        </div>
      )}
      {bulkResult && (
        <div className="mb-4">
          <InlineAlert tone="info">{bulkResult}</InlineAlert>
        </div>
      )}

      {writable && selected.size > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface-2 px-4 py-3">
          <span className="text-sm font-semibold text-content">
            {selected.size} selected
          </span>
          <span className="mx-1 h-4 w-px bg-line" aria-hidden />

          {showArchived ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={bulkBusy}
              onClick={() => void runBulk('unarchive')}
            >
              Restore
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={bulkBusy}
                onClick={() => void runBulk('publish')}
              >
                Publish
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={bulkBusy}
                onClick={() =>
                  setConfirming({
                    action: 'unpublish',
                    label: 'Unpublish',
                    warning:
                      'They leave every brand catalog and order form, and storefronts already carrying them are pushed out-of-stock.',
                  })
                }
              >
                Unpublish
              </Button>

              <span className="mx-1 h-4 w-px bg-line" aria-hidden />
              <span className="text-2xs uppercase tracking-[0.1em] text-content-faint">
                Stock
              </span>
              {STOCK_ACTIONS.map(([status, label]) => (
                <Button
                  key={status}
                  size="sm"
                  variant="ghost"
                  disabled={bulkBusy}
                  onClick={() => void runBulk('set_stock', status)}
                >
                  {label}
                </Button>
              ))}

              <span className="mx-1 h-4 w-px bg-line" aria-hidden />
              <Button
                size="sm"
                variant="ghost"
                disabled={bulkBusy}
                onClick={() =>
                  setConfirming({
                    action: 'archive',
                    label: 'Archive',
                    warning:
                      'Only products already out-of-stock can be archived — anything still in stock or coming soon will be refused and left alone.',
                  })
                }
              >
                Archive
              </Button>
            </>
          )}

          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={bulkBusy}
            onClick={() => setSelected(new Set())}
          >
            Clear
          </Button>
        </div>
      )}

      {confirming && (
        <Dialog
          open
          onOpenChange={(v) => !v && setConfirming(null)}
          title={`${confirming.label} ${selected.size} product${selected.size === 1 ? '' : 's'}?`}
          description={confirming.warning}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
              <Button
                loading={bulkBusy}
                onClick={() => void runBulk(confirming.action)}
              >
                {confirming.label}
              </Button>
            </div>
          }
        >
          <p className="text-sm text-content-muted">
            This applies to the {selected.size} selected product
            {selected.size === 1 ? '' : 's'}. Each one is reported back
            individually, so anything refused is left untouched.
          </p>
        </Dialog>
      )}

      <div className="mb-4">
        <InlineAlert tone="info">
          {showArchived
            ? '“Export snapshot” is a read-only report — it cannot be re-imported.'
            : '“Export snapshot” is a read-only report — it cannot be re-imported. Use “Export CSV” for a file you can edit and bring back in.'}
        </InlineAlert>
      </div>

      {visible.length > MAX_IMPORT_ROWS && (
        <div className="mb-4">
          <InlineAlert tone="warning">
            This selection has {visible.length} products. The importer accepts{' '}
            {MAX_IMPORT_ROWS} rows per file, so an exported CSV will need
            splitting before it can be re-imported. Narrow the filter to export
            a smaller set.
          </InlineAlert>
        </div>
      )}

      <CoaJobs writable={writable} />
      <DataTable
        caption="Catalog products with tiered wholesale pricing"
        mode="scroll"
        columns={COLUMNS}
        rows={visible}
        rowKey={(p) => p.id}
        loading={loading}
        onRowClick={setEditing}
        selectable={writable}
        selectedKeys={selected}
        onSelectionChange={setSelected}
        selectionLabel={(p) => `Select ${p.canonicalSku}`}
        empty={
          <EmptyState
            title="No products"
            hint={
              writable
                ? 'Create the first catalog product to get started.'
                : 'Nothing matches your filters.'
            }
            action={
              writable ? (
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  Create product
                </Button>
              ) : undefined
            }
          />
        }
      />

      {editing && (
        <EditDrawer
          product={editing}
          writable={writable}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setBulkResult('Saved; storefront update pending.');
            void load();
          }}
        />
      )}
      {creating && (
        <CreateDrawer
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            setBulkResult(
              'Draft saved; certificates remain private until publication.',
            );
            void load();
          }}
        />
      )}
    </>
  );
}

function EditDrawer({
  product: initialProduct,
  writable,
  onClose,
  onSaved,
}: {
  product: Product;
  writable: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [product, setProduct] = useState(initialProduct);
  const coverage = useCoverageEditor(product.id, rebaseProduct);
  const [sku, setSku] = useState(product.canonicalSku);
  const [name, setName] = useState(product.name);
  const [costS, setCostS] = useState(
    (product.wholesaleStarter / 100).toString(),
  );
  const [costP, setCostP] = useState((product.wholesalePro / 100).toString());
  const [costV, setCostV] = useState(
    (product.wholesaleVolume / 100).toString(),
  );
  const [retail, setRetail] = useState(
    (product.suggestedRetail / 100).toString(),
  );
  const [weight, setWeight] = useState(product.weight?.toString() ?? '');
  const [packaging, setPackaging] = useState(product.packagingRule ?? '');
  const [coa, setCoa] = useState(product.coaId ?? '');
  const [status, setStatus] = useState(product.status);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  function values(p: Product) {
    return {
      sku: p.canonicalSku,
      name: p.name,
      costS: String(p.wholesaleStarter / 100),
      costP: String(p.wholesalePro / 100),
      costV: String(p.wholesaleVolume / 100),
      retail: String(p.suggestedRetail / 100),
      weight: p.weight?.toString() ?? '',
      packaging: p.packagingRule ?? '',
      coa: p.coaId ?? '',
    };
  }
  const baseline = useRef(values(initialProduct)),
    current = useRef(values(initialProduct));
  current.current = {
    sku,
    name,
    costS,
    costP,
    costV,
    retail,
    weight,
    packaging,
    coa,
  };
  function rebaseProduct(raw: Record<string, unknown>, keep: boolean) {
    const remote = raw as unknown as Product,
      next = values(remote),
      keys = Object.keys(next) as (keyof typeof next)[];
    const conflicts = keys.filter(
      (k) =>
        current.current[k] !== baseline.current[k] &&
        next[k] !== baseline.current[k] &&
        next[k] !== current.current[k],
    );
    if (
      conflicts.length &&
      !confirm(
        `These fields changed elsewhere: ${conflicts.join(', ')}. Keep your entered values instead?`,
      )
    )
      return false;
    const setters = {
      sku: setSku,
      name: setName,
      costS: setCostS,
      costP: setCostP,
      costV: setCostV,
      retail: setRetail,
      weight: setWeight,
      packaging: setPackaging,
      coa: setCoa,
    };
    const merged = { ...next };
    for (const key of keys)
      merged[key] =
        current.current[key] !== baseline.current[key]
          ? current.current[key]
          : next[key];
    current.current = merged;
    for (const key of keys) setters[key](merged[key]);
    baseline.current = next;
    setProduct(remote);
    setStatus(remote.status);
    return true;
  }
  function lifecycleAllowed() {
    if (coverage.dirty) {
      setErr(
        'Save or discard pending product and COA changes before a lifecycle action.',
      );
      return false;
    }
    return true;
  }
  // UI hint only — the server re-checks orders and provisioning records before
  // allowing a hard delete, and 409s with the reason if it can't.
  const canDelete = !product.isPublished;

  async function save() {
    setErr('');
    setBusy(true);
    try {
      await coverage.save({
        ...(product.isPublished ? {} : { canonical_sku: sku }),
        name,
        wholesale_starter: toCents(costS),
        wholesale_pro: toCents(costP),
        wholesale_volume: toCents(costV),
        suggested_retail: toCents(retail),
        weight: weight ? parseFloat(weight) : undefined,
        packaging_rule: packaging || undefined,
        coa_id: coa || undefined,
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Save failed');
      setBusy(false);
    }
  }

  async function publish() {
    if (!lifecycleAllowed()) return;
    setBusy(true);
    try {
      await api(`/api/admin/catalog/${product.id}/publish`, { method: 'POST' });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Publish failed');
      setBusy(false);
    }
  }

  /** Unpublish also pushes the product out-of-stock in brand storefronts. */
  async function unpublish() {
    if (!lifecycleAllowed()) return;
    if (
      !confirm(
        'Unpublish this product? Brands can no longer order it, and stores that already carry it will be set out-of-stock.',
      )
    )
      return;
    setBusy(true);
    try {
      await api(`/api/admin/catalog/${product.id}/unpublish`, {
        method: 'POST',
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Unpublish failed');
      setBusy(false);
    }
  }

  async function archive() {
    if (!lifecycleAllowed()) return;
    if (
      !confirm(
        'Archive this product? It leaves the catalog entirely. You can restore it later.',
      )
    )
      return;
    setBusy(true);
    try {
      await api(`/api/admin/catalog/${product.id}/archive`, { method: 'POST' });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Archive failed');
      setBusy(false);
    }
  }

  async function unarchive() {
    if (!lifecycleAllowed()) return;
    setBusy(true);
    try {
      await api(`/api/admin/catalog/${product.id}/unarchive`, {
        method: 'POST',
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Restore failed');
      setBusy(false);
    }
  }

  /** Hard delete — the API allows it only for a never-published draft. */
  async function remove() {
    if (!lifecycleAllowed()) return;
    if (
      !confirm(`Delete “${product.name}” permanently? This cannot be undone.`)
    )
      return;
    setBusy(true);
    try {
      await api(`/api/admin/catalog/${product.id}`, { method: 'DELETE' });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Delete failed');
      setBusy(false);
    }
  }

  async function changeStock(next: Product['status']) {
    if (!lifecycleAllowed()) return;
    setStatus(next);
    await api(`/api/admin/catalog/${product.id}/stock`, {
      method: 'POST',
      body: { status: next },
    });
    onSaved();
  }

  return (
    <Drawer
      open
      title={product.name}
      onOpenChange={(o) => {
        if (
          !o &&
          !busy &&
          (!coverage.dirty || confirm('Discard unsaved product changes?'))
        )
          onClose();
      }}
      footer={
        writable && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              {product.archived ? (
                <Button variant="ghost" onClick={unarchive} disabled={busy}>
                  Restore from archive
                </Button>
              ) : !product.isPublished ? (
                <Button
                  variant="ghost"
                  onClick={publish}
                  disabled={busy || coverage.dirty}
                >
                  Publish
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  onClick={unpublish}
                  disabled={busy || coverage.dirty}
                >
                  Unpublish
                </Button>
              )}
              <Button
                onClick={save}
                disabled={product.archived || !coverage.loaded}
                loading={busy}
              >
                Save product
              </Button>
            </div>

            {!product.archived && (
              <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                {canDelete ? (
                  <Button variant="danger" onClick={remove} disabled={busy}>
                    Delete
                  </Button>
                ) : (
                  <Button
                    variant="danger"
                    className="disabled:opacity-40"
                    onClick={archive}
                    disabled={busy || status !== 'out_of_stock'}
                    title={
                      status === 'out_of_stock'
                        ? 'Retire this product — it leaves the catalog but keeps its history'
                        : 'Set stock to out_of_stock first, so brand stores stop selling it'
                    }
                  >
                    Archive
                  </Button>
                )}
                <span className="text-2xs text-content-faint">
                  {canDelete
                    ? 'Draft — can be deleted outright'
                    : status === 'out_of_stock'
                      ? 'Has history — archive instead of delete'
                      : 'Set out-of-stock to enable archiving'}
                </span>
              </div>
            )}
          </div>
        )
      }
    >
      {err && (
        <div className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          {err}
        </div>
      )}
      <Field label="Canonical SKU">
        <Input
          className="disabled:opacity-50"
          value={sku}
          disabled={product.isPublished || !writable}
          title={
            product.isPublished
              ? 'SKU is locked once the product is published (immutable)'
              : ''
          }
          onChange={(e) => {
            setSku(e.target.value);
            coverage.setDirty(true);
          }}
        />
        {product.isPublished && (
          <span className="mt-1 block text-2xs text-content-faint">
            Locked — immutable after publish.
          </span>
        )}
      </Field>
      <Field label="Name">
        <Input
          value={name}
          disabled={!writable}
          onChange={(e) => {
            setName(e.target.value);
            coverage.setDirty(true);
          }}
        />
      </Field>
      <div className="mb-1 mt-1 text-2xs uppercase tracking-[0.1em] text-content-faint">
        Wholesale cost by plan ($)
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Field label="Starter">
          <Input
            value={costS}
            disabled={!writable}
            onChange={(e) => {
              setCostS(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
        <Field label="Pro">
          <Input
            value={costP}
            disabled={!writable}
            onChange={(e) => {
              setCostP(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
        <Field label="Volume">
          <Input
            value={costV}
            disabled={!writable}
            onChange={(e) => {
              setCostV(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
      </div>
      <Field label="Suggested retail ($)">
        <Input
          value={retail}
          disabled={!writable}
          onChange={(e) => {
            setRetail(e.target.value);
            coverage.setDirty(true);
          }}
        />
      </Field>
      <Field label="Stock status">
        <Select
          value={status}
          disabled={!writable}
          onValueChange={(v) => changeStock(v as Product['status'])}
          options={[
            { value: 'in_stock', label: 'in stock' },
            { value: 'soon', label: 'soon' },
            { value: 'out_of_stock', label: 'out of stock' },
          ]}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Weight">
          <Input
            value={weight}
            disabled={!writable}
            onChange={(e) => {
              setWeight(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
        <Field label="Legacy COA URL or reference">
          <Input
            value={coa}
            disabled={!writable}
            onChange={(e) => {
              setCoa(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
      </div>
      <CoverageEditor
        editor={coverage}
        disabled={!writable || product.archived || busy}
      />
      <details>
        <summary>Advanced / certificate history and physical lots</summary>
        <ProductLots
          key={`lots:${product.id}`}
          productId={product.id}
          writable={writable}
        />

        <ProductCoas
          key={product.id}
          productId={product.id}
          writable={writable}
        />
        <Field label="Packaging rule">
          <Input
            value={packaging}
            disabled={!writable}
            onChange={(e) => {
              setPackaging(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
      </details>
    </Drawer>
  );
}

function CreateDrawer({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const coverage = useCoverageEditor();
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [compound, setCompound] = useState('');
  const [costS, setCostS] = useState('');
  const [costP, setCostP] = useState('');
  const [costV, setCostV] = useState('');
  const [retail, setRetail] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function create() {
    setErr('');
    setBusy(true);
    try {
      await coverage.save({
        canonical_sku: sku,
        name,
        compound,
        wholesale_starter: toCents(costS),
        wholesale_pro: toCents(costP),
        wholesale_volume: toCents(costV),
        suggested_retail: toCents(retail),
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Create failed');
      setBusy(false);
    }
  }

  return (
    <Drawer
      open
      title="Create product"
      onOpenChange={(o) => {
        if (
          !o &&
          !busy &&
          (!coverage.dirty || confirm('Discard unsaved product changes?'))
        )
          onClose();
      }}
      footer={
        <Button
          className="w-full"
          onClick={create}
          disabled={!sku || !name || !compound}
          loading={busy}
        >
          Create (unpublished)
        </Button>
      }
    >
      {err && (
        <div className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          {err}
        </div>
      )}
      <Field label="Canonical SKU">
        <Input
          value={sku}
          onChange={(e) => {
            setSku(e.target.value);
            coverage.setDirty(true);
          }}
        />
      </Field>
      <Field label="Name">
        <Input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            coverage.setDirty(true);
          }}
        />
      </Field>
      <Field label="Compound">
        <Input
          value={compound}
          onChange={(e) => {
            setCompound(e.target.value);
            coverage.setDirty(true);
          }}
        />
      </Field>
      <div className="mb-1 text-2xs uppercase tracking-[0.1em] text-content-faint">
        Wholesale cost by plan ($)
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Field label="Starter">
          <Input
            value={costS}
            onChange={(e) => {
              setCostS(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
        <Field label="Pro">
          <Input
            value={costP}
            onChange={(e) => {
              setCostP(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
        <Field label="Volume">
          <Input
            value={costV}
            onChange={(e) => {
              setCostV(e.target.value);
              coverage.setDirty(true);
            }}
          />
        </Field>
      </div>
      <Field label="Suggested retail ($)">
        <Input
          value={retail}
          onChange={(e) => {
            setRetail(e.target.value);
            coverage.setDirty(true);
          }}
        />
      </Field>
      <p className="text-2xs text-content-faint">
        SKU is editable until you publish. Publishing locks it permanently.
      </p>
      <CoverageEditor editor={coverage} disabled={busy} />
    </Drawer>
  );
}
