import {LotExceptions} from './fulfillment/LotExceptions.js';
import { OrderLots } from './fulfillment/OrderLots.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { canWrite, fulfillmentState, FULFILLMENT_META } from '@ruostack/shared';
import { api, ApiError } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { Badge, Button, Card, DataTable, Drawer, EmptyState, Field, Input, PageHeader, Select, Tabs, labelClass, useLiveRefresh, type Column } from '@ruostack/ui';

const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

interface Order {
  id: string;
  brand_name: string;
  status: string;
  blocker: string;
  inventory_state?: string;
  recipient: { name: string; city: string; state: string; zip: string };
  item_count: number;
  wallet_charge_cents: number;
  shipping_service_code: string | null;
  tracking_number: string | null;
  carrier: string | null;
  exported_at: string | null;
  created_at: string;
}

const TONE: Record<string, string> = {
  amber: 'border-warning/40 bg-warning/10 text-warning',
  slate: 'border-line-strong bg-surface-3 text-content-muted',
  teal: 'border-accent/40 bg-accent/10 text-accent',
  success: 'border-success/40 bg-success/10 text-success',
  muted: 'border-line-strong bg-surface-3 text-content-muted',
};

function FulfillmentBadge({ order }: { order: { status: string; blocker: string; exported_at: string | null } }) {
  const meta = FULFILLMENT_META[fulfillmentState(order)];
  return <Badge title={meta.label}>{meta.icon} {meta.label}</Badge>;
}

const isPreShip = (o: Order) => o.status === 'ready_for_fulfillment' || o.status === 'processing';

type Filter = 'ready_for_fulfillment' | 'processing' | 'shipped' | 'delivered' | 'all';

