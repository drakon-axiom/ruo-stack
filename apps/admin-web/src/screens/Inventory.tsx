import { InventoryCommitments } from './inventory/InventoryCommitments.js';
import { useCallback, useEffect, useState, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Input, PageHeader } from '@ruostack/ui';
import { canWrite, type InventoryAvailability } from '@ruostack/shared';
import { useAuth } from '../lib/auth.js';
import { api } from '../lib/api.js';
import { ShipStationImport } from './inventory/ShipStationImport.js';
import { InventoryReconcile } from './inventory/InventoryReconcile.js';
interface Mapping {
  productId: string;
  externalSku: string;
  externalProductId: string;
  enabled: boolean;
  paused: boolean;
  unitConfirmed: boolean;
  version: number;
  snapshotId: string | null;
  product: {
    name: string;
    canonicalSku: string;
    sellingUnit: string;
    unitContents: string | null;
  };
  availability: InventoryAvailability;
}
interface Data {
  configured: boolean;
  connection: {
    enabled: boolean;
    version: number;
    warehouseIds: string[];
    remoteStoreId: string | null;
    pollSeconds: number;
    staleSeconds: number;
    authFailed: boolean;
  };
  mappings: Mapping[];
  runs: {
    id: string;
    status: string;
    createdAt: string;
    lastError: string | null;
  }[];
}
interface Exception {
  id: string;
  kind: string;
  detail: string;
  productId: string | null;
  orderId: string | null;
  createdAt: string;
}
const n = (value: number | null | undefined) =>
  value == null ? 'Unknown' : value.toLocaleString();
