import { useState } from 'react';
import { Button, Input } from '@ruostack/ui';
import { api } from '../../lib/api.js';
export function InventoryReconcile({
  orderId,
  snapshotIds,
  onSaved,
}: {
  orderId: string;
  snapshotIds: string[];
  onSaved: () => void;
}) {
  const [evidence, setEvidence] = useState<{
      snapshotIds: string[];
      evidenceHash: string;
      shipments: {
        id: string;
        status: string;
        storeId: string | null;
        items: {
          sku: string;
          quantity: number;
          allocationStatus: string | null;
        }[];
      }[];
    } | null>(null),
    [reason, setReason] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function run(action: 'evidence' | 'recheck' | 'reconcile') {
    setBusy(true);
    setError('');
    try {
      const r = await api<NonNullable<typeof evidence>>(
        `/api/admin/inventory/orders/${orderId}/${action}`,
        action === 'evidence'
          ? undefined
          : {
              method: 'POST',
              body:
                action === 'reconcile'
                  ? {
                      snapshotIds: evidence?.snapshotIds,
                      evidenceHash: evidence?.evidenceHash,
                      reason,
                      inventoryEffectConfirmed: confirmed,
                    }
                  : {},
            },
      );
      if (action === 'evidence') {
        setEvidence(r);
        setConfirmed(false);
      } else onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 space-y-3">
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2">
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void run('recheck')}
        >
          Recheck order stock
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void run('evidence')}
        >
          Inspect ShipStation evidence
        </Button>
      </div>
      {evidence && (
        <>
          <div className="text-sm">
            {evidence.shipments.length
              ? evidence.shipments.map((s) => (
                  <div key={s.id} className="rounded border p-2">
                    <p>
                      {s.id} · {s.status} · Store {s.storeId ?? 'unknown'}
                    </p>
                    {s.items.map((i, n) => (
                      <p key={n}>
                        {i.sku}: {i.quantity} ·{' '}
                        {i.allocationStatus ?? 'Allocation not reported'}
                      </p>
                    ))}
                  </div>
                ))
              : 'No matching shipment found.'}
          </div>
          <label>
            Warehouse reconciliation reference
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="block">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            I verified these units are already reflected in the current
            ShipStation inventory count.
          </label>
          <Button
            disabled={
              busy ||
              !confirmed ||
              reason.trim().length < 10 ||
              !evidence.snapshotIds.length
            }
            onClick={() => void run('reconcile')}
          >
            Record inventory evidence
          </Button>
          <p className="text-xs text-content-muted">
            An exported order or purchased label alone is not proof of an
            inventory adjustment.
          </p>
        </>
      )}
    </div>
  );
}