export function Fulfillment() {
  const [lotOrder,setLotOrder]=useState<string|null>(null);
  const { claims } = useAuth();
  const writable = claims ? canWrite(claims.role, 'fulfillment') : false;
  const [orders, setOrders] = useState<Order[]>([]);
  const [filter, setFilter] = useState<Filter>('ready_for_fulfillment');
  const [shipping, setShipping] = useState<Order | null>(null);
  const [editing, setEditing] = useState<Order | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback((showLoading = false) => {
    if (showLoading) setLoading(true);
    return api<{ orders: Order[] }>('/api/admin/orders').then((r) => { setOrders(r.orders); setLoading(false); });
  }, []);
  useEffect(() => { void load(true); }, [load]);
  useLiveRefresh(load);

  const counts = useMemo(() => ({
    ready_for_fulfillment: orders.filter((o) => o.status === 'ready_for_fulfillment').length,
    processing: orders.filter((o) => o.status === 'processing').length,
    shipped: orders.filter((o) => o.status === 'shipped').length,
    delivered: orders.filter((o) => o.status === 'delivered').length,
    all: orders.length,
  }), [orders]);

  const visible = orders.filter((o) => filter === 'all' || o.status === filter);

  async function deliver(id: string) {
    await api(`/api/admin/orders/${id}/deliver`, { method: 'POST' });
    load();
  }
  async function resend(id: string) {
    setBusyId(id);
    try { await api(`/api/admin/orders/${id}/resend`, { method: 'POST' }); load(); }
    finally { setBusyId(null); }
  }

  // scroll mode: an operator queue row carries brand + destination + charge +
  // status + three actions; stacking that into a card buries the actions.
  const columns: Column<Order>[] = [
    { key: 'brand', header: 'Brand', priority: 'primary', minWidth: 140, cell: (o) => o.brand_name },
    {
      key: 'shipto',
      header: 'Ship to',
      minWidth: 220,
      cell: (o) => `${o.recipient.name} \u00b7 ${o.recipient.city}, ${o.recipient.state} ${o.recipient.zip}`,
    },
    { key: 'items', header: 'Items', align: 'right', mono: true, minWidth: 70, cell: (o) => o.item_count },
    {
      key: 'charge',
      header: 'Charge',
      align: 'right',
      mono: true,
      minWidth: 100,
      cell: (o) => dollars(o.wallet_charge_cents),
    },
    { key: 'status', header: 'Status', minWidth: 130, cell: (o) => <FulfillmentBadge order={o} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      minWidth: 260,
      cell: (o) => (
        <>
          <Button variant="ghost" size="sm" onClick={()=>setLotOrder(o.id)}>Lots / COAs</Button>
          {writable && isPreShip(o) && (
            <div className="flex items-center justify-end gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => setEditing(o)}>
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                loading={busyId === o.id}
                onClick={() => resend(o.id)}
                title="Re-queue for ShipStation's next export pull"
              >
                {o.exported_at ? 'Re-send' : 'Send'}
              </Button>
              <Button size="sm" onClick={() => setShipping(o)} title="Manually mark shipped (failsafe)">
                Mark shipped
              </Button>
            </div>
          )}
          {writable && o.status === 'shipped' && (
            <Button variant="ghost" size="sm" onClick={() => deliver(o.id)}>
              Mark delivered
            </Button>
          )}
          {o.status === 'shipped' && o.tracking_number && (
            <div className="mt-1 font-mono text-2xs text-accent-hover">
              {o.carrier} {o.tracking_number}
            </div>
          )}
        </>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Fulfillment Monitor" subtitle="Orders flow to ShipStation for fulfillment; tracking flows back via shipnotify. Failsafes below for exceptions." />

      <div className="mb-3">
        <Tabs<Filter>
          active={filter}
          onChange={setFilter}
          tabs={[
            { key: 'ready_for_fulfillment', label: 'Ready', count: counts.ready_for_fulfillment },
            { key: 'processing', label: 'Processing', count: counts.processing },
            { key: 'shipped', label: 'Shipped', count: counts.shipped },
            { key: 'delivered', label: 'Delivered', count: counts.delivered },
            { key: 'all', label: 'All', count: counts.all },
          ]}
        />
      </div>

      <LotExceptions onOpen={setLotOrder}/>
      <DataTable
        caption="Fulfillment queue"
        mode="scroll"
        columns={columns}
        rows={visible}
        rowKey={(o) => o.id}
        loading={loading}
        empty={<EmptyState title="Nothing here" hint="No orders in this state." />}
      />

      {lotOrder && <OrderLots key={lotOrder} orderId={lotOrder} writable={writable} onClose={()=>{setLotOrder(null);void load();}} />}
      {shipping && <ShipModal order={shipping} onClose={() => setShipping(null)} onShipped={() => { setShipping(null); load(); }} />}
      {editing && <EditDrawer order={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </>
  );
}

// Manual mark-shipped failsafe — no label buying; records tracking + captures wallet.
function ShipModal({ order, onClose, onShipped }: { order: Order; onClose: () => void; onShipped: () => void }) {
  const [tracking, setTracking] = useState('');
  const [complete,setComplete]=useState(false);
  const [carrier, setCarrier] = useState('USPS');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function ship() {
    setErr('');
    setBusy(true);
    try {
      await api(`/api/admin/orders/${order.id}/ship`, { method: 'POST', body: { tracking_number: tracking, carrier,complete_shipment_confirmed:complete } });
      onShipped();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Ship failed');
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 px-4" onClick={onClose}>
      <Card className="w-full max-w-sm p-6" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-1 text-lg font-semibold text-content">Mark shipped (manual)</h2>
        <p className="mb-4 text-xs text-content-muted">{order.brand_name} → {order.recipient.name}. Captures {dollars(order.wallet_charge_cents)} from the brand's wallet. Use only when ShipStation's shipnotify didn't arrive.</p>
        {err && <div className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}
        <Field label="Carrier">
          <Select
            value={carrier}
            onValueChange={setCarrier}
            options={[
              { value: 'USPS', label: 'USPS' },
              { value: 'UPS', label: 'UPS' },
              { value: 'FedEx', label: 'FedEx' },
            ]}
          />
        </Field>
        <Field label="Tracking number">
          <Input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="e.g. 9400 1000 0000 0000 0000 00" />
        </Field>
        <label className="mt-3 block text-sm"><input type="checkbox" checked={complete} onChange={e=>setComplete(e.target.checked)}/> I verified that all order quantities have shipped.</label>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!tracking||(order.inventory_state==='shipment_review'&&!complete)} loading={busy} onClick={ship}>Capture & ship</Button>
        </div>
      </Card>
    </div>
  );
}

interface OrderDetail {
  id: string;
  recipient: { name: string; email: string | null; phone: string | null; address1: string; address2: string | null; city: string; state: string; zip: string; country: string };
  shipping_service_code: string | null;
  box_name: string | null;
  billable_weight_oz: number | null;
  box_dims: { l: number; w: number; h: number } | null;
  wallet_charge_cents: number;
  exported_at: string | null;
  items: { order_item_id?: string; product_id: string; qty: number; unit_wholesale_cents: number }[];
}
interface AdminProduct { id: string; name: string }

// Admin pre-ship edit — re-prices + re-reserves on save (server-side).
function EditDrawer({ order, onClose, onSaved }: { order: Order; onClose: () => void; onSaved: () => void }) {
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [catalog, setCatalog] = useState<AdminProduct[]>([]);
  const [lines, setLines] = useState<{ order_item_id?: string; product_id: string; qty: number }[]>([]);
  const [r, setR] = useState({ recipient_name: '', recipient_email: '', recipient_phone: '', address1: '', address2: '', city: '', state: '', zip: '', country: 'US' });
  const [service, setService] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<OrderDetail>(`/api/admin/orders/${order.id}`).then((d) => {
      setDetail(d);
      setLines(d.items.map((i) => ({ order_item_id: i.order_item_id, product_id: i.product_id, qty: i.qty })));
      setR({
        recipient_name: d.recipient.name,
        recipient_email: d.recipient.email ?? '',
        recipient_phone: d.recipient.phone ?? '',
        address1: d.recipient.address1,
        address2: d.recipient.address2 ?? '',
        city: d.recipient.city,
        state: d.recipient.state,
        zip: d.recipient.zip,
        country: d.recipient.country,
      });
      setService(d.shipping_service_code ?? '');
    });
    api<{ products: AdminProduct[] }>('/api/admin/catalog').then((x) => setCatalog(x.products));
  }, [order.id]);

  function setLine(i: number, patch: Partial<{ order_item_id?: string; product_id: string; qty: number }>) {
    setLines(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }
  function addLine() { if (catalog[0]) setLines([...lines, { product_id: catalog[0].id, qty: 1 }]); }

  async function save() {
    setErr('');
    setBusy(true);
    try {
      await api(`/api/admin/orders/${order.id}`, {
        method: 'PATCH',
        body: { items: lines, ...r, recipient_email: r.recipient_email || undefined, recipient_phone: r.recipient_phone || undefined, service_code: service || undefined },
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Save failed');
      setBusy(false);
    }
  }

  const valid = lines.length > 0 && r.recipient_name && r.address1 && r.city && r.state && r.zip;

  return (
    <Drawer
      open
      title={`Edit order · ${order.brand_name}`}
      onOpenChange={(o) => { if (!o) onClose(); }}
      footer={
        <Button className="w-full" disabled={!valid || !detail} loading={busy} onClick={save}>Save changes (re-prices wallet)</Button>
      }
    >
      {!detail ? (
        <div className="p-6 text-center text-content-muted">Loading…</div>
      ) : (
        <div className="space-y-4">
          {err && <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}
          {detail.exported_at && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              Already at ShipStation. Saving updates the record but won't push to the shipping platform — use <span className="font-medium">Re-send</span> afterward to re-queue it.
            </div>
          )}
          {detail.box_name && (
            <div className="rounded-lg border border-line bg-surface-3 px-3 py-2 text-xs text-content-muted">
              Package: <span className="text-content">{detail.box_name}</span>
              {detail.box_dims && <> · {detail.box_dims.l}×{detail.box_dims.w}×{detail.box_dims.h} in</>}
              {detail.billable_weight_oz != null && <> · {detail.billable_weight_oz} oz billable</>}
              <span className="text-content-faint"> (re-derived on save)</span>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className={labelClass()}>Products</span>
              <button className="text-xs text-accent" onClick={addLine}>+ Add product</button>
            </div>
            {lines.map((l, i) => (
              <div key={i} className="mb-2 flex items-center gap-2">
                <Select
                  className="flex-1"
                  value={l.product_id}
                  onValueChange={(v) => setLine(i, { product_id: v })}
                  options={catalog.map((p) => ({ value: p.id, label: p.name }))}
                />
                <Input className="w-16" type="number" min={1} value={l.qty} onChange={(e) => setLine(i, { qty: Math.max(1, +e.target.value) })} />
                <button className="text-content-faint hover:text-danger" onClick={() => setLines(lines.filter((_, idx) => idx !== i))}>✕</button>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <span className={labelClass()}>Ship to</span>
            <Input placeholder="Recipient name" value={r.recipient_name} onChange={(e) => setR({ ...r, recipient_name: e.target.value })} />
            <Input placeholder="Email (optional)" value={r.recipient_email} onChange={(e) => setR({ ...r, recipient_email: e.target.value })} />
            <Input placeholder="Phone (optional)" value={r.recipient_phone} onChange={(e) => setR({ ...r, recipient_phone: e.target.value })} />
            <Input placeholder="Address line 1" value={r.address1} onChange={(e) => setR({ ...r, address1: e.target.value })} />
            <Input placeholder="Address line 2 (optional)" value={r.address2} onChange={(e) => setR({ ...r, address2: e.target.value })} />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Input placeholder="City" value={r.city} onChange={(e) => setR({ ...r, city: e.target.value })} />
              <Input placeholder="State" value={r.state} onChange={(e) => setR({ ...r, state: e.target.value })} />
              <Input placeholder="ZIP" value={r.zip} onChange={(e) => setR({ ...r, zip: e.target.value })} />
            </div>
          </div>

          <Field label="Shipping service code (optional override)">
            <Input placeholder="leave blank to auto-rate" value={service} onChange={(e) => setService(e.target.value)} />
          </Field>
        </div>
      )}
    </Drawer>
  );
}