export function Inventory() {
  const { claims } = useAuth();
  const writable = !!claims && canWrite(claims.role, 'catalog');
  const [query] = useSearchParams();
  const [data, setData] = useState<Data>(),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [showImport, setShowImport] = useState(query.has('import')),
    [filter, setFilter] = useState('all'),
    [search, setSearch] = useState(''),
    [exceptions, setExceptions] = useState<Exception[]>([]),
    [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [remoteStore, setRemoteStore] = useState(''),
    [poll, setPoll] = useState('15'),
    [stale, setStale] = useState('45'),
    [reason, setReason] = useState(''),
    [editing, setEditing] = useState<Mapping | null>(null),
    [externalId, setExternalId] = useState(''),
    [unit, setUnit] = useState(''),
    [contents, setContents] = useState('');
  const loadedSettings = useRef(false);
  const load = useCallback(async () => {
    setError('');
    try {
      const [d, e] = await Promise.all([
        api<Data>('/api/admin/inventory'),
        api<{ rows: Exception[]; total: number }>(
          `/api/admin/inventory/exceptions?offset=${offset}`,
        ),
      ]);
      setData(d);
      if (!loadedSettings.current) {
        setRemoteStore(d.connection.remoteStoreId ?? '');
        setPoll(String(d.connection.pollSeconds / 60));
        setStale(String(d.connection.staleSeconds / 60));
        loadedSettings.current = true;
      }
      setExceptions(e.rows);
      setTotal(e.total);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Inventory could not be loaded',
      );
    }
  }, [offset]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!editing && !showImport) void load();
    }, 15000);
    return () => clearInterval(timer);
  }, [load, editing, showImport]);
  async function perform(path: string, body: unknown, message: string) {
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body });
      setNotice(message);
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const sync = (ids: string[] = []) =>
    perform(
      '/api/admin/inventory/sync',
      { productIds: ids },
      'Sync queued. The job history updates as it completes.',
    );
  const rows =
    data?.mappings.filter(
      (m) =>
        (filter === 'all' ||
          (filter === 'attention'
            ? m.availability.state !== 'current' && m.enabled
            : filter === 'shadow'
              ? !m.enabled
              : m.enabled)) &&
        `${m.externalSku} ${m.product.name}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    ) ?? [];
  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle="ShipStation · Fulfillment Center"
        action={
          writable ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="ghost"
                onClick={() => setShowImport(!showImport)}
              >
                Import from ShipStation
              </Button>
              <Button
                disabled={busy || !data?.connection.enabled}
                onClick={() => void sync()}
              >
                Sync inventory
              </Button>
            </div>
          ) : undefined
        }
      />
      {error && (
        <p role="alert" className="mb-3 text-danger">
          {error}{' '}
          <Button variant="ghost" onClick={() => void load()}>
            Reload
          </Button>
        </p>
      )}
      {notice && (
        <p role="status" className="mb-3">
          {notice}
        </p>
      )}
      {!data && !error && <p>Loading inventory…</p>}
      {showImport && writable && (
        <ShipStationImport onImported={() => void load()} />
      )}
      {data && (
        <div className="space-y-5">
          <p className="text-sm text-content-muted">
            Automatic sync: {data.connection.pollSeconds / 60} minutes · Stale
            after {data.connection.staleSeconds / 60} minutes ·{' '}
            {data.connection.enabled ? 'Sync enabled' : 'Sync disabled'}
            {data.connection.authFailed ? ' · Credentials need attention' : ''}.
            Imported products start in preview mode until units and opening
            balances are verified.
          </p>
          {claims?.role === 'super_admin' && (
            <details className="rounded border border-line p-4">
              <summary className="cursor-pointer font-semibold">
                Connection settings
              </summary>
              <p className="my-2">
                Only Fulfillment Center is used. The API key remains on the
                server. Saving settings verifies the warehouse.
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <label>
                  ShipStation store ID
                  <Input
                    placeholder={
                      data.connection.remoteStoreId ??
                      'se-… (needed for reservation reconciliation)'
                    }
                    value={remoteStore}
                    onChange={(e) => setRemoteStore(e.target.value)}
                  />
                </label>
                <label>
                  Sync interval (minutes)
                  <Input
                    type="number"
                    min="5"
                    value={poll}
                    onChange={(e) => setPoll(e.target.value)}
                  />
                </label>
                <label>
                  Stale threshold (minutes)
                  <Input
                    type="number"
                    min="10"
                    value={stale}
                    onChange={(e) => setStale(e.target.value)}
                  />
                </label>
              </div>
              <div className="mt-3 flex gap-3">
                <Button
                  disabled={busy || !data.configured}
                  onClick={() =>
                    void perform(
                      '/api/admin/inventory/settings',
                      {
                        version: data.connection.version,
                        enabled: true,
                        warehouseIds: ['se-249391'],
                        remoteStoreId:
                          remoteStore || data.connection.remoteStoreId || null,
                        pollSeconds: Number(poll) * 60,
                        staleSeconds: Number(stale) * 60,
                      },
                      'Inventory synchronization enabled.',
                    )
                  }
                >
                  Save sync settings
                </Button>
                {data.connection.enabled && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void perform(
                        '/api/admin/inventory/settings',
                        { ...data.connection, enabled: false },
                        'Synchronization paused; managed products cannot accept new commitments.',
                      )
                    }
                  >
                    Pause sync
                  </Button>
                )}
              </div>
            </details>
          )}
          <div className="flex flex-wrap gap-3">
            <Input
              aria-label="Filter inventory"
              placeholder="Filter by SKU or name"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              aria-label="Inventory status"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="rounded border bg-surface p-2"
            >
              <option value="all">All products</option>
              <option value="active">Active tracking</option>
              <option value="shadow">Preview only</option>
              <option value="attention">Needs attention</option>
            </select>
          </div>
          <div className="grid gap-3">
            {rows.map((m) => (
              <article
                key={m.productId}
                className="rounded border border-line p-4"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <div>
                    <Link
                      className="font-semibold text-accent"
                      to={`/catalog?product=${m.productId}`}
                    >
                      {m.product.name}
                    </Link>
                    <p className="text-sm">
                      {m.externalSku} · {m.product.sellingUnit}
                      {m.product.unitContents
                        ? ` (${m.product.unitContents})`
                        : ''}
                    </p>
                  </div>
                  <span>
                    {m.enabled ? m.availability.state : 'Preview only'}
                  </span>
                </div>
                <dl className="my-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[
                    ['On hand', m.availability.onHand],
                    ['ShipStation available', m.availability.providerAvailable],
                    [
                      'Pending portal commitments',
                      m.availability.pendingCommitments,
                    ],
                    ['Available to order', m.availability.availableToOrder],
                  ].map(([label, value]) => (
                    <div key={String(label)}>
                      <dt className="text-xs text-content-muted">{label}</dt>
                      <dd className="text-lg font-semibold">
                        {n(value as number | null)}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="text-xs text-content-muted">
                  {m.availability.observedAt
                    ? `Last verified ${new Date(m.availability.observedAt).toLocaleString()}`
                    : 'No verified snapshot yet'}
                </p>
                {m.availability.reason && <p>{m.availability.reason}</p>}
                {writable && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      variant="ghost"
                      disabled={busy || !data.connection.enabled}
                      onClick={() => void sync([m.productId])}
                    >
                      Sync this item
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setEditing(m);
                        setReason('');
                        setExternalId(m.externalProductId);
                        setUnit(m.product.sellingUnit);
                        setContents(m.product.unitContents ?? '');
                      }}
                    >
                      Manage mapping
                    </Button>
                    <a
                      className="p-2 text-accent"
                      target="_blank"
                      rel="noopener noreferrer"
                      href="https://ss.shipstation.com/"
                    >
                      Open ShipStation
                    </a>
                  </div>
                )}
                {writable && (
                  <InventoryCommitments
                    productId={m.productId}
                    onSaved={() => void load()}
                  />
                )}
              </article>
            ))}
            {!rows.length && (
              <p>
                No matching products. Import or link a ShipStation SKU to get
                started.
              </p>
            )}
          </div>
          {editing && (
            <section
              className="space-y-3 rounded border border-line p-4"
              aria-label="Manage mapping"
            >
              <h2 className="font-semibold">Manage {editing.externalSku}</h2>
              <label>
                ShipStation product ID
                <Input
                  value={externalId}
                  onChange={(e) => setExternalId(e.target.value)}
                />
              </label>
              <label>
                Selling unit
                <Input value={unit} onChange={(e) => setUnit(e.target.value)} />
              </label>
              <label>
                Contents per unit
                <Input
                  value={contents}
                  onChange={(e) => setContents(e.target.value)}
                />
              </label>
              <label>
                Reason / opening reconciliation reference
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <p className="text-sm">
                Confirm one portal unit equals one ShipStation inventory unit.
                Activation requires a current snapshot and no unreconciled open
                orders.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy || reason.trim().length < 5}
                  onClick={async () => {
                    if (
                      await perform(
                        `/api/admin/inventory/mappings/${editing.productId}`,
                        {
                          version: editing.version,
                          externalId,
                          unitLabel: unit,
                          unitContents: contents,
                          unitConfirmed: true,
                          reason,
                        },
                        'Mapping saved. Sync again before activation.',
                      )
                    )
                      setEditing(null);
                  }}
                >
                  Confirm units and save mapping
                </Button>
                <Button
                  disabled={
                    busy ||
                    reason.trim().length < 5 ||
                    (editing.enabled && !editing.paused)
                  }
                  onClick={async () => {
                    if (
                      await perform(
                        `/api/admin/inventory/mappings/${editing.productId}`,
                        { version: editing.version, activate: true, reason },
                        'Inventory tracking activated.',
                      )
                    )
                      setEditing(null);
                  }}
                >
                  Activate verified inventory
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy || reason.trim().length < 5}
                  onClick={async () => {
                    if (
                      await perform(
                        `/api/admin/inventory/mappings/${editing.productId}`,
                        {
                          version: editing.version,
                          paused: !editing.paused,
                          reason,
                        },
                        editing.paused ? 'Sales resumed.' : 'Sales paused.',
                      )
                    )
                      setEditing(null);
                  }}
                >
                  {editing.paused ? 'Resume sales' : 'Pause sales'}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  Close
                </Button>
              </div>
            </section>
          )}
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Needs attention ({total})</h2>
            {exceptions.map((e) => (
              <article key={e.id} className="rounded border border-line p-3">
                <h3 className="font-medium">{e.kind.replaceAll('_', ' ')}</h3>
                <p>{e.detail}</p>
                {e.productId && (
                  <Link
                    className="text-accent"
                    to={`/catalog?product=${e.productId}`}
                  >
                    Open product
                  </Link>
                )}
                {e.orderId && writable && (
                  <InventoryReconcile
                    orderId={e.orderId}
                    snapshotIds={[
                      ...new Set(
                        data.mappings
                          .map((m) => m.snapshotId)
                          .filter((s): s is string => !!s),
                      ),
                    ]}
                    onSaved={() => void load()}
                  />
                )}
              </article>
            ))}
            {!exceptions.length && <p>No open inventory exceptions.</p>}
            <div className="flex gap-2">
              <Button
                variant="ghost"
                disabled={!offset}
                onClick={() => setOffset(Math.max(0, offset - 50))}
              >
                Previous issues
              </Button>
              <Button
                variant="ghost"
                disabled={offset + 50 >= total}
                onClick={() => setOffset(offset + 50)}
              >
                Next issues
              </Button>
            </div>
          </section>
          <section>
            <h2 className="mb-3 text-lg font-semibold">Recent sync jobs</h2>
            {data.runs.map((r) => (
              <p key={r.id} className="border-t border-line py-2 text-sm">
                {new Date(r.createdAt).toLocaleString()} · {r.status}
                {r.lastError ? ` · ${r.lastError}` : ''}
              </p>
            ))}
          </section>
        </div>
      )}
    </>
  );
}
