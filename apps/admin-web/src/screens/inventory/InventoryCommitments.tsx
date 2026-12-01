import { useState } from 'react';
import { Button } from '@ruostack/ui';
import { api } from '../../lib/api.js';
import { InventoryReconcile } from './InventoryReconcile.js';
interface Commitment {
  orderId: string;
  qty: number;
  state: string;
  order: { status: string };
}
export function InventoryCommitments({
  productId,
  onSaved,
}: {
  productId: string;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<Commitment[] | null>(null),
    [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [error, setError] = useState('');
  async function load(page = 0) {
    setError('');
    try {
      const r = await api<{ rows: Commitment[]; total: number }>(
        `/api/admin/inventory/commitments?productId=${productId}&offset=${page}`,
      );
      setRows(r.rows);
      setTotal(r.total);
      setOffset(page);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Commitments could not be loaded',
      );
    }
  }
  return (
    <div className="mt-3">
      <Button variant="ghost" onClick={() => void load()}>
        Review commitments
      </Button>
      {error && <p role="alert">{error}</p>}
      {rows && (
        <div className="space-y-3">
          {!rows.length && <p>No active commitments.</p>}
          {rows.map((r) => (
            <div
              key={r.orderId}
              className="break-words rounded border border-line p-3"
            >
              <p>
                Order {r.orderId} · {r.qty} units ·{' '}
                {r.state.replaceAll('_', ' ')} · {r.order.status}
              </p>
              <InventoryReconcile
                orderId={r.orderId}
                snapshotIds={[]}
                onSaved={() => {
                  void load(offset);
                  onSaved();
                }}
              />
            </div>
          ))}
          <div className="flex gap-2">
            <Button
              variant="ghost"
              disabled={!offset}
              onClick={() => void load(Math.max(0, offset - 50))}
            >
              Previous commitments
            </Button>
            <Button
              variant="ghost"
              disabled={offset + 50 >= total}
              onClick={() => void load(offset + 50)}
            >
              Next commitments
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
